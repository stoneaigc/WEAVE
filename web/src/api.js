function qs(params = {}) {
  const s = new URLSearchParams(
    Object.entries(params).filter(([, v]) => v !== '' && v != null && v !== false)
  ).toString()
  return s ? '?' + s : ''
}

async function request(path, options = {}) {
  const res = await fetch(`/api${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options
  })
  const json = await res.json().catch(() => ({ ok: false, error: '响应解析失败' }))
  if (!json.ok) throw new Error(json.error || '请求失败')
  return json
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

  getSources: () => request('/hotspots/sources'),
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

  getAccounts: (params = {}) => request(`/accounts${qs(params)}`),
  createAccount: (payload) => post('/accounts', payload),
  getAccount: (id) => request(`/accounts/${id}`),
  deleteAccount: (id) => del(`/accounts/${id}`),
  saveMetrics: (id, payload) => post(`/accounts/${id}/metrics`, payload),
  deleteMetric: (id, metricId) => del(`/accounts/${id}/metrics/${metricId}`),
  setAccountFlag: (id, flag, note = '') => patch(`/accounts/${id}/flag`, { flag, flag_note: note }),
  diagnose: (id) => post(`/accounts/${id}/diagnose`),
  diagItemToTopic: (itemId) => post(`/accounts/diagnosis-items/${itemId}/to-topic`),
  toggleDiagAdopt: (itemId, adopted) => patch(`/accounts/diagnosis-items/${itemId}/adopt`, { adopted })
}
