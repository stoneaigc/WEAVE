/**
 * 通知通道：把定时任务的运行结果送到群里。
 *
 * 设计上只做「出方向 webhook」一件事。原因很实在：
 *   1. 企业微信 / 飞书 / 钉钉 的群机器人形态完全一致 —— 一个 URL + 可选加签，
 *      三家都能用同一套代码覆盖，装上就能收消息，不用申请应用、不用审核。
 *   2. 通用 webhook 是给「对接」留的口子：把自己的中转服务、Octop、n8n
 *      这类编排工具的接收地址填进来，内容就能进更大的自动化链路。
 *   3. 不做邮件。SMTP 要管发件箱、端口、授权码、退信，对单机自用的中台不值当。
 *
 * 安全口径与采集侧一致：webhook 是服务端主动外发的地址，
 * 保存和发送前都要过 net.js 的公网校验，防止有人把地址填成内网探测口。
 */

import crypto from 'node:crypto'
import { assertPublicUrl } from './net.js'

const TIMEOUT_MS = 10000

export const CHANNEL_TYPES = {
  wecom: {
    label: '企业微信群机器人',
    hint: '群设置 → 群机器人 → 添加，复制 Webhook 地址',
    sign: false
  },
  feishu: {
    label: '飞书自定义机器人',
    hint: '群设置 → 群机器人 → 添加自定义机器人，加签密钥填到下方',
    sign: true
  },
  dingtalk: {
    label: '钉钉机器人',
    hint: '群设置 → 智能群助手 → 添加机器人，安全设置选「加签」',
    sign: true
  },
  generic: {
    label: '通用 Webhook（对接用）',
    hint: 'POST JSON：{ title, text, ts }，可接自建中转 / Octop / n8n',
    sign: false
  }
}

export const CHANNEL_TYPE_KEYS = Object.keys(CHANNEL_TYPES)

/** 飞书加签：HMAC-SHA256(timestamp + "\n" + secret)，timestamp 单位是秒 */
function feishuSign(secret, tsSec) {
  const toSign = `${tsSec}\n${secret}`
  return crypto.createHmac('sha256', toSign).digest('base64')
}

/** 钉钉加签：HMAC-SHA256(timestamp + "\n" + secret)，timestamp 单位是毫秒，sign 要 urlencode */
function dingtalkSign(secret, tsMs) {
  const toSign = `${tsMs}\n${secret}`
  return encodeURIComponent(crypto.createHmac('sha256', toSign).digest('base64'))
}

/**
 * 按类型组装请求体。
 * 三家协议长得不一样，但收的都是同一份内容，所以在这里一次性转好。
 */
function buildRequest(channel, { title, text }) {
  const type = channel.type || 'wecom'
  const secret = (channel.secret || '').trim()
  const now = Date.now()

  if (type === 'feishu') {
    const ts = Math.floor(now / 1000)
    const payload = { msg_type: 'text', content: { text: `${title}\n\n${text}` } }
    if (secret) {
      payload.timestamp = String(ts)
      payload.sign = feishuSign(secret, ts)
    }
    return { url: channel.webhook, payload }
  }

  if (type === 'dingtalk') {
    let url = channel.webhook
    if (secret) {
      url += `${url.includes('?') ? '&' : '?'}timestamp=${now}&sign=${dingtalkSign(secret, now)}`
    }
    return { url, payload: { msgtype: 'markdown', markdown: { title, text } } }
  }

  if (type === 'generic') {
    return { url: channel.webhook, payload: { title, text, ts: now } }
  }

  // 企业微信：markdown 消息，正文上限 4096 字节，超了直接截断，宁可少几条也不要整条失败
  const content = `**${title}**\n${text}`
  return {
    url: channel.webhook,
    payload: {
      msgtype: 'markdown',
      markdown: { content: Buffer.byteLength(content, 'utf8') > 4000 ? `${content.slice(0, 3800)}\n…（已截断）` : content }
    }
  }
}

/** 各家「成功」的判据不一样，统一在这里认一遍，别只看 HTTP 200 */
function parseResult(type, json) {
  if (!json || typeof json !== 'object') return { ok: true, note: '响应不是 JSON，按成功处理' }
  if (type === 'feishu') {
    if (json.code !== undefined && json.code !== 0) return { ok: false, error: json.msg || `飞书返回 code=${json.code}` }
    if (json.StatusCode !== undefined && json.StatusCode !== 0) {
      return { ok: false, error: json.StatusMessage || `飞书返回 StatusCode=${json.StatusCode}` }
    }
    return { ok: true }
  }
  if (json.errcode !== undefined && json.errcode !== 0) {
    return { ok: false, error: json.errmsg || `errcode=${json.errcode}` }
  }
  return { ok: true }
}

/**
 * 往一个通道推送。
 * @returns {Promise<{ok:boolean, error?:string}>} 不抛错 —— 投递失败不该让任务本身判失败
 */
export async function sendToChannel(channel, { title, text }) {
  const guard = assertPublicUrl(channel?.webhook)
  if (!guard.ok) return { ok: false, error: guard.error }

  let req
  try {
    req = buildRequest(channel, { title, text })
  } catch (e) {
    return { ok: false, error: `组装消息失败：${e.message}` }
  }

  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    const res = await fetch(req.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req.payload),
      signal: ctrl.signal
    })
    const raw = await res.text().catch(() => '')
    let json = null
    try {
      json = JSON.parse(raw)
    } catch {
      /* 有的通道成功时返回空串，落到下面的兜底 */
    }
    if (!res.ok && !json) return { ok: false, error: `HTTP ${res.status} ${raw.slice(0, 120)}` }
    const r = parseResult(channel.type, json)
    return r.ok ? { ok: true } : { ok: false, error: r.error }
  } catch (e) {
    if (e.name === 'AbortError') return { ok: false, error: `推送超时（${TIMEOUT_MS / 1000}s）` }
    return { ok: false, error: String(e.message || e) }
  } finally {
    clearTimeout(timer)
  }
}

/** 测试用：发一条固定的样例消息，确认地址、加签、机器人都活着 */
export async function testChannel(channel) {
  const stamp = new Date().toLocaleString('zh-CN', { hour12: false })
  return sendToChannel(channel, {
    title: '织流 · 通道连通测试',
    text: `如果你在群里看到这条消息，说明通道配置正确。\n时间：${stamp}\n通道：${channel.name}（${CHANNEL_TYPES[channel.type]?.label || channel.type}）`
  })
}
