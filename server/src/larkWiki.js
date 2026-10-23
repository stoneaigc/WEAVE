/**
 * 飞书知识库归档（单向：织流 → 飞书）。
 *
 * 一次归档是四步：
 *   1. 换 tenant_access_token（自建应用，app_id + app_secret）
 *   2. 建一个 docx（知识库节点或云文档文件夹，取决于 target）
 *   3. 用官方的 convert 接口把 Markdown 转成 blocks
 *      —— 不自己写 Markdown 解析器：成稿里有标题、列表、引用、代码块，
 *         手写解析迟早在某个边界上出错，而官方这个接口就是干这个的
 *   4. 把 blocks 批量插进文档
 *
 * 顺序刻意是「先建空文档 → 再写内容」，不是「先写内容再建」：
 * 反过来做的话，内容写失败会留下一个已经挂进知识库的空节点，
 * 用户还得自己跑去删。现在失败时留下的是一篇没人见过的孤儿文档。
 *
 * 关于身份：全程用 tenant_access_token（应用身份），不用 user_access_token。
 * 用户身份要在服务端存 refresh_token 并长期续期，对一个要无人值守跑的服务
 * 来说是多一个会静默失效的环节；应用身份只要把应用加进知识库成员即可。
 */

import { getSecret } from './larkConfig.js'

const OPEN = 'https://open.feishu.cn'
const TIMEOUT_MS = 20000

let tokenCache = { value: '', expiresAt: 0, secret: '' }

async function api(pathname, { method = 'GET', body, token } = {}) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    const res = await fetch(`${OPEN}${pathname}`, {
      method,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal
    })
    const json = await res.json().catch(() => null)
    if (!json) throw new Error(`响应不是 JSON（HTTP ${res.status}）`)
    /**
     * 飞书与微信一样：错误藏在 200 的 body 里，只看 HTTP 状态码会全程误判成功。
     * code 非 0 一律抛，并把官方原文带回给用户——缺权限时那句原文比我们
     * 翻译过的任何一句都准（它会直接告诉你少了哪个 scope）。
     */
    if (Number(json.code ?? 0) !== 0) {
      const err = new Error(json.msg || `飞书返回 code=${json.code}`)
      err.code = Number(json.code)
      err.larkCode = Number(json.code ?? 0)
      err.raw = json
      throw err
    }
    return json.data ?? {}
  } finally {
    clearTimeout(timer)
  }
}

/** token 缓存按 appSecret 做 key：换应用后旧 token 必须立刻作废 */
async function getTenantToken(cfg) {
  if (
    tokenCache.value &&
    tokenCache.secret === cfg.appSecret &&
    Date.now() < tokenCache.expiresAt - 300_000
  ) {
    return tokenCache.value
  }
  const data = await api('/open-apis/auth/v3/tenant_access_token/internal', {
    method: 'POST',
    body: { app_id: cfg.appId, app_secret: cfg.appSecret }
  })
  const ttl = Number(data.expire || 7200)
  tokenCache = {
    value: data.tenant_access_token,
    expiresAt: Date.now() + ttl * 1000,
    secret: cfg.appSecret
  }
  return tokenCache.value
}

/**
 * 建一篇空文档，返回 { documentId, url, nodeToken }。
 * wiki 模式下节点与文档是一起建的：POST nodes 会同时产出底层 docx，
 * 响应里的 obj_token 才是能写内容的 document_id（node_token 只是目录上的位置）。
 */
async function createContainer(token, cfg, title) {
  if (cfg.target === 'folder') {
    const d = await api('/open-apis/docx/v1/documents', {
      method: 'POST',
      token,
      body: { title, folder_token: cfg.folderToken }
    })
    const doc = d.document || {}
    return {
      documentId: doc.document_id,
      nodeToken: null,
      url: buildUrl(doc.document_id, 'docx')
    }
  }

  const d = await api(`/open-apis/wiki/v2/spaces/${encodeURIComponent(cfg.spaceId)}/nodes`, {
    method: 'POST',
    token,
    body: {
      obj_type: 'docx',
      node_type: 'origin',
      title,
      ...(cfg.parentNodeToken ? { parent_node_token: cfg.parentNodeToken } : {})
    }
  })
  const node = d.node || {}
  return {
    documentId: node.obj_token,
    nodeToken: node.node_token,
    url: buildUrl(node.node_token, 'wiki')
  }
}

