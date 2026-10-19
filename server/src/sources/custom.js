/**
 * 自定义数据源（FR-07）
 *
 * 内置 7 源是写死在 registry.js 里的。但「想盯某个垂类榜」这种需求改不了代码，
 * 所以给用户一个声明式通道：填 URL + 取数路径 + 字段映射，系统照着抓。
 *
 * 刻意不做成「任意 JS 解析函数」——那等于把本机当沙箱给人跑代码。
 * 只允许点路径取值（如 data.list / data.list[0].items / stat.view），够用且安全。
 */

import db from '../db.js'

/**
 * 点路径取值，支持数组下标：data.list[0].items
 * 取不到一律返回 undefined，不抛错——源结构变了该报「解析 0 条」而不是崩掉
 */
function pick(obj, path) {
  if (!path) return obj
  const segs = String(path).split('.').filter(Boolean)
  let cur = obj
  for (const seg of segs) {
    if (cur == null) return undefined
    const m = seg.match(/^([^[]+)((?:\[\d+\])*)$/)
    if (!m) return undefined
    cur = cur[m[1]]
    const idxs = m[2] ? m[2].match(/\d+/g) : []
    for (const i of idxs || []) {
      if (!Array.isArray(cur)) return undefined
      cur = cur[Number(i)]
    }
  }
  return cur
}

export function normalizeConfig(input = {}) {
  const cfg = {
    items_path: String(input.items_path || '').trim(),
    title_field: String(input.title_field || '').trim(),
    heat_field: String(input.heat_field || '').trim(),
    url_field: String(input.url_field || '').trim(),
    summary_field: String(input.summary_field || '').trim(),
    heat_kind: input.heat_kind === 'rank' ? 'rank' : 'value'
  }
  return cfg
}

export function validateConfig(cfg) {
  const errors = []
  if (!cfg.items_path) errors.push('请填写列表路径（如 data.list）')
  if (!cfg.title_field) errors.push('请填写标题字段')
  if (!cfg.heat_field && cfg.heat_kind !== 'rank') errors.push('请填写热度字段（若该源只有榜位，请把热度口径改为「排名序」）')
  return errors
}

/** 解析一次响应，返回统一结构 [{ title, heat_raw, url, summary, rank }] */
export function parseWith(cfg, text) {
  let json
  try {
    json = JSON.parse(text)
  } catch {
    return { ok: false, error: '响应不是合法 JSON，自定义源目前只支持 JSON 接口' }
  }
  const list = pick(json, cfg.items_path)
  if (!Array.isArray(list)) {
    return { ok: false, error: `列表路径「${cfg.items_path}」没取到数组，检查一下是不是填错了` }
  }

  const items = list
    .map((x, i) => {
      const title = pick(x, cfg.title_field)
      const raw = cfg.heat_kind === 'rank' ? 0 : Number(pick(x, cfg.heat_field))
      return {
        title: title == null ? '' : String(title).trim(),
        heat_raw: Number.isFinite(raw) ? raw : 0,
        url: cfg.url_field ? String(pick(x, cfg.url_field) ?? '') : '',
        summary: cfg.summary_field ? String(pick(x, cfg.summary_field) ?? '').slice(0, 200) : '',
        rank: cfg.heat_kind === 'rank' ? i + 1 : null
      }
    })
    .filter((x) => x.title)

  if (!items.length) return { ok: false, error: '取到 0 条有标题的数据，检查标题字段是否填对' }
  return { ok: true, items }
}

/** 把 DB 里的自定义源行还原成采集器能用的源对象 */
function buildSource(row) {
  let cfg
  try {
    cfg = normalizeConfig(JSON.parse(row.parser_json || '{}'))
  } catch {
    cfg = normalizeConfig({})
  }
  return {
    key: row.key,
    platform: row.platform,
    name: row.name,
    url: row.endpoint,
    note: '自定义源',
    heat_kind: cfg.heat_kind,
    custom: true,
    config: cfg,
    parse(res) {
      const r = parseWith(cfg, res.text)
      if (!r.ok) throw new Error(r.error)
      return r.items
    }
  }
}

export function loadCustomSources() {
  try {
    return db
      .prepare("SELECT * FROM sources WHERE builtin = 0 AND key LIKE 'custom_%'")
      .all()
      .map(buildSource)
  } catch {
    // 迁移还没跑到（builtin 列不存在）时别把整个采集拖垮
    return []
  }
}

export const getCustomSource = (key) => loadCustomSources().find((s) => s.key === key)
