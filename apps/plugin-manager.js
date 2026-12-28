import plugin from '../../../lib/plugins/plugin.js'
import common from '../../../lib/common/common.js'
import puppeteer from '../../../lib/puppeteer/puppeteer.js'
import { Restart } from '../../other/restart.js'
import { getVersionInfo } from '../model/version.js'
import { exec, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import fs from 'node:fs'

const _path = process.cwd().replace(/\\/g, '/')

// 系统/内置目录，列表里标成「系统」
const CORE_DIRS = new Set(['system', 'other', 'example', 'adapter', 'genshin'])
// 图标编号轮换（对应 help/img 下 1~16.png）
const ICON_CYCLE = 16

/*
 * 插件安装 / 删除（参考戏天插件 xitian-plugin）
 * - 支持安装 / 删除「单 js 插件」与「完整 plugin（git 仓库）」
 * - GitHub 链接自动按顺序尝试多个加速镜像，全部失败则退回原链接
 * - 仅主人可用
 */

// GitHub 加速镜像（按顺序尝试，最后退回原链接）
const GH_MIRRORS = [
  'https://ghfast.top/',
  'https://gh-proxy.com/',
  'https://ghproxy.net/',
  'https://github.moeyy.xyz/',
  'https://mirror.ghproxy.com/',
]

// 单 js 插件的存放目录（云崽会自动热加载该目录下的 js）
const JS_DIR = './plugins/example'

const runGit = promisify(execFile)
function git(args) {
  return runGit('git', args, {
    windowsHide: true, timeout: 120000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  })
}

function parseRepository(input) {
  const mirror = GH_MIRRORS.find(prefix => input.startsWith(prefix + 'https://github.com/'))
  const url = new URL(mirror ? input.slice(mirror.length) : input)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('无效的仓库地址')
  const parts = url.pathname.split('/').filter(Boolean)
  if (url.hostname === 'github.com') {
    if (parts.length < 2) throw new Error('缺少仓库名')
    parts.length = 2
    url.protocol = 'https:'
  }
  const name = (parts.pop() || '').replace(/\.git$/i, '')
  if (!/^[\w.-]+$/.test(name) || /^\.+$/.test(name)) throw new Error('无效的插件名')
  return { name, repo: url.origin + '/' + [...parts, name + '.git'].join('/') }
}

let uping = false

export class AQPluginInstall extends plugin {
  constructor() {
    super({
      name: 'AQ：插件安装',
      dsc: '安装/删除 js 插件与完整插件',
      event: 'message',
      priority: 50,
      rule: [
        {
          reg: '^[#/]?阿晴(安装|新增)插件\\s*(.*)$',
          fnc: 'install',
        },
        {
          reg: '^[#/]?阿晴删除插件\\s*(.*)$',
          fnc: 'remove',
        },
        {
          reg: '^[#/]?阿晴(js)?插件列表$',
          fnc: 'list',
        },
      ],
    })
  }

  // 主人校验
  isMaster(e) {
    if (!e.isMaster) {
      e.reply('只有主人才能安装/删除插件哦~')
      return false
    }
    return true
  }

  /* ───────────── 安装 ───────────── */
  async install(e) {
    if (!this.isMaster(e)) return true

    const url = (e.msg.match(/^[#/]?阿晴(?:安装|新增)插件\s*(.*)$/)?.[1] || '').trim()

    // 带链接：根据后缀判断单 js 还是完整插件
    if (url) {
      if (/\.js$/i.test(url)) return this.installJsFromUrl(e, url)
      return this.cloneGitPlugin(e, url)
    }

    // 不带链接：若消息已带 js 文件直接装，否则进入等待
    if (e.file) return this.installJsFromFile(e)

    // 第二参数必须为 false：按「用户」而非「群」存上下文，
    // 否则群里其他人随后发的任意消息都会被当成本次安装的回复抢走
    this.setContext('getJsFile', false, 60)
    await e.reply('请在 60 秒内发送要安装的 js 插件文件\n（或发送「#阿晴安装插件 仓库/文件链接」从链接安装）')
    return true
  }

  // 等待用户发送 js 文件的上下文回调
  async getJsFile() {
    const e = this.e
    if (/^#?取消(安装)?$/.test(e.msg || '')) {
      this.finish('getJsFile', false)
      await e.reply('已取消安装')
      return true
    }
    if (!e.file) {
      await e.reply('没有检测到文件，请发送 js 文件，或发送「取消」结束')
      return false
    }
    this.finish('getJsFile', false)
    return this.installJsFromFile(e)
  }

  // 安装 QQ 发送过来的 js 文件
  async installJsFromFile(e) {
    const fileName = e.file?.name || e.file?.file || ''
    if (!fileName.endsWith('.js')) {
      await e.reply('这不是 js 文件，已取消本次安装')
      return true
    }
    let fileUrl
    try {
      fileUrl = await this.resolveFileUrl(e)
    } catch (err) {
      await e.reply(`获取文件下载地址失败：${err?.message || err}`)
      return true
    }
    if (!fileUrl) {
      await e.reply('未能获取文件下载地址，可能是适配器不支持，请改用「#阿晴安装插件 链接」方式')
      return true
    }
    return this.saveJs(e, fileUrl, fileName)
  }

  // 兼容多适配器获取文件下载地址：群用 fs.download，私聊用 getFileUrl，部分适配器消息里已带 url
  async resolveFileUrl(e) {
    const f = e.file || {}
    // 适配器已直接给出 http(s) 下载地址
    if (typeof f.url === 'string' && /^https?:\/\//i.test(f.url)) return f.url

    // OneBotv11 群文件上传(group_upload)标准字段为 id；其它适配器可能用 fid/file_id/file
    const fid = f.id ?? f.fid ?? f.file_id ?? f.file
    const pick = e.isGroup ? e.group : e.friend

    // 私聊（OneBotv11 等）：pickFriend().getFileUrl → url 字符串
    if (typeof pick?.getFileUrl === 'function') {
      const ret = await pick.getFileUrl(fid)
      return typeof ret === 'string' ? ret : (ret?.url || ret?.data?.url)
    }
    // 群聊（OneBotv11 等）：pickGroup().fs.download → { url }
    if (typeof pick?.fs?.download === 'function') {
      const ret = await pick.fs.download(fid, f.busid)
      return typeof ret === 'string' ? ret : (ret?.url || ret?.data?.url)
    }
    return ''
  }

  // 从链接安装单 js
  async installJsFromUrl(e, url) {
    let name = 'plugin.js'
    try {
      name = path.basename(new URL(url).pathname) || name
    } catch {
      await e.reply('链接格式不正确')
      return true
    }
    await e.reply(`开始下载 js 插件：${name}`)
    return this.saveJs(e, url, name, /github\.com|githubusercontent\.com/i.test(url))
  }

  // 下载并落地单 js（accel 仅对 github 链接生效）
  async saveJs(e, url, name, isGithub = false) {
    if (!fs.existsSync(JS_DIR)) fs.mkdirSync(JS_DIR, { recursive: true })
    const savePath = path.join(JS_DIR, name)

    if (fs.existsSync(savePath)) {
      await e.reply(`已存在同名 js 插件：${name}，将进行覆盖安装`)
    }

    const candidates = isGithub ? this.buildUrlCandidates(url) : [url]
    let ok = false
    for (const u of candidates) {
      if (await common.downFile(u, savePath)) {
        ok = true
        if (u !== url) logger.mark(`[AQ插件安装] 经加速镜像下载成功：${u}`)
        break
      }
    }

    if (!ok) {
      await e.reply('js 插件下载失败，请检查链接或网络')
      return true
    }
    await e.reply(`js 插件「${name}」已安装到 plugins/example，云崽将自动热加载~`)
    return true
  }

  /* ───────────── 完整插件（git） ───────────── */
  async cloneGitPlugin(e, url) {
    if (uping) {
      await e.reply('已有安装任务进行中，请稍候')
      return true
    }
    if (!(await this.checkGit(e))) return true

    let name, repo
    try {
      ;({ name, repo } = parseRepository(url))
    } catch {
      await e.reply('链接格式不正确，请发送 github / gitee 仓库地址')
      return true
    }

    const dest = path.join('./plugins', name)
    if (fs.existsSync(dest)) {
      // 旧版安装会将镜像写进 origin。只有目标一致的普通仓库才允许原地修复。
      if (!fs.lstatSync(dest).isSymbolicLink() && fs.existsSync(path.join(dest, '.git', 'config'))) {
        const current = await git(['-C', dest, 'config', '--local', '--get-all', 'remote.origin.url'])
          .then(r => r.stdout.trim()).catch(() => '')
        if (GH_MIRRORS.some(prefix => current === prefix + repo)) {
          await git(['-C', dest, 'remote', 'set-url', 'origin', repo])
          await e.reply(`已修复 ${name} 的 origin 为 ${repo}，保留现有文件`)
          return true
        }
      }
      await e.reply(`已安装该插件：${name}，如需重装请先「#阿晴删除插件 ${name}」`)
      return true
    }

    if (uping) return e.reply('已有安装任务进行中，请稍候')
    const candidates = this.buildUrlCandidates(repo)
    uping = true
    let success = false
    let lastErr = ''
    try {
      await e.reply(`开始安装插件：${name}，正在尝试可用线路…`)
      for (const [i, u] of candidates.entries()) {
        const tag = u === repo ? '原始线路' : `加速线路${i + 1}`
        // -c 放在 clone 前，仅对本次传输生效，origin 始终记录原仓库。
        const route = u === repo ? [] : ['-c', `url.${u}.insteadOf=${repo}`]
        try {
          await git([...route, 'clone', '--depth=1', '--', repo, dest])
        } catch (err) {
          lastErr = err.stderr || err.message
          logger.warn(`[AQ插件安装] ${tag} 失败：${u}`)
          // Git 自行清理克隆失败的目录，不删除其他任务创建的文件。
          if (fs.existsSync(dest)) break
          continue
        }
        success = true
        await e.reply(`[${tag}] 克隆成功`)
        break
      }
    } finally {
      uping = false
    }

    if (!success) {
      await e.reply(`所有线路均安装失败 T_T\n${lastErr.slice(0, 200)}`)
      return true
    }

    // 安装依赖
    if (fs.existsSync(path.join(dest, 'package.json'))) {
      await e.reply('正在安装插件依赖，请稍候…')
      const res = await this.addPak(dest)
      if (res.error) {
        await e.reply(`依赖安装失败，插件可能无法正常载入，建议手动进入控制台安装依赖。\n错误信息：${(res.stderr || res.error).toString().slice(0, 200)}`)
      } else {
        await e.reply('依赖安装完成')
      }
    }

    await e.reply(`插件「${name}」安装成功，即将重启生效~`)
    setTimeout(() => new Restart(e).restart(), 2000)
    return true
  }

  /* ───────────── 删除 ───────────── */
  async remove(e) {
    if (!this.isMaster(e)) return true
    let name = (e.msg.match(/^[#/]?阿晴删除插件\s*(.*)$/)?.[1] || '').trim()
    if (!name) {
      await e.reply('请带上要删除的插件名，例如：#阿晴删除插件 example2')
      return true
    }

    // 1) 完整插件目录
    const dir = path.join('./plugins', name)
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
      if (name === 'AQing-plugin' || name === 'system' || name === 'example') {
        await e.reply(`「${name}」是核心/系统目录，禁止删除`)
        return true
      }
      fs.rmSync(dir, { recursive: true, force: true })
      await e.reply(`已删除插件：${name}，即将重启生效~`)
      setTimeout(() => new Restart(e).restart(), 2000)
      return true
    }

    // 2) 单 js 插件（plugins/example 下）
    const jsName = name.endsWith('.js') ? name : `${name}.js`
    const jsPath = path.join(JS_DIR, jsName)
    if (fs.existsSync(jsPath)) {
      fs.rmSync(jsPath, { force: true })
      await e.reply(`已删除 js 插件：${jsName}，云崽将自动卸载~`)
      return true
    }

    await e.reply(`未找到名为「${name}」的插件（已在 plugins 与 plugins/example 内查找）`)
    return true
  }

  /* ───────────── 列表（完整插件 + plugins/example 下的单 js，图片渲染） ───────────── */
  async list(e) {
    if (!this.isMaster(e)) return true

    // #阿晴js插件列表 只看单 js；#阿晴插件列表 两者都展示
    const jsOnly = /阿晴js插件列表/.test(e.msg || '')

    const dirs = jsOnly ? [] : this.collectDirPlugins()
    const jsList = this.collectJsPlugins()

    if (!dirs.length && !jsList.length) {
      await e.reply(jsOnly ? 'plugins/example 下暂无单 js 插件' : '暂无已安装插件')
      return true
    }

    const { yunzaiVersion, pluginVersion } = getVersionInfo()
    const data = {
      tplFile: './plugins/AQing-plugin/resources/html/pluginlist/pluginlist.html',
      pluResPath: _path,
      saveId: 'pluginlist',
      jsOnly,
      dirs,
      jsList,
      dirTotal: dirs.length,
      jsTotal: jsList.length,
      yunzaiVersion,
      pluginVersion,
    }

    try {
      const img = await puppeteer.screenshot('pluginlist', data)
      if (img) {
        await e.reply(img)
        return true
      }
    } catch (err) {
      logger.error(`[AQ插件安装] 插件列表截图失败：${err?.message || err}`)
    }

    // 截图失败兜底为文字
    await e.reply(this.formatListText(jsOnly, dirs, jsList))
    return true
  }

  // 扫描 plugins 下的完整插件目录
  collectDirPlugins() {
    if (!fs.existsSync('./plugins')) return []
    const names = fs.readdirSync('./plugins')
      .filter(name => {
        try {
          return fs.statSync(path.join('./plugins', name)).isDirectory()
        } catch {
          return false
        }
      })
      .sort((a, b) => a.localeCompare(b, 'zh-CN'))

    return names.map((name, i) => {
      const meta = this.readPluginMeta(path.join('./plugins', name))
      const core = CORE_DIRS.has(name)
      return {
        name,
        desc: meta.desc || (core ? '系统 / 内置目录' : '完整插件'),
        tag: meta.version ? `v${meta.version}` : (core ? '系统' : ''),
        core,
        icon: (i % ICON_CYCLE) + 1,
      }
    })
  }

  // 扫描 plugins/example 下的单 js
  collectJsPlugins() {
    if (!fs.existsSync(JS_DIR)) return []
    return fs.readdirSync(JS_DIR)
      .filter(f => f.endsWith('.js'))
      .sort((a, b) => a.localeCompare(b, 'zh-CN'))
      .map((f, i) => ({
        name: f,
        desc: '单 js 插件 · 热加载',
        icon: ((i + 7) % ICON_CYCLE) + 1,
      }))
  }

  // 读 package.json 拿 version / description
  readPluginMeta(dir) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
      return {
        version: pkg.version ? String(pkg.version) : '',
        desc: pkg.description ? String(pkg.description).slice(0, 40) : '',
      }
    } catch {
      return { version: '', desc: '' }
    }
  }

  // 文字兜底
  formatListText(jsOnly, dirs, jsList) {
    const lines = []
    if (!jsOnly) {
      lines.push(`【完整插件】（共 ${dirs.length} 个）`)
      lines.push(...(dirs.length ? dirs.map(d => `· ${d.name}${d.tag ? ` ${d.tag}` : ''}`) : ['· （无）']))
    }
    if (!jsOnly && jsList.length) lines.push('')
    if (jsOnly || jsList.length || !dirs.length) {
      lines.push(`【单 js 插件】（共 ${jsList.length} 个，位于 plugins/example）`)
      lines.push(...(jsList.length ? jsList.map(f => `· ${f.name}`) : ['· （无）']))
    }
    return lines.join('\n')
  }

  /* ───────────── 工具方法 ───────────── */

  // 构建候选链接：github 走加速镜像，最后退回原链接；其它（如 gitee）直接用原链接
  buildUrlCandidates(url) {
    if (!/^https:\/\/(github\.com|raw\.githubusercontent\.com)\//i.test(url)) return [url]
    const list = GH_MIRRORS.map(m => m + url)
    list.push(url) // 原链接兜底
    return list
  }

  async addPak(cwd) {
    let npm = 'npm'
    if (fs.existsSync('node_modules/.pnpm')) npm = 'pnpm'
    else if (fs.existsSync('node_modules/.yarn-integrity')) npm = 'yarn'

    // 不能统一用 --omit=dev：旧版 pnpm 不认识这个参数，会报 Unknown option: 'omit'
    // 按包管理器分别用它自己支持的生产依赖安装参数。
    const cmd = npm === 'pnpm'
      // pnpm 在 workspace 里执行 install 会尝试处理整个工作区，并可能弹出
      // “modules directories will be removed...” 交互确认；exec 无法交互就会失败/超时。
      // --ignore-workspace 只安装目标插件自身依赖，--config.confirmModulesPurge=false 禁止确认弹窗。
      ? 'pnpm install --prod --ignore-workspace --config.confirmModulesPurge=false --no-frozen-lockfile'
      : npm === 'yarn'
        ? 'yarn install --production=true'
        : 'npm install --omit=dev'
    return this.execSync(cmd, { cwd })
  }

  async checkGit(e) {
    const ret = await this.execSync('git --version')
    if (ret.error || !/git version/.test(ret.stdout || '')) {
      await e.reply('未检测到 git，请先安装 git')
      return false
    }
    return true
  }

  // 执行命令，统一返回 {error, stdout, stderr}
  execSync(cmd, options = {}) {
    return new Promise(resolve => {
      exec(cmd, { windowsHide: true, timeout: 120000, ...options }, (error, stdout, stderr) => {
        resolve({ error, stdout, stderr })
      })
    })
  }
}
