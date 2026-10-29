/**
 * 自动发布通道注册表。
 *
 * 各平台发布接口的开放程度差异极大：公众号个人订阅号一个接口都没有，
 * 小红书/抖音/视频号只对企业或服务方开放。所以这里统一成
 * 「一个平台一个 publisher，统一签名」，通道没开通时前端按钮自动不出，
 * 不用改任何页面代码。
 *
 * publisher 契约（新增平台照抄这个形状即可）：
 *   {
 *     status: 'supported' | 'planned' | 'blocked',
 *     note:   '给用户在 UI 上看的一句话说明',
 *     blocker: 'blocked 时写清卡在哪（资质/接口/合规）',
 *     publish: async ({ draft, version, account, images }) => ({ url, remoteId })
 *   }
 *
 * publish 抛错即视为发布失败，前端直接展示 message，不需要额外错误码约定。
 */

import fs from 'node:fs'
import path from 'node:path'
import { getSecret } from './publishConfig.js'

const PLANNED = (note) => ({ status: 'planned', note, publish: null })

/* ------------------------------------------------------------------ *
 * 微信公众号
 *
 * 官方接口是通的（draft/add → freepublish/submit），卡点在资质：
 *   个人主体订阅号  —— 内容类接口一个都没有，草稿/发布/素材全不可调
 *   未认证企业号    —— 2025-07 起发布接口权限已被回收
 *   已认证服务号/订阅号 —— 草稿箱 + 发布 + 素材管理全通
 * 也就是说：这段代码能不能用，取决于号认没认证，不取决于代码。
 *
 * 配置方式（v0.7 起两条路都通）：
 *   1. 设置页「发布通道」里填，保存后立即生效，不用重启 —— 推荐
 *   2. 启动前设 WECHAT_APPID / WECHAT_APPSECRET 等环境变量 —— 兜底，页面没配时退回它
 * 两条都没有就是 blocked。
 * ------------------------------------------------------------------ */

const API = 'https://api.weixin.qq.com/cgi-bin'

let wechatToken = { value: '', expiresAt: 0, secret: '' }

async function wechatFetch(url, init = {}, timeoutMs = 20000) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    return await fetch(url, { ...init, signal: ctrl.signal })
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 这三个导出给取数模块（wechatMetrics.js）复用，避免那边再抄一遍鉴权。
 * 为什么不把取数也写进来：这个文件的职责是「发布」，混进来之后改发布逻辑
 * 要担心影响取数，反过来也一样。共用的只是底下这层 HTTP 与 token。
 */
export { wechatFetch }
export { wechatJson }
export { getWechatToken }
export const WECHAT_API = API

/** 微信的错误藏在 200 响应的 body 里，只看 HTTP 状态码会全程误判成功 */
async function wechatJson(res) {
  const json = await res.json().catch(() => null)
  if (!json) return { errcode: -1, errmsg: `响应不是 JSON（HTTP ${res.status}）` }
  const code = json.errcode ?? json.errCode ?? 0
  if (Number(code) !== 0) {
    return { errcode: Number(code), errmsg: json.errmsg || json.errMsg || `errcode=${code}` }
  }
  return { errcode: 0, data: json }
}

async function getWechatToken() {
  const env = getSecret()
  if (!env.appId || !env.appSecret) throw new Error('公众号凭据未配置，先去设置页填 AppID 与 AppSecret')
  /**
   * 缓存按 secret 做 key，不只是按时间。
   * 用户在设置页换了号（或改了 secret）之后，旧 token 必须立刻作废——
   * 否则接下来发的文章会跑到旧号上去，而且用户完全不会察觉。
   */
  if (
    wechatToken.value &&
    wechatToken.secret === env.appSecret &&
    Date.now() < wechatToken.expiresAt - 60_000
  ) {
    return wechatToken.value
  }
  const url = `${API}/token?grant_type=client_credential&appid=${encodeURIComponent(
    env.appId
  )}&secret=${encodeURIComponent(env.appSecret)}`
  const res = await wechatFetch(url)
  const r = await wechatJson(res)
  if (r.errcode !== 0) {
    throw new Error(`换取 access_token 失败：${r.errmsg}（${r.errcode}）`)
  }
  // 官方给 7200 秒，这里按 2 小时存
  wechatToken = { value: r.data.access_token, expiresAt: Date.now() + 7200_000, secret: env.appSecret }
  return wechatToken.value
}

