function qs(params = {}) {
  const s = new URLSearchParams(
    Object.entries(params).filter(([, v]) => v !== '' && v != null && v !== false)
  ).toString()
  return s ? '?' + s : ''
}

const DEFAULT_TIMEOUT = 20000
const AI_TIMEOUT = 90000

/**
 * AI 成稿 / 适配 / 诊断要跑 10 秒以上，用普通阈值会把正常请求误判成超时。
 * 这里按路径给长阈值，而不是在调用点各传一次，漏一个就会「慢接口永久 loading」。
 */
const AI_PATHS = [
  /\/drafts\/generate$/,
  /\/drafts\/refine$/,
  /\/accounts\/\d+\/diagnose$/,
  // 单篇对比分析会调模型做解读，也要长阈值
  /\/accounts\/\d+\/posts\/analyze$/,
  /\/topics\/ai-suggest$/,
  /\/materials\/search$/,
  /\/settings\/ai\/test$/,
  // 换 access_token 要走微信接口，慢的时候十几秒
  /\/settings\/publish\/test$/,
  // 立即执行一次会真跑一轮采集，几十秒很正常
  /\/schedules\/\d+\/run$/
]

function timeoutFor(path) {
  return AI_PATHS.some((re) => re.test(path)) ? AI_TIMEOUT : DEFAULT_TIMEOUT
}

async function request(path, options = {}) {
  const ms = options.timeout || timeoutFor(path)
  // 没有超时的话 socket 挂住时调用方的 loading 永远不复位，按钮会一直禁用
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), ms)
  try {
    const res = await fetch(`/api${path}`, {
      headers: { 'Content-Type': 'application/json' },
      ...options,
      signal: ctrl.signal
    })

    // 服务端崩了会返回 HTML 500，直接 res.json() 会失败并把真实原因吞掉
    const ct = res.headers.get('content-type') || ''
    const payload = ct.includes('application/json')
      ? await res.json().catch(() => null)
      : { ok: false, error: (await res.text().catch(() => '')).slice(0, 200) || res.statusText }

    if (!res.ok) throw new Error(`${payload?.error || res.statusText || '请求失败'}（HTTP ${res.status}）`)
    if (!payload) throw new Error('响应解析失败：服务返回的不是 JSON')
    if (!payload.ok) throw new Error(payload.error || '请求失败')
    return payload
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`请求超时（${ms / 1000}s），请检查服务是否还在运行`)
    throw e
  } finally {
    clearTimeout(timer)
  }
}

const post = (path, body = {}) =>
  request(path, { method: 'POST', body: JSON.stringify(body) })
const put = (path, body = {}) => request(path, { method: 'PUT', body: JSON.stringify(body) })
const patch = (path, body = {}) => request(path, { method: 'PATCH', body: JSON.stringify(body) })
const del = (path) => request(path, { method: 'DELETE' })

