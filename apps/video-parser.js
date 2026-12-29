import plugin from '../../../lib/plugins/plugin.js'
import puppeteer from '../../../lib/puppeteer/puppeteer.js'
import setting from '../utils/setting.js'
import { parseBili } from '../utils/bili.js'
import { parseKuaishou } from '../utils/kuaishou.js'
import { videoText } from '../utils/videoText.js'
import { extractVideoStats, buildVideoStats } from '../utils/videoStats.js'
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import sharp from 'sharp'

/*
 * 短视频解析（抖音 / 快手 / B站）
 * - 被动触发：用 accept(e) 钩子扫每条消息，识别到分享链接就解析，无需指令。
 *   （accept 能覆盖「JSON 卡片分享」——这类消息 e.msg 往往为空，靠 rule 正则匹配不到）
 * - 全部走「原生轻量解析」，不依赖 yt-dlp、无需 cookie：
 *     B站   官方 API（view 取信息 + playurl 取渐进式 MP4 直链）
 *     抖音   iesdouyin 移动分享页 _ROUTER_DATA（自动去水印；图文则发图片）
 *     快手   移动分享页 window.INIT_STATE（photo.mainMvUrls；图集走 atlas）
 * - 可选：用 ffmpeg 从视频抽出音轨当背景音乐，发语音条 + mp3 文件（默认关）。
 * - 配置存 config/config/video.yaml，支持锅巴/手动修改、热生效。
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'
// 抖音/快手分享页需移动端 UA 才返回内嵌数据
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1'
const TMP_DIR = './data/aq/video'
const VIDEO_TPL = './plugins/AQing-plugin/resources/html/video/video.html'
const PLUGIN_PATH = process.cwd().replace(/\\/g, '/')

// 实时读取配置（getConfig = 默认配置 ∪ 用户配置，chokidar 热重载）
const cfg = () => setting.getConfig('video') || {}

function disabledGroupIds () {
  const list = cfg().disabledGroups
  return Array.isArray(list) ? list.map(String) : []
}

function isGroupDisabled (groupId) {
  return groupId != null && disabledGroupIds().includes(String(groupId))
}

function setGroupDisabled (groupId, disabled) {
  const current = cfg()
  const id = String(groupId)
  const groups = disabledGroupIds()
  const next = disabled
    ? [...new Set([...groups, id])]
    : groups.filter(item => item !== id)
  if (setting.setConfig('video', { ...current, disabledGroups: next }) === false) {
    throw new Error('写入配置失败')
  }
  return next
}

function canManageGroup (e) {
  return e.isMaster || e.member?.is_owner === true || e.member?.is_admin === true
}

/* ───────────── 工具 ───────────── */

function ensureTmp() {
  try { if (!fs.existsSync(TMP_DIR)) fs.mkdirSync(TMP_DIR, { recursive: true }) } catch {}
}