/**
 * 设置页「测试连接」用：换得到 access_token 就说明 AppID/Secret 是对的。
 * 不带任何副作用，不会发文章、不会建草稿。
 */
export async function testWechatConnection() {
  await getWechatToken()
  return { success: true }
}

const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }

/**
 * 上传永久图片素材，返回 media_id。
 * 公众号正文和贴图里的图必须是上传后的永久素材，外链一律不显示 —— 这是最常踩的坑。
 */
export async function uploadWechatImage(filePath) {
  if (!fs.existsSync(filePath)) throw new Error(`找不到图片：${filePath}`)
  const stat = fs.statSync(filePath)
  if (stat.size > 10 * 1024 * 1024) throw new Error(`图片超过 10MB：${path.basename(filePath)}`)

  const token = await getWechatToken()
  const buf = await fs.promises.readFile(filePath)
  const form = new FormData()
  form.append(
    'media',
    new Blob([buf], { type: MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream' }),
    path.basename(filePath)
  )
  const res = await wechatFetch(`${API}/material/add_material?access_token=${token}&type=image`, {
    method: 'POST',
    body: form
  })
  const r = await wechatJson(res)
  if (r.errcode !== 0) throw new Error(`上传图片素材失败：${r.errmsg}（${r.errcode}）`)
  return r.data.media_id
}

/** 纯文本正文 → 公众号 HTML。微信不认 Markdown，只能自己包 <p> */
function bodyToHtml(text) {
  const esc = (s) =>
    String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return String(text || '')
    .split(/\n{1,}/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => `<p>${esc(line)}</p>`)
    .join('')
}

async function publishWechat({ draft, version, images = [] }) {
  const env = getSecret()
  const token = await getWechatToken()
  const title = String(draft?.title || '').slice(0, 32)
  if (!title) throw new Error('成稿没有标题，公众号草稿必须有标题')

  let articles
  if (env.articleType === 'newspic') {
    // 图片消息（贴图）：最多 20 张，第一张当封面，没有正文位
    if (!images.length) {
      throw new Error('贴图消息需要至少一张图片：发布时传入 image_paths（本地图片绝对路径）')
    }
    const list = []
    for (const p of images.slice(0, 20)) {
      list.push({ image_media_id: await uploadWechatImage(p) })
    }
    articles = [{ article_type: 'newspic', title, image_info: { image_list: list } }]
  } else {
    // 图文消息：正文用适配版（没有就退回原稿），封面优先用配置里的永久素材，
    // 没配则把第一张图传上去当封面
    let thumb = env.thumbMediaId
    if (!thumb && images.length) thumb = await uploadWechatImage(images[0])
    if (!thumb) {
      throw new Error('图文消息必须有封面：在设置页填封面素材 ID，或在发布时传 image_paths')
    }
    articles = [
      {
        title,
        author: '',
        digest: String(version?.body || draft?.body || '').slice(0, 100),
        content: bodyToHtml(version?.body || draft?.body || ''),
        thumb_media_id: thumb,
        need_open_comment: 0,
        only_fans_can_comment: 0
      }
    ]
  }

  const addRes = await wechatFetch(`${API}/draft/add?access_token=${token}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ articles })
  })
  const added = await wechatJson(addRes)
  if (added.errcode !== 0) throw new Error(`写入草稿箱失败：${added.errmsg}（${added.errcode}）`)
  const mediaId = added.data.media_id

  const pubRes = await wechatFetch(`${API}/freepublish/submit?access_token=${token}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ media_id: mediaId })
  })
  const pub = await wechatJson(pubRes)
  if (pub.errcode !== 0) {
    // 53503/53504/53505 是「草稿没过发布检查」，只能回后台手动保存一次再发
    throw new Error(`提交发布失败：${pub.errmsg}（${pub.errcode}）`)
  }

  return {
    url: 'https://mp.weixin.qq.com/',
    remoteId: pub.data.publish_id || mediaId,
    mediaId,
    // 提交成功 ≠ 发布完成，后面还有原创声明和平台审核
    note: '已提交发布任务，最终是否发出以公众号后台与审核结果为准'
  }
}