function buildUrl(token, kind) {
  if (!token) return ''
  return kind === 'wiki'
    ? `https://feishu.cn/wiki/${token}`
    : `https://feishu.cn/docx/${token}`
}

/** Markdown → blocks。官方 convert 接口，支持 标题/列表/引用/代码/表格 */
async function convertBlocks(token, documentId, markdown) {
  const d = await api('/open-apis/docx/v1/documents/blocks/convert', {
    method: 'POST',
    token,
    body: { content_type: 'markdown', content: markdown }
  })
  return d.blocks || []
}

/** 批量插入：单次上限 1000 块，超了要分批，否则接口直接拒 */
async function insertBlocks(token, documentId, blocks) {
  const MAX = 1000
  let inserted = 0
  for (let i = 0; i < blocks.length; i += MAX) {
    const chunk = blocks.slice(i, i + MAX)
    await api(
      `/open-apis/docx/v1/documents/${documentId}/blocks/${documentId}/children?document_revision_id=-1`,
      { method: 'POST', token, body: { children: chunk, index: inserted } }
    )
    inserted += chunk.length
  }
  return inserted
}

/** 成稿正文 → Markdown：正文本身是纯文本，这里只补标题与元信息 */
export function buildMarkdown({ title, body, platformLabel, publishedAt }) {
  const head = [`# ${title || '未命名'}`]
  const meta = []
  if (platformLabel) meta.push(`平台：${platformLabel}`)
  if (publishedAt) meta.push(`归档时间：${publishedAt}`)
  if (meta.length) head.push('', `> ${meta.join(' · ')}`)
  head.push('', String(body || '').trim() || '（正文为空）')
  return head.join('\n')
}

/**
 * 归档一篇成稿。
 * @returns {Promise<{url: string, documentId: string, nodeToken: string|null, blocks: number}>}
 */
export async function archive({ title, body, platformLabel }) {
  const cfg = getSecret()
  if (!cfg.appId || !cfg.appSecret) {
    throw Object.assign(new Error('飞书凭据未配置，先去设置页「知识库归档」填 App ID 与 App Secret'), {
      status: 501
    })
  }
  if (cfg.target === 'wiki' && !cfg.spaceId) {
    throw Object.assign(new Error('还没填知识空间 ID（space_id），不知道该归到哪个库'), { status: 501 })
  }
  if (cfg.target === 'folder' && !cfg.folderToken) {
    throw Object.assign(new Error('还没填目标文件夹 token'), { status: 501 })
  }

  const token = await getTenantToken(cfg)
  const container = await createContainer(token, cfg, title || '未命名')
  if (!container.documentId) {
    throw new Error('飞书没返回文档 ID，归档中止（没有写入任何内容）')
  }

  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  const publishedAt = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`

  const markdown = buildMarkdown({ title, body, platformLabel, publishedAt })
  const blocks = await convertBlocks(token, container.documentId, markdown)
  const inserted = blocks.length ? await insertBlocks(token, container.documentId, blocks) : 0

  return { ...container, blocks: inserted }
}

/**
 * 测试连接：换 token + 列一次知识空间。
 * 刻意不建任何文档——测试就该没有副作用，否则每次点「测试」都在知识库里留垃圾。
 */
export async function testConnection() {
  const cfg = getSecret()
  if (!cfg.appId || !cfg.appSecret) {
    return { success: false, error: '还没填 App ID 与 App Secret' }
  }
  try {
    const token = await getTenantToken(cfg)
    const d = await api('/open-apis/wiki/v2/spaces?page_size=50', { token })
    const spaces = (d.items || []).map((s) => ({ space_id: s.space_id, name: s.name }))
    const hint = cfg.target === 'wiki' && cfg.spaceId
      ? spaces.some((s) => s.space_id === cfg.spaceId)
        ? '已填的 space_id 在可见列表里'
        : '⚠️ 已填的 space_id 不在这个列表里：应用多半还没被加进那个知识库'
      : ''
    return { success: true, spaces, hint }
  } catch (e) {
    // 飞书缺权限时 msg 里会直接带 scope 名，原样回显比我们翻译一遍有用
    return { success: false, error: e.message, code: e.larkCode }
  }
}
