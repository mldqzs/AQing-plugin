<div align="center">

<img src="./resources/logo/logo.png" width="160" alt="AQing-plugin logo">

# AQing-plugin · 阿晴插件

**群管 · 娱乐 · 解析 · 工具 —— 为 TRSS-Yunzai 打造的一站式群聊插件**

[![version](https://img.shields.io/badge/version-1.10.7-9b8cff?style=flat-square)](./CHANGELOG.md)
[![Yunzai](https://img.shields.io/badge/TRSS--Yunzai-V3-66ccff?style=flat-square)](https://github.com/TimeRainStarSky/Yunzai)
[![license](https://img.shields.io/badge/license-GPL--3.0-ff9cc6?style=flat-square)](./LICENSE)
[![Gitee](https://img.shields.io/badge/Gitee-aayhg-c71d23?style=flat-square&logo=gitee)](https://gitee.com/aayhg/AQing-plugin)
[![GitHub](https://img.shields.io/badge/GitHub-mldqzs-181717?style=flat-square&logo=github)](https://github.com/mldqzs/AQing-plugin)
[![QQ群](https://img.shields.io/badge/QQ%E7%BE%A4-%E5%A4%A7%E6%99%B4%E7%8E%8B%E6%9C%9D%20912363090-12b7f5?style=flat-square&logo=tencentqq)](https://qun.qq.com/universal-share/share?ac=1&authKey=vaayVDiP9soOVbKeG0YpOEy%2FXXOynz%2Bv%2BH8%2F2FTHKgT6prWnzNJObfjLa3z5I73T&busi_data=eyJncm91cENvZGUiOiI5MTIzNjMwOTAiLCJ0b2tlbiI6ImdlSFFhMnlydkFEZWV5M3FIVnhWNFRSSGVwWndySnNkTmRXdUhaRXcxaFMvUk9mWWpOeUMxR0o3VEtpcXZ3bGUiLCJ1aW4iOiIzMTcxNDE5NzA2In0%3D&data=2bE0k_euv8SPtnSWv8Ph6ZWuC8uU4R_YxH4b0ojn5uUSejkqPKbgBnLDxjcQExxlsRdh3Uc0EnuGp701zD0Gmw&svctype=4&tempid=h5_group_info)

<sub>✦ 开箱即用 ✦ 锅巴可视化配置，保存即生效 ✦ 帮助 / 状态等卡片式出图 ✦</sub>

[快速开始](#quick-start) · [功能一览](#features) · [功能详解](#details) · [交流反馈](#contact)

</div>

<a name="quick-start"></a>

## 🚀 快速开始

**① 安装插件** —— 在云崽根目录执行（二选一）

```bash
# Gitee（国内推荐）
git clone --depth=1 https://gitee.com/aayhg/AQing-plugin ./plugins/AQing-plugin

# GitHub
git clone --depth=1 https://github.com/mldqzs/AQing-plugin ./plugins/AQing-plugin
```

**② 安装依赖** —— 仍在云崽根目录执行

```bash
pnpm install
```

**③ 重启云崽**，发送 `#阿晴帮助` 查看全部指令，`#阿晴更新` 更新插件。

> 依赖已写在插件的 `package.json` 中，根目录安装即可识别，报错时可尝试 `pnpm install -w`。
> 所有配置均可在 **锅巴面板 → AQing-plugin** 中修改，也可以编辑 `config/config/*.yaml`。

<a name="features"></a>

## ✨ 功能一览

<table>
<tr>
<td width="50%" valign="top">
<h3>🛡️ 群管助手</h3>
<ul>
<li><b>复读 / 复读禁言</b>：跟着复读，刷屏先警告再禁言</li>
<li><b>被艾特禁言</b>：艾特机器人自动禁言，按群开关</li>
<li><b>入群审核</b>：群内播报申请，回复 <code>同意</code> / <code>拒绝</code> 审批</li>
</ul>
</td>
<td width="50%" valign="top">
<h3>🎬 链接解析</h3>
<ul>
<li><b>短视频</b>：抖音 / 快手 / B站，含图集与直播</li>
<li><b>图文</b>：小红书 / 小黑盒，合并转发发送</li>
<li><b>音乐</b>：网易云 / QQ / 酷狗 / 酷我，歌词 + 音频</li>
</ul>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<h3>🎲 娱乐互动</h3>
<ul>
<li><b>扫雷</b>：群友协作开格，积分排行</li>
<li><b>五子棋</b>：人机（可接大模型）或 <code>@</code> 群友约战</li>
<li><b>涩图打分</b>：百度 / Sightengine 双接口</li>
<li><b>小玩具</b>：塔罗牌、咖啵表情、伪造消息</li>
</ul>
</td>
<td width="50%" valign="top">
<h3>🧰 实用工具</h3>
<ul>
<li><b>番茄图片混淆</b>：混图防河蟹，解图还原</li>
<li><b>禁漫天堂</b>：<code>#jm 漫画ID</code> 打包加密 PDF</li>
<li><b>状态图</b>：<code>#状态</code> 查看资源与收发统计</li>
<li><b>更多</b>：每日日报、<code>#QQ注册时间</code></li>
</ul>
</td>
</tr>
<tr>
<td colspan="2" align="center">
<b>🛠️ 主人管理</b>　增删主人 · 修改机器人名字 · 群内上下班 · 在线安装 / 删除插件 · 一键更新
</td>
</tr>
</table>

<a name="details"></a>

## 📚 功能详解

<details>
<summary><b>🎬 全能解析（视频 / 图文 / 音乐）</b> —— 无需指令，发链接即可</summary>

<br>

| 类型 | 平台 | 效果 |
| :--- | :--- | :--- |
| 视频 | 抖音、快手、B站 | 标题 + 封面 + 视频；图集发图片；支持直播分享；超大视频自动转直链 |
| 图文 | 小红书、小黑盒 | 正文与多图打包为合并转发 |
| 音乐 | 网易云、QQ、酷狗、酷我 | 歌曲信息 + 折叠歌词 + 音频 |

- **按群开关**（群主 / 管理 / 主人）：`#开启/关闭短视频解析`、`#开启/关闭图文解析`，`#短视频解析状态` 查看当前状态。
- **进阶**：在锅巴填入网页端 Cookie，可解锁 VIP 音乐与小黑盒高风控内容；还可开启「抽取 BGM 语音」。

</details>

<details>
<summary><b>📖 禁漫天堂（JMComic）</b> —— 打包为加密 PDF</summary>

<br>

发送 `#jm 漫画ID`，例如 `#jm 293757`。公开作品可免登录。

默认站点为 `comic18j-bubu.com`。如需登录，在锅巴「禁漫天堂」或 `config/config/jm.yaml` 填写与当前站点匹配的 `AVS`。旧默认站点会自动切换到新站，原账号 Cookie 不会随之迁移。

> 下载出现 `403`？在锅巴设置「JM 专用代理」，仅漫画下载走代理，不影响其他功能。

</details>

<details>
<summary><b>🎲 群内小游戏</b> —— 扫雷 & 五子棋</summary>

<br>

- **💣 扫雷**：`扫雷` 开局，`挖 B3` 翻格、`旗 B3` 插旗，支持 `挖 A1 B2 C3` 连挖；通关攒积分，`扫雷排名` 看榜。
- **♟️ 五子棋**：`五子棋人机` 挑战 AI（可选 `地狱` 难度），`五子棋对战 @某人` 约战，`落 H8` 落子。在锅巴填入 ChatGPT / DeepSeek 等 API，即可让大模型执棋。

</details>

<details>
<summary><b>📸 涩图打分</b> —— 接口、权重与冷却配置</summary>

<br>

**用法**：发图时带上 `有多涩` / `涩不涩`，或引用一张图片再问；也可以先发 `有多涩`，60 秒内补发图片。机器人回复「涩度：xx%」和对应评语。发送 `#涩图打分帮助` 可随时查看配置说明。

**配置位置**：锅巴 → AQing-plugin →「涩图打分」，或编辑 `config/config/spdf.yaml`，保存即生效，无需重启。

**① 选择接口 `PROVIDER`**（只需填写所选接口的 key）

| 值 | 接口 | 需要填写 | 擅长 |
| :--- | :--- | :--- | :--- |
| `baidu`（默认） | 百度图片审核 | `APP_ID` `API_KEY` `SECRET_KEY` | 真人照片 |
| `sightengine`（推荐） | Sightengine | `API_USER` `API_SECRET` | 二次元 / 插画 |

**② 获取 key**

- **百度**：登录百度智能云，开通「内容审核-图像」并创建应用，在应用详情里复制 App ID、API Key、Secret Key。开通后约 15 分钟生效，期间可能提示 QPS 限制。
- **Sightengine**：注册 [sightengine.com](https://sightengine.com)，在 Dashboard 复制 API user 和 API secret。免费额度 2000 次/月、500 次/天；复制时别把页面上的「REVEAL」字样一起带进来。

**③ 分数怎么算**

- **百度**：图片被判为「不合规 / 疑似」时，取命中项的最高置信度 × 100；合规图片为 0 分。不受下方权重影响。
- **Sightengine**：接口返回图片落在各档的概率，涩度 = Σ（概率 × 权重）× 100。权重范围 0~1，越大该档越「涩」，留空则用默认值：

| 权重 `weights.*` | 对应内容 | 默认 |
| :--- | :--- | :--- |
| `mildly_suggestive` | 事业线 / 泳装 / 短裙 | 0.1 |
| `suggestive` | 艺术裸体 / 姿势暗示 | 0.25 |
| `very_suggestive` | 内衣 / 未露点的脱衣 | 0.45 |
| `erotica` | 露胸 / 臀 / 私处 | 0.75 |
| `sexual_display` | 露性器 | 0.9 |
| `sexual_activity` | 性行为 | 1.0 |

> 默认刻意压低了 `mildly_suggestive`，避免泳装图被判成高分；觉得打分偏松或偏严，调这一档最明显。

**④ 冷却与评语**

| 配置项 | 默认 | 说明 |
| :--- | :--- | :--- |
| `isCD` | `true` | 是否开启冷却，主人不受限制 |
| `CD` | `60` | 冷却时长（分钟，最小 1），按人计算，打分成功后开始计时 |
| `dic` | 内置 10 条 | 评语列表，依次对应 0~10、10~20 … 90~100 分，可自由改写 |

</details>


<a name="contact"></a>

## 💌 交流反馈

遇到问题或有新点子，欢迎提 Issue / PR，或加入 **大晴王朝 · QQ 群 912363090** 一起玩~

[![加入QQ群](https://img.shields.io/badge/点击加入-大晴王朝%20912363090-12b7f5?style=for-the-badge&logo=tencentqq)](https://qun.qq.com/universal-share/share?ac=1&authKey=vaayVDiP9soOVbKeG0YpOEy%2FXXOynz%2Bv%2BH8%2F2FTHKgT6prWnzNJObfjLa3z5I73T&busi_data=eyJncm91cENvZGUiOiI5MTIzNjMwOTAiLCJ0b2tlbiI6ImdlSFFhMnlydkFEZWV5M3FIVnhWNFRSSGVwWndySnNkTmRXdUhaRXcxaFMvUk9mWWpOeUMxR0o3VEtpcXZ3bGUiLCJ1aW4iOiIzMTcxNDE5NzA2In0%3D&data=2bE0k_euv8SPtnSWv8Ph6ZWuC8uU4R_YxH4b0ojn5uUSejkqPKbgBnLDxjcQExxlsRdh3Uc0EnuGp701zD0Gmw&svctype=4&tempid=h5_group_info)

**致谢**

- [TRSS-Yunzai](https://github.com/TimeRainStarSky/Yunzai) —— 阿晴运行的机器人框架
- [xitian-plugin](https://github.com/XiTianGame/xitian-plugin) / [siliconflow-plugin](https://github.com/AIGC-Yunzai/siliconflow-plugin) —— 带来诸多灵感的优秀项目

---

<div align="center">

<img src="./resources/logo/logo.png" width="48" alt="AQing-plugin">

<sub>本插件仅供学习与个人娱乐使用，请勿用于商业或违规用途；部分数据来自第三方接口，准确性以实际为准。</sub><br>
<sub>Released under the GPL-3.0 License · Made with mldqzs</sub>

</div>