/**
 * 公众号通道状态**每次调用时算**，不能做成模块常量。
 *
 * 以前是 `const wechatReady = Boolean(...)`，在 import 时就定死了——
 * 于是页面填完凭据必须重启才能生效，页面可配就失去意义。
 * 现在改成运行时读配置，保存即生效。
 */
function wechatInfo() {
  const env = getSecret()
  if (!env.appId || !env.appSecret) {
    return {
      ...PLANNED('公众号：未配置凭据，自动发布通道关闭'),
      status: 'blocked',
      blocker:
        '公众号发布接口只对已认证的服务号/订阅号开放（个人订阅号无任何内容接口，未认证企业号 2025-07 起已被回收权限）。认证后到「设置 → 发布通道」填 AppID 与 AppSecret，保存即生效',
      todo: [
        '认证服务号/订阅号（300 元/年），并在公众号后台配好 IP 白名单',
        '设置页「发布通道」里填 AppID / AppSecret（也可沿用环境变量 WECHAT_APPID / WECHAT_APPSECRET）',
        '发贴图把消息类型切成「图片消息」，发布时传 image_paths（本地图片路径数组）'
      ]
    }
  }
  return {
    status: 'supported',
    note: `公众号：已配置凭据，发${env.articleType === 'newspic' ? '贴图（图片消息）' : '图文消息'}`,
    publish: publishWechat
  }
}

/** 除公众号外的通道目前都是桩，状态与资质强绑定，做成常量足够 */
export const PUBLISHERS = {
  xiaohongshu: {
    ...PLANNED('小红书：无开放发布 API，官方仅对企业号提供合作通道'),
    todo: ['企业号 + 官方开放平台申请', '笔记正文有敏感词与图片规范校验']
  },
  douyin: {
    ...PLANNED('抖音：视频发布需开放平台能力，图文发布仅限合作方'),
    todo: ['开放平台申请 video.create 权限', '需处理视频上传与封面']
  },
  channels: {
    ...PLANNED('视频号：接口仅对企业微信/服务商开放，个人号无通路'),
    todo: ['需企业主体 + 服务商资质', '素材走永久素材接口']
  },
  zhihu: {
    ...PLANNED('知乎：无官方发布 API，历史开放接口已下线'),
    blocker: '官方接口已下线，仅剩模拟浏览器路径，不做'
  },
  weibo: {
    ...PLANNED('微博：开放平台 status 更新接口仍在，需应用审核'),
    todo: ['开放平台应用审核通过后可用 statuses/share', '字数限制 140，需先截断']
  },
  toutiao: {
    ...PLANNED('今日头条：自媒体平台无公开发布 API'),
    blocker: '无开放接口，不做'
  }
}

/** 供 /api/drafts/platforms 下发，前端据此决定按钮是否出现 */
export function publishInfo(key) {
  const p = key === 'wechat' ? wechatInfo() : PUBLISHERS[key]
  if (!p) return { status: 'planned', note: '该平台尚未登记发布通道' }
  return { status: p.status, note: p.note, blocker: p.blocker, todo: p.todo }
}

/** 唯一发布入口。通道没开通时返回 501 —— 这是「能力未就绪」，不是服务故障 */
export async function publish({ platform, draft, version, images = [] }) {
  const p = platform === 'wechat' ? wechatInfo() : PUBLISHERS[platform]
  if (!p || !p.publish) {
    const err = new Error(
      p?.blocker
        ? `${p.note}。${p.blocker}`
        : `${p?.note || '该平台'}：自动发布通道暂未开通，当前走「复制 + 手动发布」`
    )
    err.status = 501
    throw err
  }
  return p.publish({ draft, version, images })
}