function fmtDur(sec) {
  sec = parseInt(sec) || 0
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

// 把一条消息里所有可能含链接的文本汇总（纯文本 + JSON/XML 卡片）
function collectText(e) {
  const parts = [e.msg || '', e.raw_message || '']
  for (const seg of e.message || []) {
    if (!seg) continue
    if (seg.type === 'text') parts.push(seg.text || '')
    else if (seg.type === 'json' || seg.type === 'xml') {
      let raw = seg.data
      if (raw && typeof raw === 'object') raw = raw.data || JSON.stringify(raw)
      parts.push(String(raw || ''))
    }
  }
  // 卡片里的链接常被转义成 https:\/\/ 和 &amp;
  return parts.join('\n').replace(/\\\//g, '/').replace(/&amp;/g, '&')
}

function extractSharePreview(text) {
  const m = text.match(/["']preview["']\s*:\s*["'](https?:[^"']+)/i)
  return m ? m[1].replace(/\\\//g, '/') : ''
}

// 识别平台与链接，返回 { platform, url } 或 null
function detect(text) {
  let m
  // —— B站 ——
  if ((m = text.match(/https?:\/\/live\.douyin\.com\/\d+[^\s'"]*/i))) return { platform: 'douyin', url: m[0] }
  if ((m = text.match(/https?:\/\/www\.douyin\.com\/live\/\d+[^\s'"]*/i))) return { platform: 'douyin', url: m[0] }
  if ((m = text.match(/https?:\/\/(?:live\.)?bilibili\.com\/live\/\d+[^\s'"]*/i))) return { platform: 'bili', url: m[0] }
  if ((m = text.match(/https?:\/\/live\.bilibili\.com\/\d+[^\s'"]*/i))) return { platform: 'bili', url: m[0] }
  if ((m = text.match(/https?:\/\/(?:b23\.tv|bili2233\.cn)\/[A-Za-z0-9]+/i))) return { platform: 'bili', url: m[0] }
  if ((m = text.match(/https?:\/\/(?:www\.|m\.)?bilibili\.com\/video\/(?:BV[0-9A-Za-z]{10}|av\d+)[^\s'"]*/i))) return { platform: 'bili', url: m[0] }
  if ((m = text.match(/\bBV[0-9A-Za-z]{10}\b/))) return { platform: 'bili', url: `https://www.bilibili.com/video/${m[0]}` }
  if ((m = text.match(/\bav(\d{6,})\b/i))) return { platform: 'bili', url: `https://www.bilibili.com/video/av${m[1]}` }
  // —— 抖音 ——
  if ((m = text.match(/https?:\/\/v\.douyin\.com\/[A-Za-z0-9_-]+/i))) return { platform: 'douyin', url: m[0] }
  if ((m = text.match(/https?:\/\/(?:www\.)?(?:douyin|iesdouyin)\.com\/[^\s'"]+/i))) return { platform: 'douyin', url: m[0] }
  // —— 快手 ——
  if ((m = text.match(/https?:\/\/v\.kuaishou\.com\/[A-Za-z0-9_-]+/i))) return { platform: 'kuaishou', url: m[0] }
  if ((m = text.match(/https?:\/\/(?:www\.|v\.m\.|m\.)?(?:kuaishou|chenzhongtech|gifshow)\.com\/[^\s'"]+/i))) return { platform: 'kuaishou', url: m[0] }
  return null
}

const PLATFORM_CN = { bili: 'B站', douyin: '抖音', kuaishou: '快手' }
const PLATFORM_SWITCH = { bili: 'parseBili', douyin: 'parseDouyin', kuaishou: 'parseKuaishou' }
// 抖音几分钟的视频即使体积不一定超过 maxSize，也容易把 NapCat 发视频流程干崩，单独按长视频甩直链
const DOUYIN_LONG_VIDEO_SECONDS = 180

// 先探测远端视频体积：能拿到大小就提前决定是否甩直链，避免下载后再让适配器尝试发超大视频
async function probeRemoteSize(url, headers) {
  const baseHeaders = { 'User-Agent': UA, ...headers }
  const tryRead = async (method) => {
    const reqHeaders = method === 'GET' ? { ...baseHeaders, Range: 'bytes=0-0' } : baseHeaders
    const res = await fetch(url, { method, headers: reqHeaders, redirect: 'follow' })
    const range = res.headers.get('content-range') || ''
    const m = range.match(/\/(\d+)$/)
    if (m) return Number(m[1])
    const len = Number(res.headers.get('content-length') || 0)
    // Range GET 返回 206 时，content-length 只有 1 字节，不代表完整视频大小
    if (method !== 'GET' || res.status !== 206) return len
    return 0
  }
  try {
    const len = await tryRead('HEAD')
    if (len) return len
  } catch {}
  try {
    return await tryRead('GET')
  } catch {
    return 0
  }
}

// 流式下载到本地文件（带自定义请求头，B站直链建议带 Referer），按 maxMB 卡体积
async function downloadToFile(url, headers, dest, maxMB) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, ...headers }, redirect: 'follow' })
  if (!res.ok || !res.body) throw new Error(`下载失败 HTTP ${res.status}`)
  const limit = maxMB ? maxMB * 1048576 : 0
  const len = Number(res.headers.get('content-length') || 0)
  // 有 content-length 时先按它快速拒掉，连下都不下
  if (limit && len && len > limit) {
    try { await res.body.cancel() } catch {}
    throw new Error(`视频体积 ${(len / 1048576).toFixed(1)}MB 超过上限 ${maxMB}MB`)
  }
  // 没有 content-length（分块传输）也要兜底：边下边数字节，一超限立刻中止，
  // 避免把超大文件整个落到磁盘、再喂给 NapCat 撑爆内存（OOM「已杀死」）
  let got = 0
  const guard = new Transform({
    transform(chunk, _enc, cb) {
      got += chunk.length
      if (limit && got > limit) return cb(new Error(`视频体积超过上限 ${maxMB}MB`))
      cb(null, chunk)
    },
  })
  try {
    await pipeline(Readable.fromWeb(res.body), guard, fs.createWriteStream(dest))
  } catch (err) {
    fs.unlink(dest, () => {})   // 中止后清掉半截文件
    throw err
  }
  return dest
}

// 只在下载失败时换 CDN，不重试 QQ 发送，也不绕过体积限制。
async function downloadVideo(video, dest, maxMB) {
  const urls = [...new Set([video.url, ...(video.alternatives || [])])].filter(Boolean)
  let lastError
  for (const url of urls) {
    try {
      return await downloadToFile(url, video.headers || {}, dest, maxMB)
    } catch (err) {
      if (/超过上限/.test(err?.message || '')) throw err
      lastError = err
      logger.warn(`[短视频解析] 视频节点下载失败：${err?.message || err}`)
    }
  }
  throw lastError || new Error('未取到视频地址')
}

// 本机文件统一用 file:// URI 交给适配器：NapCat 直接从磁盘读，
// 不在云崽进程里把整文件 base64 进内存，大幅降低发大视频时的内存峰值
const fileUri = (p) => 'file://' + path.resolve(p)

// 用 ffmpeg 从视频里抽出音轨为 mp3（背景音乐），失败返回 null
function runFFmpeg(args, timeout = 120000) {
  return new Promise((resolve) => {
    execFile('ffmpeg', args, { timeout, maxBuffer: 1024 * 1024 * 16 }, (err) => resolve(!err))
  })
}
// 直播录下来的是 FLV 裸流，QQ 侧（NapCat / XQBridge 等）只认 MP4，直接发会报
// 「无法读取 MP4 视频或生成缩略图」。先无损换封装，失败再转码；都失败返回 null
async function liveToMp4(flvFile) {
  const mp4 = flvFile.replace(/\.flv$/i, '') + '.mp4'
  const ok = () => { try { return fs.statSync(mp4).size > 1024 } catch { return false } }
  const input = ['-y', '-hide_banner', '-loglevel', 'error', '-i', flvFile]
  if (await runFFmpeg([...input, '-c', 'copy', '-movflags', '+faststart', mp4], 60000) && ok()) return mp4
  fs.rmSync(mp4, { force: true })
  if (await runFFmpeg([...input, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', mp4], 180000) && ok()) return mp4
  fs.rmSync(mp4, { force: true })
  return null
}

async function extractAudio(videoFile) {
  const mp3 = videoFile.replace(/\.[^.]+$/, '') + '_bgm.mp3'
  const ok = await runFFmpeg(['-y', '-hide_banner', '-loglevel', 'error', '-i', videoFile, '-vn', '-acodec', 'libmp3lame', '-q:a', '4', mp3])
  return ok && fs.existsSync(mp3) ? mp3 : null
}

/* ───────────── B站：解析逻辑在 utils/bili.js，供本插件与图文解析复用 ───────────── */

/* ───────────── 抖音：分享页 / Web 接口自解析 ───────────── */

const DOUYIN_HEADERS = {
  'User-Agent': MOBILE_UA,
  'Referer': 'https://www.douyin.com/',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
}

// 分享页 SSR 要带反爬 cookie 才返回作品数据：ttwid 用 bytedance 官方接口拿真值（免浏览器），
// msToken 假值即可（126 随机字符 + ==，douyin_mcp 同款做法）。ttwid 缓存 6 小时复用
let douyinToken = { ttwid: '', msToken: '', expire: 0 }

function fakeMsToken() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  return Array.from({ length: 126 }, () => chars[Math.floor(Math.random() * chars.length)]).join('') + '=='
}

async function getDouyinCookie(force = false) {
  if (!force && douyinToken.ttwid && douyinToken.expire > Date.now()) {
    return `ttwid=${douyinToken.ttwid}; msToken=${douyinToken.msToken}`
  }
  try {
    const res = await fetch('https://ttwid.bytedance.com/ttwid/union/register/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': UA, Referer: 'https://www.douyin.com/' },
      body: JSON.stringify({ region: 'cn', aid: 1768, needFid: false, service: 'www.ixigua.com', migrate_info: { ticket: '', source: 'node' }, cbUrlProtocol: 'https', union: true }),
    })
    const m = (res.headers.get('set-cookie') || '').match(/ttwid=([^;]+)/)
    if (m) {
      douyinToken = { ttwid: decodeURIComponent(m[1]), msToken: fakeMsToken(), expire: Date.now() + 6 * 3600 * 1000 }
    }
  } catch (err) {
    logger.debug?.(`[短视频解析] 抖音 ttwid 获取失败：${err?.message || err}`)
  }
  return douyinToken.ttwid ? `ttwid=${douyinToken.ttwid}; msToken=${douyinToken.msToken}` : ''
}

// 还原短链 / 从链接里取 aweme_id（19 位左右的纯数字）
async function resolveDouyinId(rawUrl) {
  let url = String(rawUrl || '').replace(/[，。！？、)）\]}]+$/g, '')
  if (/douyin\.com/i.test(url)) {
    try {
      const cookie = await getDouyinCookie()
      const r = await fetch(url, { headers: { ...DOUYIN_HEADERS, Cookie: cookie }, redirect: 'follow' })
      url = r.url || url
    } catch {}
  }
  const m = url.match(/(?:video|note)\/(\d{17,21})/) || url.match(/(\d{17,21})/) || rawUrl.match(/(\d{17,21})/)
  return m ? m[1] : null
}

function firstUrl(obj) {
  if (!obj) return ''
  if (typeof obj === 'string') return obj
  if (Array.isArray(obj)) return obj.find(Boolean) || ''
  return obj.url || obj.url_list?.find(Boolean) || obj.download_url_list?.find(Boolean) || obj.uri || ''
}

// 从「marker 后面的第一个 JSON 对象」里按括号配平提取，避免正则遇到嵌套对象提前截断
function pickJsonObject(html, marker) {
  const pos = html.indexOf(marker)
  if (pos < 0) return ''
  const start = html.indexOf('{', pos)
  if (start < 0) return ''

  let depth = 0
  let inStr = false
  let quote = ''
  let esc = false
  for (let i = start; i < html.length; i++) {
    const ch = html[i]
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === quote) inStr = false
      continue
    }
    if (ch === '"' || ch === "'") { inStr = true; quote = ch; continue }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (!depth) return html.slice(start, i + 1)
    }
  }
  return ''
}

function parseDouyinPageData(html) {
  const dataList = []

  const routerJson = pickJsonObject(html, '_ROUTER_DATA')
  if (routerJson) {
    try { dataList.push(JSON.parse(routerJson)) } catch {}
  }

  const render = html.match(/<script[^>]+id=["']RENDER_DATA["'][^>]*>([\s\S]*?)<\/script>/i)
  if (render?.[1]) {
    try { dataList.push(JSON.parse(decodeURIComponent(render[1]))) } catch {}
  }

  return dataList
}

function findDouyinItem(data, seen = new Set()) {
  if (!data || typeof data !== 'object' || seen.has(data)) return null
  seen.add(data)

  if (Array.isArray(data)) {
    for (const it of data) {
      const found = findDouyinItem(it, seen)
      if (found) return found
    }
    return null
  }

  if (data.aweme_detail?.video || data.aweme_detail?.images) return data.aweme_detail
  if (data.item_list?.[0]?.video || data.item_list?.[0]?.images) return data.item_list[0]
  if (data.videoInfoRes?.item_list?.[0]) return data.videoInfoRes.item_list[0]
  if ((data.aweme_id || data.group_id || data.desc) && (data.video || data.images)) return data

  for (const key of Object.keys(data)) {
    const found = findDouyinItem(data[key], seen)
    if (found) return found
  }
  return null
}

async function fetchDouyinItem(id) {
  const pages = [
    `https://www.iesdouyin.com/share/video/${id}/`,
    `https://www.douyin.com/video/${id}`,
  ]

  // 第一轮用缓存的 cookie，拿不到数据说明 ttwid 失效，强制换新再试一轮
  for (let round = 0; round < 2; round++) {
    const cookie = await getDouyinCookie(round > 0)
    for (const url of pages) {
      try {
        const html = await (await fetch(url, { headers: { ...DOUYIN_HEADERS, Cookie: cookie }, redirect: 'follow' })).text()
        for (const data of parseDouyinPageData(html)) {
          const item = findDouyinItem(data)
          if (item) return item
        }
      } catch (err) {
        logger.debug?.(`[短视频解析] 抖音页面解析失败：${err?.message || err}`)
      }
    }
  }

  // 页面 SSR 数据拿不到时，兜底请求 Web 详情接口；公开作品通常不需要 Cookie
  try {
    const api = `https://www.douyin.com/aweme/v1/web/aweme/detail/?aweme_id=${id}&aid=1128&version_name=23.5.0&device_platform=webapp&os_name=Windows&os_version=10`
    const res = await fetch(api, { headers: { ...DOUYIN_HEADERS, Accept: 'application/json,text/plain,*/*' }, redirect: 'follow' })
    const data = await res.json()
    return findDouyinItem(data)
  } catch (err) {
    logger.debug?.(`[短视频解析] 抖音接口解析失败：${err?.message || err}`)
  }

  return null
}

async function fetchDouyinExternal(rawUrl, id) {
  const api = `https://api.xingzhige.com/API/douyin/?url=${encodeURIComponent(rawUrl)}`
  try {
    const res = await fetch(api, { headers: { 'User-Agent': UA, Accept: 'application/json,text/plain,*/*' }, redirect: 'follow' })
    const data = await res.json()
    const d = data?.data
    const item = d?.item
    if (data?.code !== 0 || !item) return null

    const vurl = item.url || item.video || item.play || ''
    const images = Array.isArray(item.images) ? item.images.filter(Boolean) : null
    return {
      platform: '抖音',
      ...videoText(item.title, item.desc || item.description || item.caption),
      avatar: firstUrl(d.author?.avatar),
      author: d.author?.name || '',
      cover: item.cover || item.cover_gif || d.author?.avatar || '',
      duration: Math.round(Number(item.duration || 0)),
      stats: extractVideoStats('douyin', item.statistics, item.stats, item, d.statistics, d.stats),
      pageUrl: id ? `https://www.douyin.com/${images?.length ? 'note' : 'video'}/${id}` : rawUrl,
      bgmTitle: '',
      video: vurl ? { url: vurl, size: Number(item.size) || 0, headers: { 'User-Agent': MOBILE_UA, Referer: 'https://www.douyin.com' } } : null,
      images: images?.length ? images : null,
    }
  } catch (err) {
    logger.debug?.(`[短视频解析] 抖音外部兜底解析失败：${err?.message || err}`)
    return null
  }
}

async function parseDouyinLive(rawUrl) {
  const r = await fetch(rawUrl, { headers: { ...DOUYIN_HEADERS, Cookie: await getDouyinCookie() }, redirect: 'follow' })
  const finalUrl = r.url || rawUrl
  const html = await r.text()
  // 抖音分享直播通常会跳到 webcast.amemv.com，页面 SSR 数据不一定包含直播间字段，
  // 这时直接走公开的 reflow 接口；该接口返回的数据结构与 live.douyin.com 接口不同。
  const roomId = finalUrl.match(/(?:live\.douyin\.com\/|live\/|reflow\/)(\d+)/i)?.[1] || rawUrl.match(/(?:live\.douyin\.com\/|live\/|reflow\/)(\d+)/i)?.[1]
  const jsons = parseDouyinPageData(html)
  if (/webcast\.amemv\.com/i.test(finalUrl) && roomId) {
    try {
      const api = `https://webcast.amemv.com/webcast/room/reflow/info/?type_id=0&live_id=1&sec_user_id=&version_code=99.99.99&app_id=1128&room_id=${roomId}`
      const data = await (await fetch(api, { headers: { ...DOUYIN_HEADERS, Accept: 'application/json,text/plain,*/*' } })).json()
      const room = data?.data?.room
      if (room) {
        const stream = room.stream_url || room.streamUrl || {}
        const flv = stream.flv_pull_url?.HD1 || stream.flv_pull_url?.FULL_HD1 || stream.flv_pull_url?.SD1 || stream.flv_pull_url?.SD2
        return {
          platform: '抖音直播', title: room.title || '抖音直播', author: room.owner?.nickname || '',
          cover: firstUrl(room.cover) || firstUrl(room.room_cover), online: room.user_count_str || room.user_count || '', live: true,
          pageUrl: finalUrl, roomId, video: flv ? { url: flv, headers: { 'User-Agent': MOBILE_UA, Referer: 'https://webcast.amemv.com/' } } : null,
        }
      }
    } catch (err) {
      logger.debug?.(`[短视频解析] 抖音 webcast 直播接口失败：${err?.message || err}`)
    }
  }
  let found = null
  const walk = (v, seen = new Set()) => {
    if (!v || typeof v !== 'object' || seen.has(v) || found) return
    seen.add(v)
    if (v.room_info || v.room || v.stream_url || v.streamUrl) {
      const room = v.room_info || v.room || v
      const stream = room.stream_url || room.streamUrl || room.stream
      if (stream) found = { room, stream }
    }
    if (Array.isArray(v)) for (const x of v) walk(x, seen)
    else for (const x of Object.values(v)) walk(x, seen)
  }
  for (const j of jsons) walk(j)
  if (!found) throw new Error('抖音直播间信息获取失败（可能未开播或页面已改版）')
  const room = found.room
  const stream = found.stream
  const flv = stream.flv_pull_url?.HD1 || stream.flv_pull_url?.FULL_HD1 || stream.flv_pull_url?.SD1 || stream.flv_pull_url?.SD2 || stream.flv_pull_url?.flv || stream.flv
  const cover = firstUrl(room.cover) || firstUrl(room.room_cover) || firstUrl(room.owner?.avatar_thumb)
  return {
    platform: '抖音直播', title: room.title || room.room_title || '抖音直播', author: room.owner?.nickname || room.anchor?.nickname || '',
    cover, online: room.user_count_str || room.user_count || '', live: true,
    pageUrl: r.url || rawUrl, roomId,
    video: flv ? { url: flv, headers: { 'User-Agent': MOBILE_UA, Referer: 'https://live.douyin.com/' } } : null,
  }
}

async function parseDouyin(rawUrl) {
  // v.douyin.com 短链可能跳到 webcast.amemv.com/douyin/webcast/reflow，
  // 不能等取作品 ID 后再判断，否则直播分享会被误当成普通视频。
  if (/live(?:\.douyin\.com|\/)|webcast\.amemv\.com\/douyin\/webcast\/reflow/i.test(rawUrl)) return parseDouyinLive(rawUrl)
  if (/v\.douyin\.com/i.test(rawUrl)) {
    try {
      const probe = await fetch(rawUrl, { headers: DOUYIN_HEADERS, redirect: 'follow' })
      if (/live(?:\.douyin\.com|\/)|webcast\.amemv\.com\/douyin\/webcast\/reflow/i.test(probe.url || '')) return parseDouyinLive(rawUrl)
    } catch (err) {
      logger.debug?.(`[短视频解析] 抖音短链类型探测失败：${err?.message || err}`)
    }
  }
  const id = await resolveDouyinId(rawUrl)
  if (!id) throw new Error('未取到抖音作品 ID')

  let item = await fetchDouyinItem(id)
  if (!item) {
    const external = await fetchDouyinExternal(rawUrl, id)
    if (external?.video || external?.images?.length) return external
  }
  if (!item) throw new Error('抖音作品获取失败（可能已删除、私密、需要登录，或页面已改版）')

  const text = videoText(item.item_title || item.title, item.desc || item.caption || item.description)
  const avatar = [item.author, item.author_user_info].flatMap(user =>
    [user?.avatar_medium, user?.avatar_thumb, user?.avatar_larger, user?.avatar]
  ).map(firstUrl).find(url => /^(?:https?:)?\/\//i.test(url)) || ''
  const author = item.author?.nickname || item.author_user_info?.nickname || ''
  const cover = firstUrl(item.video?.cover) || firstUrl(item.video?.origin_cover) || firstUrl(item.cover)
  const pageUrl = `https://www.douyin.com/${item.images?.length ? 'note' : 'video'}/${id}`
  const bgmTitle = item.music?.title || ''
  const stats = extractVideoStats('douyin', item.statistics, item.stats, item)

  // QQ 图集只发静态图片；实况/动图也取静态封面，不再转换成视频。
  if (Array.isArray(item.images) && item.images.length) {
    return { platform: '抖音', ...text, author, avatar, cover, stats, duration: 0, pageUrl, video: null, images: item.images }
  }

  const duration = Math.round((item.video?.duration || item.duration || 0) / 1000)
  // play_addr 取直链，playwm → play 去水印；部分作品的直链在 bit_rate 里
  let vurl = firstUrl(item.video?.play_addr) || firstUrl(item.video?.download_addr) || firstUrl(item.video?.bit_rate?.[0]?.play_addr)
  vurl = vurl.replace('playwm', 'play')
  const video = vurl ? { url: vurl, headers: { 'User-Agent': MOBILE_UA, Referer: 'https://www.douyin.com' } } : null
  if (!video) throw new Error('未取到抖音视频直链')
  return { platform: '抖音', ...text, author, avatar, cover, stats, duration, pageUrl, bgmTitle, video, images: null }
}


/* ───────────── 快手：解析逻辑在 utils/kuaishou.js ───────────── */

async function downloadLiveSegment(url, headers, dest, seconds, maxMB) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, ...headers } })
  if (!res.ok || !res.body) throw new Error(`直播流请求失败 HTTP ${res.status}`)
  const limit = maxMB ? maxMB * 1048576 : 0
  const file = fs.createWriteStream(dest)
  const reader = res.body.getReader()
  let bytes = 0
  const deadline = Date.now() + seconds * 1000
  try {
    while (Date.now() < deadline) {
      const { done, value } = await Promise.race([
        reader.read(),
        new Promise(resolve => setTimeout(() => resolve({ done: true }), Math.max(0, deadline - Date.now()))),
      ])
      if (done) break
      bytes += value.byteLength
      if (limit && bytes > limit) throw new Error(`直播片段超过 ${maxMB}MB`)
      if (!file.write(Buffer.from(value))) await new Promise(resolve => file.once('drain', resolve))
    }
  } finally {
    try { await reader.cancel() } catch {}
    await new Promise(resolve => file.end(resolve))
  }
}

/* ───────────── 发送 ───────────── */

// 不发视频本体时保留原功能：优先返回视频直链，取不到时才用页面链接。
function pickUserLink(r) {
  return r.video?.url || r.pageUrl || ''
}

function isDouyinLongVideo(r) {
  return r.platform === '抖音' && (r.duration >= DOUYIN_LONG_VIDEO_SECONDS || /(?:long-video|long_video)/i.test(r.video?.url || ''))
}

function buildHeader(r) {
  const live = r.live ? '直播' : '解析'
  return [
    `📺 ${r.platform}${live}`,
    r.title ? `\n📝 ${r.title}` : '',
    r.author ? `\n👤 ${r.author}` : '',
    r.online ? `\n🏄‍♂️ 在线人数：${r.online}人正在观看` : '',
    r.description ? `\n📄 ${r.live ? r.description.replace(/<[^>]+>/g, '').trim() : r.description}` : '',
    r.area ? `\n📍 分区：${r.area}` : '',
    r.duration ? `\n⏱️ ${fmtDur(r.duration)}` : '',
    !r.live ? `\n📊 ${buildVideoStats(r).map(item => `${item.label} ${item.value}`).join(' · ')}` : '',
  ].join('')
}

function getPlatformHint(platform) {
  const map = {
    '抖音': 'douyin',
    'B站': 'bilibili',
    '哔哩哔哩': 'bilibili',
    '快手': 'kuaishou',
    '小红书': 'xiaohongshu',
    '小黑盒': 'heybox',
  }
  return map[platform] || String(platform || 'video').toLowerCase()
}

async function renderVideoCard(r, statusText = '解析成功') {
  if (cfg().renderCard === false) return null
  const imageCount = r.images?.length || 0
  const isAlbum = imageCount > 0
  const sizeMB = r.video?.size ? r.video.size / 1048576 : 0
  const data = {
    platform: r.platform || '视频',
    platformHint: getPlatformHint(r.platform),
    title: String(r.title || (r.description && !r.live ? '' : '未命名作品')).slice(0, 100),
    description: r.live ? '' : String(r.description || '').slice(0, 600),
    showProfile: !r.live,
    avatar: /^(?:https?:)?\/\//i.test(r.avatar) ? String(r.avatar).replace(/^\/\//, 'https://') : '',
    author: String(r.author || '未知作者').slice(0, 40),
    cover: r.cover || firstUrl(r.images?.[0]),
    durationText: r.live ? '直播' : (r.duration ? fmtDur(r.duration) : (isAlbum ? '图集' : '未知')),
    kindText: r.live ? '直播' : (isAlbum ? '图文 / 图集作品' : '视频作品'),
    contentText: r.live ? '直播' : (isAlbum ? `${imageCount} 项媒体` : (sizeMB ? `约 ${sizeMB.toFixed(1)} MB` : '视频')),
    statusText: String(statusText || '解析成功').slice(0, 60),
    stats: buildVideoStats(r),
  }
  try {
    return await puppeteer.screenshot('video', {
      tplFile: VIDEO_TPL,
      pluResPath: PLUGIN_PATH,
      saveId: `video_${Date.now()}_${Math.floor(Math.random() * 1e6)}`,
      imgType: 'png',
      data,
    })
  } catch (err) {
    logger.warn(`[短视频解析] 详情卡片渲染失败，降级为普通消息：${err?.message || err}`)
    return null
  }
}

// 从视频抽 BGM，发语音条 + mp3 文件
async function sendBgmFromVideo(e, r, videoFile) {
  const mp3 = await extractAudio(videoFile)
  if (!mp3) { await e.reply('背景音乐提取失败（可能该视频没有音轨）'); return }
  // 语音条
  try { await e.reply(segment.record(fileUri(mp3))) }
  catch (err) { logger.warn(`[短视频解析] BGM 语音发送失败：${err?.message || err}`) }
  // mp3 文件（用曲名/标题命名）
  let named = mp3
  try {
    const base = (r.bgmTitle || r.title || r.description || `${r.platform}_BGM`).replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 40) || 'BGM'
    named = path.join(TMP_DIR, `${base}.mp3`)
    if (named !== mp3) fs.copyFileSync(mp3, named)
    const target = e.isGroup ? e.group : e.friend
    const sendFile = e.isGroup ? (e.group.sendFile || e.group.fs?.upload) : e.friend.sendFile
    if (sendFile) await sendFile.call(target, path.resolve(named))
  } catch (err) {
    logger.warn(`[短视频解析] BGM 文件发送失败：${err?.message || err}`)
  } finally {
    fs.unlink(mp3, () => {})
    if (named !== mp3) fs.unlink(named, () => {})
  }
}

async function downloadDouyinImage(im) {
  const urls = [im, im?.display_image, im?.video?.cover, im?.video?.origin_cover]
    .flatMap(src => [firstUrl(src), src?.url_list, src?.download_url_list]).flat()
    .filter(url => typeof url === 'string' && /^https?:\/\//i.test(url) && !/watermark|-water:/i.test(url.split('?')[0]))
  let failure = new Error('未取到静态图片地址')
  for (const url of [...new Set(urls)].slice(0, 4)) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': MOBILE_UA, Referer: 'https://www.douyin.com/' },
        signal: AbortSignal.timeout(8000),
      })
      if (!res.ok) {
        await res.body?.cancel()
        throw new Error(`HTTP ${res.status}`)
      }
      return await sharp(Buffer.from(await res.arrayBuffer())).rotate().jpeg({ quality: 90 }).toBuffer()
    } catch (err) {
      failure = err
    }
  }
  throw failure
}

async function sendAlbumForward(e, messages, douyin) {
  const bot = (typeof Bot !== 'undefined' && Bot[e.self_id]) || e.bot
  if (douyin && bot?.version?.app_name === 'XQBridge' && bot.sendApi && bot.adapter?.makeForwardMsg) {
    // OneBot 会自动补 uin。即使是机器人本人的号码，也会触发 XQBridge 重写消息头。
    // 不指定发言人，让 QQ 原生转发处理私聊暂存图片到群聊的转换。
    const nodes = await bot.adapter.makeForwardMsg(messages)
    for (const { data } of nodes) {
      delete data.uin
      delete data.user_id
    }
    const sent = e.isGroup
      ? await bot.sendApi('send_group_forward_msg', { group_id: e.group_id, messages: nodes })
      : await bot.sendApi('send_private_forward_msg', { user_id: e.user_id, messages: nodes })
    if (sent?.status === 'failed' || sent?.retcode > 1) throw new Error(sent.wording || sent.message || '合并转发失败')
    return sent
  }
  const target = e.isGroup ? e.group : e.friend
  return e.reply(await target.makeForwardMsg(messages))
}

async function sendResult(e, r) {
  const c = cfg()
  const header = buildHeader(r)

  if (r.live) {
    // 快手直播使用独立播放器，不探测或下载直播流。
    if (r.platform === '快手直播') {
      const card = await renderVideoCard(r, '直播间识别成功')
      if (card) await e.reply(card)
      else await e.reply([header, r.cover ? '\n' : '', r.cover ? segment.image(r.cover) : ''].filter(Boolean), true)
      await e.reply(`🔗 ${r.pageUrl}`)
      return
    }

    if (!r.video) {
      await e.reply('未开启直播')
      return
    }

    // 抖音、B站按参考实现下载固定时长的直播流，再作为视频发送。
    ensureTmp()
    const localFile = path.join(TMP_DIR, `live_${Date.now()}_${Math.floor(Math.random() * 1e6)}.flv`)
    const seconds = Math.max(1, Number(c.liveDuration) || 10)
    const urls = [r.video.url, ...(r.video.alternatives || [])].filter(Boolean)
    let streamError = null
    for (const url of urls) {
      try {
        await downloadLiveSegment(url, r.video.headers || {}, localFile, seconds, Number(c.maxSize) || 100)
        streamError = null
        break
      } catch (err) {
        streamError = err
        // 下载失败时文件可能尚未创建，清理不能覆盖原始直播流错误。
        fs.rmSync(localFile, { force: true })
      }
    }
    if (streamError) {
      logger.warn(`[短视频解析] 直播流不可用：${streamError?.message || streamError}`)
      await e.reply('未开启直播')
      return
    }

    let mp4File = null
    try {
      const card = await renderVideoCard(r, '直播间识别成功')
      if (card) await e.reply(card)
      else await e.reply([header, r.cover ? '\n' : '', r.cover ? segment.image(r.cover) : ''].filter(Boolean), true)

      mp4File = await liveToMp4(localFile)
      if (!mp4File) {
        logger.warn('[短视频解析] 直播片段转 MP4 失败，请确认已安装 ffmpeg')
        await e.reply(`直播片段转码失败（需要 ffmpeg），可直接打开直播间：${r.pageUrl || ''}`.trim())
        return
      }
      // 云崽的 reply 发送失败时不抛异常，而是返回 { error }，需要主动判断
      const res = await e.reply(segment.video(fileUri(mp4File)))
      if (res?.error?.length) throw res.error[0]
    } catch (err) {
      logger.error(`[短视频解析] 直播视频发送失败：${err?.message || err}`)
      await e.reply('直播视频发送失败')
    } finally {
      fs.unlink(localFile, () => {})
      if (mp4File) fs.unlink(mp4File, () => {})
    }
    return
  }

  if (r.images?.length) {
    const douyin = r.platform === '抖音'
    const imgs = r.images
    const batchSize = douyin ? 4 : 12
    const batchCount = Math.ceil(imgs.length / batchSize)
    let card
    for (let start = 0; start < imgs.length; start += batchSize) {
      const batch = imgs.slice(start, start + batchSize)
      const batchIndex = Math.floor(start / batchSize) + 1
      const batchTitle = batchCount > 1
        ? `${r.platform}图集 · ${batchIndex}/${batchCount} · 第 ${start + 1}–${start + batch.length} 张`
        : r.title || r.description || `${r.platform}图集`
      const results = douyin ? await Promise.allSettled(batch.map(downloadDouyinImage)) : []
      if (start === 0) {
        const first = results.find(result => result.status === 'fulfilled')
        const info = first ? { ...r, cover: 'data:image/jpeg;base64,' + first.value.toString('base64') } : r
        card = await renderVideoCard(info, `图集解析成功 · 共 ${imgs.length} 张图片`)
        if (card) await e.reply(card)
      }
      const images = douyin ? results.map((result, i) => {
        if (result.status === 'fulfilled') return segment.image(result.value)
        const label = `第 ${start + i + 1} 张图片下载失败`
        logger.warn(`[短视频解析] 抖音图集${label}：${result.reason?.message}`)
        return label + '，可查看原作品：' + r.pageUrl
      }) : batch.map(url => segment.image(url))
      const nodes = [...(!card && start === 0 ? [header] : []), ...images]
      const messages = [batchTitle, ...nodes].map(message => ({
        user_id: e.self_id,
        nickname: '阿晴图集',
        message,
      }))
      const sent = await sendAlbumForward(e, messages, douyin)
      if (sent === false || sent?.error) {
        const cause = Array.isArray(sent?.error) ? sent.error[0] : sent?.error
        throw new Error(`图集第 ${batchIndex}/${batchCount} 批发送失败：${cause?.message || cause || '适配器未返回发送结果'}`, { cause })
      }
    }
    return
  }

  const cover = r.cover ? segment.image(r.cover) : null
  const maxMB = Number(c.maxSize) || 100

  // 判断是否「不发视频本体」，并给出原因
  let reason = ''
  if (!r.video) reason = '未取到视频'
  else if (c.sendVideo === false) reason = '已关闭视频发送'
  else if (r.video.url) {
    const overDur = r.duration && c.maxDuration && r.duration > Number(c.maxDuration)
    const sizeMB = r.video.size ? r.video.size / 1048576 : 0
    if (overDur) reason = '视频时长超限'
    else if (sizeMB && sizeMB > maxMB) reason = '视频体积超限'
    else if (isDouyinLongVideo(r)) reason = '检测到抖音长视频'
    else {
      const remoteSize = await probeRemoteSize(r.video.url, r.video.headers || {})
      if (remoteSize && remoteSize / 1048576 > maxMB) reason = `视频体积 ${(remoteSize / 1048576).toFixed(1)}MB 超过上限 ${maxMB}MB`
    }
  }

  // 超限/关闭/取不到本体 → 详情卡片 + 直链；渲染失败时回退旧格式
  if (reason) {
    const link = pickUserLink(r)
    const status = link ? `${reason} · 可打开直链` : reason
    const card = await renderVideoCard(r, status)
    if (card) {
      await e.reply(card)
      if (link) await e.reply(`🔗 ${link}`)
    } else {
      const tip = link ? `\n（${reason}，直接甩直链👇）` : `\n（${reason}）`
      await e.reply([header, tip, cover ? '\n' : '', cover, link ? `\n🔗 ${link}` : ''].filter(Boolean), true)
    }
    return
  }

  // 详情卡片替代标题 + 独立封面，再单独发视频
  const card = await renderVideoCard(r, '解析成功 · 视频可发送')
  if (card) await e.reply(card)
  else await e.reply([header, cover ? '\n' : '', cover].filter(Boolean), true)

  let localFile = null
  try {
    ensureTmp()
    localFile = path.join(TMP_DIR, `v_${Date.now()}_${Math.floor(Math.random() * 1e6)}.mp4`)
    // downloadToFile 内部按 maxMB 卡 content-length，超限会抛错 → 落到 catch 甩直链
    await downloadVideo(r.video, localFile, maxMB)
    await e.reply(segment.video(fileUri(localFile)))
    // 背景音乐（默认关，锅巴可开）
    if (c.sendBgm) await sendBgmFromVideo(e, r, localFile)
  } catch (err) {
    logger.error(`[短视频解析] 发送视频失败：${err?.message || err}`)
    // 下载超限 / QQ 拒收大视频等：兜底甩直链
    const link = pickUserLink(r)
    await e.reply(link ? `视频体积过大或发送失败，直接甩直链👇\n🔗 ${link}` : `视频发送失败：${err?.message || err}`)
  } finally {
    if (localFile) fs.unlink(localFile, () => {})
  }
}

/* ───────────── 路由 ───────────── */

async function parse(platform, url) {
  if (platform === 'bili') return parseBili(url)
  if (platform === 'douyin') return parseDouyin(url)
  if (platform === 'kuaishou') return parseKuaishou(url)
  throw new Error('不支持的平台')
}

/* ───────────── 插件主体 ───────────── */

const cdMap = {}           // 解析 CD：key → 到期时间戳
const recent = new Set()   // 简单去重，避免同一条消息重复触发

export class videoParser extends plugin {
  constructor() {
    super({
      name: 'AQ：短视频解析',
      dsc: '抖音/快手/B站 链接解析',
      event: 'message',
      priority: 4000,
      rule: [
        { reg: '^#?(开启|开|打开|关闭|关)(短视频|视频)解析$', fnc: 'toggleGroup', permission: 'admin' },
        { reg: '^#?(短视频|视频)解析状态$', fnc: 'groupStatus' },
      ],
    })
  }

  async toggleGroup (e) {
    if (!e.isGroup) {
      await e.reply('短视频解析分群开关需要在群里使用哦~')
      return true
    }
    if (!canManageGroup(e)) {
      await e.reply('只有群主、管理员或机器人主人才能开关本群短视频解析哦~')
      return true
    }
    const enabled = /开启|开|打开/.test(e.msg)
    try {
      const groups = setGroupDisabled(e.group_id, !enabled)
      await e.reply(enabled
        ? `本群短视频解析已开启~ 当前关闭 ${groups.length} 个群`
        : `本群短视频解析已关闭~ 当前关闭 ${groups.length} 个群`)
    } catch (err) {
      logger.error('[短视频解析] 修改群开关失败：', err)
      await e.reply('设置失败，请检查配置文件权限')
    }
    return true
  }

  async groupStatus (e) {
    if (!e.isGroup) {
      await e.reply('短视频解析状态请在群里查看哦~')
      return true
    }
    await e.reply(isGroupDisabled(e.group_id)
      ? '本群短视频解析已关闭'
      : '本群短视频解析已开启')
    return true
  }

  // 被动钩子：对每条消息都会先于 rule 执行
  async accept(e) {
    if (e.post_type !== 'message') return
    const c = cfg()
    if (c.enable === false) return

    const text = collectText(e)
    const hit = detect(text)
    if (!hit) return
    hit.preview = extractSharePreview(text)

    // 按群关闭仅影响短视频解析，私聊不受影响。
    if (e.isGroup && isGroupDisabled(e.group_id)) return

    // 平台分开关
    if (c[PLATFORM_SWITCH[hit.platform]] === false) return

    // 去重（同一条消息只处理一次）
    const mid = e.message_id || `${e.user_id}:${e.raw_message}`
    if (recent.has(mid)) return
    recent.add(mid)
    setTimeout(() => recent.delete(mid), 60000)

    // CD（按群/私聊维度）
    if (c.isCD && !e.isMaster) {
      const key = e.isGroup ? `g${e.group_id}` : `u${e.user_id}`
      const now = Date.now()
      if (cdMap[key] && cdMap[key] > now) return  // 冷却中，静默跳过
      cdMap[key] = now + Math.max(1, Number(c.CD) || 10) * 1000
    }

    try {
      await e.reply(`🔍 正在解析${PLATFORM_CN[hit.platform]}链接…`, true)
      const r = await parse(hit.platform, hit.url)
      if (hit.preview && r.live && !r.cover) r.cover = hit.preview
      await sendResult(e, r)
    } catch (err) {
      logger.error(`[短视频解析] ${hit.platform} 失败：`, err)
      await e.reply(`解析失败：${err?.message || err}`)
    }
    // 解析类消息到此为止，阻断后续插件
    return 'return'
  }
}
