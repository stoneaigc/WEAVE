/**
 * 发布通道凭据配置（公众号）。
 *
 * 为什么不塞进数据库：备份用 `VACUUM INTO` 复制整个库，凭据一进库就会被
 * 每一个备份文件带走——备份是给人到处拷的，appsecret 跟着跑就等于到处丢钥匙。
 * 所以跟 ai-config.json 一样单独落一个文件，备份时不会带走。
 *
 * 环境变量仍然生效，作为兜底：已经按老方式部署的人重启后行为不变
 * （实际是「文件优先，没有文件再退回环境变量」）。页面保存后**立即生效**，
 * 不用重启——这是页面可配的全部意义所在。
 */

import fs from 'node:fs'
import path from 'node:path'
import { DATA_DIR } from './db.js'

const CONFIG_PATH = path.join(DATA_DIR, 'publish-config.json')

/**
 * article_type 默认留空而不是 'news'：留空时 `pick()` 才会如实报 source='none'，
 * 否则一个没配过的值会被当成"用户存在文件里的"，来源标注就失真了。
 * 真正用到时由 resolve() 统一兜成 'news'。
 */
const EMPTY = {
  wechat_app_id: '',
  wechat_app_secret: '',
  wechat_thumb_media_id: '',
  wechat_article_type: ''
}

/** 环境变量兜底：文件没配时退回它，老部署不用改 */
const ENV = {
  wechat_app_id: () => process.env.WECHAT_APPID || '',
  wechat_app_secret: () => process.env.WECHAT_APPSECRET || '',
  wechat_thumb_media_id: () => process.env.WECHAT_THUMB_MEDIA_ID || '',
  wechat_article_type: () => process.env.WECHAT_ARTICLE_TYPE || ''
}

function readRaw() {
  try {
    if (!fs.existsSync(CONFIG_PATH)) return { ...EMPTY }
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'))
    return { ...EMPTY, ...raw }
  } catch {
    return { ...EMPTY }
  }
}

export function maskKey(key) {
  if (!key) return ''
  if (key.length <= 8) return '****'
  return `${key.slice(0, 4)}****${key.slice(-4)}`
}

/** 区分「页面存的」和「环境变量给的」，否则用户改了页面却不生效会以为是 bug */
function pick(fileVal, envFn) {
  const f = String(fileVal || '').trim()
  if (f) return { value: f, source: 'file' }
  const e = String(envFn() || '').trim()
  return e ? { value: e, source: 'env' } : { value: '', source: 'none' }
}

export function resolve() {
  const c = readRaw()
  const id = pick(c.wechat_app_id, ENV.wechat_app_id)
  const secret = pick(c.wechat_app_secret, ENV.wechat_app_secret)
  const thumb = pick(c.wechat_thumb_media_id, ENV.wechat_thumb_media_id)
  const type = pick(c.wechat_article_type, ENV.wechat_article_type)
  return {
    appId: id.value,
    appSecret: secret.value,
    thumbMediaId: thumb.value,
    articleType: type.value === 'newspic' ? 'newspic' : 'news',
    sources: {
      appId: id.source,
      appSecret: secret.source,
      thumbMediaId: thumb.source,
      articleType: type.source
    }
  }
}

export function getPublic() {
  const r = resolve()
  return {
    wechat_app_id: r.appId,
    wechat_app_secret_masked: maskKey(r.appSecret),
    wechat_thumb_media_id: r.thumbMediaId,
    wechat_article_type: r.articleType,
    configured: Boolean(r.appId && r.appSecret),
    sources: r.sources
  }
}

export function getSecret() {
  return resolve()
}

/**
 * 保存。两个约定跟 AI 配置保持一致，否则用户会在两处踩不同的坑：
 *   1. 留空 = 不修改（保存时不会把已有凭据冲掉）
 *   2. 值里含 **** = 不修改（那是回显的掩码，不是真值，写回去会存成一串星号）
 */
export function save(patch) {
  const current = readRaw()
  const next = { ...current }
  for (const k of ['wechat_app_id', 'wechat_app_secret', 'wechat_thumb_media_id', 'wechat_article_type']) {
    const v = patch[k]
    if (typeof v !== 'string') continue
    const trimmed = v.trim()
    if (!trimmed || trimmed.includes('****')) continue
    next[k] = trimmed
  }
  if (patch.clear_secret === true) next.wechat_app_secret = ''
  if (next.wechat_article_type !== 'newspic') next.wechat_article_type = 'news'
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), 'utf8')
  return getPublic()
}
