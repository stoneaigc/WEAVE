/**
 * 飞书知识库归档的凭据与落点配置。
 *
 * 落 `data/lark-config.json` 而不是入库，理由与 publishConfig.js 完全一致：
 * 备份是 `VACUUM INTO` 复制整库，凭据进库就会被每一份备份带走。
 *
 * 与公众号凭据分开存一个文件，而不是塞进 publish-config.json：
 * 两者的失效影响面不同——公众号凭据丢了只是发不了文章，
 * 飞书这里一旦配错，成稿正文会被写到别人的知识库里去。
 */

import fs from 'node:fs'
import path from 'node:path'
import { DATA_DIR } from './db.js'

const CONFIG_PATH = path.join(DATA_DIR, 'lark-config.json')

const EMPTY = {
  app_id: '',
  app_secret: '',
  // wiki = 挂到知识库节点下；folder = 直接放进云文档文件夹（wiki 走不通时的退路）
  target: 'wiki',
  space_id: '',
  parent_node_token: '',
  folder_token: ''
}

const ENV = {
  app_id: () => process.env.LARK_APP_ID || '',
  app_secret: () => process.env.LARK_APP_SECRET || '',
  space_id: () => process.env.LARK_SPACE_ID || '',
  parent_node_token: () => process.env.LARK_PARENT_NODE_TOKEN || '',
  folder_token: () => process.env.LARK_FOLDER_TOKEN || ''
}

function readRaw() {
  try {
    if (!fs.existsSync(CONFIG_PATH)) return { ...EMPTY }
    return { ...EMPTY, ...JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) }
  } catch {
    return { ...EMPTY }
  }
}

export function maskKey(key) {
  if (!key) return ''
  if (key.length <= 8) return '****'
  return `${key.slice(0, 4)}****${key.slice(-4)}`
}

function pick(fileVal, envFn) {
  const f = String(fileVal || '').trim()
  if (f) return { value: f, source: 'file' }
  const e = String(envFn() || '').trim()
  return e ? { value: e, source: 'env' } : { value: '', source: 'none' }
}

export function resolve() {
  const c = readRaw()
  const appId = pick(c.app_id, ENV.app_id)
  const appSecret = pick(c.app_secret, ENV.app_secret)
  const spaceId = pick(c.space_id, ENV.space_id)
  const parentNode = pick(c.parent_node_token, ENV.parent_node_token)
  const folderToken = pick(c.folder_token, ENV.folder_token)
  const target = String(c.target || 'wiki') === 'folder' ? 'folder' : 'wiki'

  return {
    appId: appId.value,
    appSecret: appSecret.value,
    target,
    spaceId: spaceId.value,
    parentNodeToken: parentNode.value,
    folderToken: folderToken.value,
    sources: {
      appId: appId.source,
      appSecret: appSecret.source,
      spaceId: spaceId.source,
      parentNodeToken: parentNode.source,
      folderToken: folderToken.source
    }
  }
}

export function getSecret() {
  return resolve()
}

export function getPublic() {
  const r = resolve()
  return {
    app_id: r.appId,
    app_secret_masked: maskKey(r.appSecret),
    target: r.target,
    space_id: r.spaceId,
    parent_node_token: r.parentNodeToken,
    folder_token: r.folderToken,
    configured: Boolean(r.appId && r.appSecret),
    // 落点没配就别让用户去点归档：写进知识库根目录会很难找
    targetReady: r.target === 'wiki' ? Boolean(r.spaceId) : Boolean(r.folderToken),
    sources: r.sources
  }
}

const FIELDS = ['app_id', 'app_secret', 'target', 'space_id', 'parent_node_token', 'folder_token']

/** 与 AI / 公众号配置同款约定：留空或含 **** 视为不修改 */
export function save(patch) {
  const next = { ...readRaw() }
  for (const k of FIELDS) {
    const v = patch?.[k]
    if (typeof v !== 'string') continue
    const t = v.trim()
    if (!t || t.includes('****')) continue
    next[k] = t
  }
  if (next.target !== 'folder') next.target = 'wiki'
  if (patch?.clear_secret === true) next.app_secret = ''
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), 'utf8')
  return getPublic()
}
