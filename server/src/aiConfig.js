import fs from 'node:fs'
import path from 'node:path'
import { DATA_DIR } from './db.js'

const CONFIG_PATH = path.join(DATA_DIR, 'ai-config.json')
const MODELS_CACHE_PATH = path.join(DATA_DIR, 'model-cache.json')

export const PRESETS = [
  {
    label: 'Fit2Cloud 网关',
    base_url: 'https://ai.fit2cloud.cn/gateway/v1',
    model_draft: 'f2c-auto',
    model_diagnose: 'f2c-auto',
    note: '自动路由，实测 9 秒出 1100 字。写「auto」会自动补全为 f2c-auto'
  },
  {
    label: 'OpenCode Zen',
    base_url: 'https://opencode.ai/zen/v1',
    model_draft: 'glm-5.3',
    model_diagnose: 'glm-5.3-flash',
    note: '多协议网关，务必选 OpenAI 兼容家族（GLM / Kimi / Qwen / DeepSeek / Grok）'
  },
  { label: 'DeepSeek', base_url: 'https://api.deepseek.com/v1', model_draft: 'deepseek-chat', model_diagnose: 'deepseek-chat' },
  { label: '通义千问（阿里）', base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model_draft: 'qwen-plus', model_diagnose: 'qwen-plus' },
  { label: '智谱 GLM', base_url: 'https://open.bigmodel.cn/api/paas/v4', model_draft: 'glm-4-flash', model_diagnose: 'glm-4-flash' },
  { label: 'Kimi（月之暗面）', base_url: 'https://api.moonshot.cn/v1', model_draft: 'moonshot-v1-8k', model_diagnose: 'moonshot-v1-8k' },
  { label: 'OpenAI', base_url: 'https://api.openai.com/v1', model_draft: 'gpt-4o-mini', model_diagnose: 'gpt-4o-mini' },
  {
    label: '本地 Ollama（免费）',
    base_url: 'http://localhost:11434/v1',
    model_draft: 'qwen3:14b',
    model_diagnose: 'qwen3:14b',
    note: '完全免费、不联网、不限量。qwen3 / deepseek-r1 等思考型模型会自动关闭思考模式，直出正文'
  }
]

const EMPTY = { base_url: '', api_key: '', model_draft: '', model_diagnose: '' }

/**
 * OpenCode Zen 是「多协议网关」：同一个 base_url 下，不同模型家族走不同协议。
 * GPT → Responses，Claude → Messages，Gemini → Google，其余 → chat/completions。
 * 本项目当前只实现 OpenAI 兼容协议。
 */
const PROTOCOL_FAMILIES = [
  { match: /^gpt-/, protocol: 'openai-responses', path: 'responses', label: 'Responses 协议' },
  { match: /^claude-/, protocol: 'anthropic', path: 'messages', label: 'Anthropic 协议' },
  { match: /^gemini-/, protocol: 'google', path: 'models', label: 'Google 协议' },
  { match: /^jev-/, protocol: 'jev', path: 'systemone', label: 'Jev 决策协议（不生成文本）' },
  { match: /.*/, protocol: 'openai', path: 'chat/completions', label: 'OpenAI 兼容' }
]

export function resolveProtocol(model = '') {
  const m = String(model).trim()
  return PROTOCOL_FAMILIES.find((p) => p.match.test(m)) || PROTOCOL_FAMILIES[PROTOCOL_FAMILIES.length - 1]
}

/**
 * 网关别名：用户常写「auto」这种简写，但服务端只认带前缀的完整 id。
 * 按 host 隔离，避免把某家的别名误用到别家。
 */
const MODEL_ALIASES = {
  'ai.fit2cloud.cn': { auto: 'f2c-auto' }
}

export function normalizeModelId(baseUrl, model) {
  const m = String(model || '').trim()
  if (!m) return m
  let host = ''
  try {
    host = new URL(baseUrl).host
  } catch {
    /* base_url 还没填好就原样返回 */
  }
  const table = MODEL_ALIASES[host]
  return table && table[m] ? table[m] : m
}