export const api = {
  health: () => request('/health'),

  getAiSettings: () => request('/settings/ai'),
  saveAiSettings: (payload) => post('/settings/ai', payload),
  testAiSettings: (payload) => post('/settings/ai/test', payload),
  getAiModels: (force = false) => request(`/settings/ai/models${force ? '?force=1' : ''}`),
  getPublishSettings: () => request('/settings/publish'),
  savePublishSettings: (payload) => post('/settings/publish', payload),
  testPublishSettings: (payload) => post('/settings/publish/test', payload),

  getSources: () => request('/hotspots/sources'),
  // window 透传给后端：'all' / '0' 不限，数字为最近 N 小时；不传则用后端缺省口径
  getHotspots: (params = {}) => request(`/hotspots/list${qs(params)}`),
  getRising: (params = {}) => request(`/hotspots/rising${qs(params)}`),
  collect: (key = '') => post('/hotspots/collect', { key }),
  toggleSource: (key) => post(`/hotspots/sources/${encodeURIComponent(key)}/toggle`),
  testSource: (payload) => post('/hotspots/sources/test', payload),
  createSource: (payload) => post('/hotspots/sources', payload),
  updateSource: (key, payload) => put(`/hotspots/sources/${encodeURIComponent(key)}`, payload),
  deleteSource: (key) => del(`/hotspots/sources/${encodeURIComponent(key)}`),
  getCollectStatus: () => request('/hotspots/collect/status'),

  getTopics: (params = {}) => request(`/topics${qs(params)}`),
  createTopic: (payload) => post('/topics', payload),
  createTopicFromHotspot: (hotspotId) => post('/topics/from-hotspot', { hotspot_id: hotspotId }),
  batchFromHotspots: (ids) => post('/topics/batch-from-hotspots', { ids }),
  updateTopicStatus: (id, status) => patch(`/topics/${id}/status`, { status }),
  updateTopic: (id, payload) => put(`/topics/${id}`, payload),
  deleteTopic: (id) => del(`/topics/${id}`),
  aiSuggestTopics: (count = 30) => post('/topics/ai-suggest', { count }),
  adoptSuggestions: (items) => post('/topics/ai-suggest/adopt', { items }),

  searchMaterials: (payload) => post('/materials/search', payload),
  getMaterials: (params = {}) => request(`/materials${qs(params)}`),
  getMaterialStatus: () => request('/materials/status'),
  materialToTopic: (id) => post(`/materials/${id}/to-topic`),
  materialsBatchToTopics: (ids) => post('/materials/batch-to-topics', { ids }),
  deleteMaterial: (id) => del(`/materials/${id}`),

  getPlatforms: () => request('/drafts/platforms'),
  getDrafts: (params = {}) => request(`/drafts${qs(params)}`),
  getDraft: (id) => request(`/drafts/${id}`),
  createDraft: (payload) => post('/drafts', payload),
  generateDraft: (payload) => post('/drafts/generate', payload),
  updateDraft: (id, payload) => put(`/drafts/${id}`, payload),
  updateDraftStatus: (id, status) => patch(`/drafts/${id}/status`, { status }),
  deleteDraft: (id) => del(`/drafts/${id}`),
  adaptDraft: (id, platform) => post(`/drafts/${id}/adapt`, { platform }),
  adaptAll: (id) => post(`/drafts/${id}/adapt-all`),
  refineDraft: (payload) => post('/drafts/refine', payload),
  updateDraftVersion: (id, platform, body) => put(`/drafts/${id}/versions/${platform}`, { body }),
  removeDraftVersion: (id, platform) => del(`/drafts/${id}/versions/${platform}`),
  publishDraft: (id, platform) => post(`/drafts/${id}/publish/${platform}`),

  // 排版：结构化正文 → 公众号可用的内联样式 HTML
  getLayoutThemes: () => request('/drafts/layout/themes'),
  renderDraft: (id, params = {}) => request(`/drafts/${id}/render${qs(params)}`),
  structureDraft: (id) => post(`/drafts/${id}/structure`),
  updateDraftOutline: (id, outline) => put(`/drafts/${id}/outline`, { outline }),

  // 发布台账：发过什么、发在哪个平台、什么时候
  getPublishes: (params = {}) => request(`/publishes${qs(params)}`),
  getPublishStats: () => request('/publishes/stats'),
  createPublish: (payload) => post('/publishes', payload),
  deletePublish: (id) => del(`/publishes/${id}`),

  getAccounts: (params = {}) => request(`/accounts${qs(params)}`),
  createAccount: (payload) => post('/accounts', payload),
  getAccount: (id) => request(`/accounts/${id}`),
  deleteAccount: (id) => del(`/accounts/${id}`),
  saveMetrics: (id, payload) => post(`/accounts/${id}/metrics`, payload),
  parseMetrics: (id, text) => post(`/accounts/${id}/metrics/parse`, { text }),
  wechatStatus: (id) => request(`/accounts/${id}/wechat-status`),
  fetchWechatMetrics: (id, start, end) => request(`/accounts/${id}/wechat-metrics?start=${start}&end=${end}`),
  deleteMetric: (id, metricId) => del(`/accounts/${id}/metrics/${metricId}`),
  getPosts: (id) => request(`/accounts/${id}/posts`),
  createPost: (id, payload) => post(`/accounts/${id}/posts`, payload),
  updatePost: (id, postId, payload) => put(`/accounts/${id}/posts/${postId}`, payload),
  deletePost: (id, postId) => del(`/accounts/${id}/posts/${postId}`),
  analyzePosts: (id, ai = true) => post(`/accounts/${id}/posts/analyze`, { ai }),
  setAccountFlag: (id, flag, note = '') => patch(`/accounts/${id}/flag`, { flag, flag_note: note }),
  diagnose: (id) => post(`/accounts/${id}/diagnose`),
  diagItemToTopic: (itemId) => post(`/accounts/diagnosis-items/${itemId}/to-topic`),
  toggleDiagAdopt: (itemId, adopted) => patch(`/accounts/diagnosis-items/${itemId}/adopt`, { adopted }),

  getScheduleTypes: () => request('/schedules/types'),
  getSchedules: () => request('/schedules'),
  createSchedule: (payload) => post('/schedules', payload),
  updateSchedule: (id, payload) => put(`/schedules/${id}`, payload),
  deleteSchedule: (id) => del(`/schedules/${id}`),
  toggleSchedule: (id) => post(`/schedules/${id}/toggle`),
  runSchedule: (id) => post(`/schedules/${id}/run`),
  getScheduleRuns: (id, limit = 20) => request(`/schedules/${id}/runs?limit=${limit}`),

  getDaily: (date = '') => request(`/hotspots/daily${date ? `?date=${encodeURIComponent(date)}` : ''}`),
  collectDaily: () => post('/hotspots/daily/collect'),

  // 飞书知识库归档（单向：织流 → 飞书）
  getLarkSettings: () => request('/lark/config'),
  saveLarkSettings: (payload) => post('/lark/config', payload),
  testLarkSettings: (payload) => post('/lark/test', payload),
  archiveDraft: (id) => post('/lark/archive', { draft_id: id }),
  archiveDraftForce: (id) => post('/lark/archive', { draft_id: id, force: true }),
  archiveVersion: (id, platform) => post(`/lark/archive/${id}/version/${platform}`),

  // 回收站
  getTrash: (params = {}) => request(`/trash${qs(params)}`),
  restoreTrash: (id) => post('/trash/restore', { id }),
  purgeTrash: (id) => del(`/trash/${id}`),
  emptyTrash: () => post('/trash/empty'),

  getBackup: () => request('/system/backup'),
  runBackup: (force = false) => post('/system/backup', { force }),
  saveBackupOffsite: (payload) => put('/system/backup/offsite', payload),

  getNotifies: () => request('/notifies'),
  createNotify: (payload) => post('/notifies', payload),
  updateNotify: (id, payload) => put(`/notifies/${id}`, payload),
  deleteNotify: (id) => del(`/notifies/${id}`),
  toggleNotify: (id) => post(`/notifies/${id}/toggle`),
  testNotify: (id) => post(`/notifies/${id}/test`)
}