/**
 * 已知会把「思考过程」混进正文的模型 —— 写文章时会出事故。
 * 这些模型不区分 reasoning_content，思考链直接占满 content。
 */
const THINKING_LEAK_MODELS = [/^f2c-qwen3\.8-27b$/, /^deepseek-r1/, /^qwen3:/]

export function modelWarning(model) {
  const m = String(model || '').trim()
  if (!m) return ''
  return THINKING_LEAK_MODELS.some((re) => re.test(m))
    ? '该模型会把思考过程写进正文，不适合直接成稿'
    : ''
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

export function getPublic() {
  const c = readRaw()
  const draftId = normalizeModelId(c.base_url, c.model_draft)
  const diagId = normalizeModelId(c.base_url, c.model_diagnose || c.model_draft)
  const draft = resolveProtocol(draftId)
  const diagnose = resolveProtocol(diagId)
  return {
    base_url: c.base_url,
    model_draft: draftId,
    model_diagnose: diagId,
    api_key_masked: maskKey(c.api_key),
    configured: Boolean(c.base_url && draftId && (isOllama(c.base_url) || c.api_key)),
    needs_key: !isOllama(c.base_url),
    protocol: draft.protocol,
    protocol_label: draft.label,
    protocol_supported: draft.protocol === 'openai' && diagnose.protocol === 'openai',
    warning_draft: modelWarning(draftId),
    warning_diagnose: modelWarning(diagId)
  }
}

export function getSecret() {
  return readRaw()
}

export function save(patch) {
  const current = readRaw()
  const next = { ...current }
  for (const k of ['base_url', 'model_draft', 'model_diagnose']) {
    if (typeof patch[k] === 'string') next[k] = patch[k].trim()
  }
  if (patch.clear_key === true) {
    next.api_key = ''
  } else if (typeof patch.api_key === 'string' && patch.api_key.trim() && !patch.api_key.includes('****')) {
    next.api_key = patch.api_key.trim()
  }
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), 'utf8')
  return getPublic()
}

export function normalizeBaseUrl(baseUrl) {
  let u = (baseUrl || '').trim().replace(/\/+$/, '')
  if (!u) return ''
  if (!/^https?:\/\//i.test(u)) u = `https://${u}`
  return u
}

export function resolveModel(cfg, kind) {
  const raw = kind === 'diagnose' ? cfg.model_diagnose || cfg.model_draft : cfg.model_draft
  return normalizeModelId(cfg.base_url, raw)
}

/** 本地 Ollama 不需要 Key，且要用原生接口才能真正关掉思考模式 */
export function isOllama(baseUrl) {
  return /11434/.test(baseUrl || '')
}

async function chatCompleteOllama({ base, model, messages, temperature, maxTokens }) {
  const root = base.replace(/\/v1\/?$/, '')
  const started = Date.now()
  const res = await fetch(`${root}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages,
      think: false, // qwen3 / deepseek-r1 默认会先吐一大段思考，正文反而为空
      stream: false,
      options: { temperature, num_predict: maxTokens }
    })
  })
  const costMs = Date.now() - started
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(
      /not found/i.test(text)
        ? `本地没有模型「${model}」，请先在终端执行：ollama pull ${model}`
        : `HTTP ${res.status} ${text.slice(0, 200)}`
    )
  }
  const json = await res.json()
  return { content: json?.message?.content || '', model: json?.model || model, costMs }
}

/** 拉取服务端可用模型清单，结果缓存 6 小时 */
export async function listModels({ baseUrl, apiKey, force = false } = {}) {
  const cfg = getSecret()
  const base = normalizeBaseUrl(baseUrl || cfg.base_url)
  const key = (apiKey || cfg.api_key || '').trim()
  if (!base) throw new Error('未配置 base_url')
  if (!key) throw new Error('未配置 API Key')

  if (!force) {
    try {
      if (fs.existsSync(MODELS_CACHE_PATH)) {
        const cached = JSON.parse(fs.readFileSync(MODELS_CACHE_PATH, 'utf8'))
        if (cached.base === base && Date.now() - cached.fetchedAt < 6 * 3600 * 1000) {
          return cached.models
        }
      }
    } catch {
      /* 缓存坏了就重新拉 */
    }
  }

  const res = await fetch(`${base}/models`, {
    headers: { Authorization: `Bearer ${key}` }
  })
  if (!res.ok) throw new Error(`拉取模型列表失败：HTTP ${res.status}`)
  const json = await res.json()
  const models = (json?.data || []).map((m) => m.id).filter(Boolean)
  try {
    fs.writeFileSync(
      MODELS_CACHE_PATH,
      JSON.stringify({ base, fetchedAt: Date.now(), models }, null, 2),
      'utf8'
    )
  } catch {
    /* 缓存写不进去不影响主流程 */
  }
  return models
}

export async function chatComplete({
  kind = 'draft',
  messages,
  temperature = 0.7,
  maxTokens = 2048,
  model: modelOverride = ''
}) {
  const cfg = getSecret()
  const base = normalizeBaseUrl(cfg.base_url)
  if (!base) throw new Error('未配置 base_url')
  // 允许「先试再定」：传入 model 时只用它发一次请求，不落盘
  const model = modelOverride ? normalizeModelId(base, modelOverride) : resolveModel(cfg, kind)
  if (!model) throw new Error('未配置模型名')

  // 本地 Ollama 走原生接口：免 Key，且能真正关掉思考模式
  if (isOllama(base)) {
    return chatCompleteOllama({ base, model, messages, temperature, maxTokens })
  }

  if (!cfg.api_key) throw new Error('未配置 API Key')

  const proto = resolveProtocol(model)
  if (proto.protocol !== 'openai') {
    throw new Error(
      `模型「${model}」走的是 ${proto.label}，本项目当前只支持 OpenAI 兼容协议。` +
        `请改用 GLM / Kimi / Qwen / DeepSeek / Grok 系列`
    )
  }

  const started = Date.now()
  const res = await fetch(`${base}/${proto.path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.api_key}`
    },
    body: JSON.stringify({ model, messages, temperature, max_tokens: maxTokens })
  })

  const costMs = Date.now() - started
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    let human = `HTTP ${res.status}`
    try {
      const parsed = JSON.parse(text)
      const inner = parsed?.error || parsed
      const type = String(inner?.type || '')
      const msg = String(inner?.message || text.slice(0, 120))
      if (/FreeTier/i.test(type)) {
        human = '免费档仅限 OpenCode 官方客户端内使用，第三方系统调用被拒绝'
      } else if (/Insufficient account funds/i.test(msg)) {
        human = '账户余额不足，需先到 OpenCode Zen 充值'
      } else if (/model_not_found|model .* not found/i.test(`${type} ${msg}`)) {
        human = `服务端没有模型「${model}」，请点「拉取服务端可用模型」后从下拉列表里选`
      } else if (/Incorrect API key|invalid_api_key|authentication/i.test(`${type} ${msg}`)) {
        human = 'API Key 无效或已失效'
      } else {
        human = `HTTP ${res.status} · ${msg}`
      }
    } catch {
      human = `HTTP ${res.status} ${text.slice(0, 120)}`
    }
    throw new Error(human)
  }
  const json = await res.json()
  const content = json?.choices?.[0]?.message?.content ?? ''
  /**
   * 思考型模型（o 系 / GLM-Z / 部分网关模型）会把过程写进 reasoning_content，
   * 一旦思考把 max_tokens 吃满，content 就是空串 —— 上游其实算出了答案，只是没落到正文。
   * 这里把两者都带回去，让调用方决定要不要退回 reasoning 里找 JSON；
   * 正文类功能（成稿）必须只用 content，绝不能把思考过程当文章发出去。
   */
  const reasoning = json?.choices?.[0]?.message?.reasoning_content ?? ''
  return { content, reasoning, model: json?.model || model, costMs }
}
