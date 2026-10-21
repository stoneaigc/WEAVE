/**
 * 定时任务 + 通知通道的读写接口。
 *
 * 校验原则跟其余路由一致：能当场发现的错误（类型没登记、时间格式不对、
 * 通道不存在）一律 400 挡回去，不要等到调度器真跑起来才在日志里报错 ——
 * 定时任务的问题往往第二天才发现，那时候已经错过一轮了。
 */

import { Router } from 'express'
import db from '../db.js'
import { TASK_TYPES, TASK_TYPE_KEYS } from '../jobs.js'
import { computeNextRun, runSchedule } from '../scheduler.js'
import { CHANNEL_TYPES, CHANNEL_TYPE_KEYS, testChannel } from '../notifier.js'
import { assertPublicUrl, assertHostResolvesPublic } from '../net.js'
import { nowSql } from '../time.js'

const schedules = Router()
const notifies = Router()

const KINDS = ['daily', 'weekly', 'interval']

const badRequest = (res, msg) => res.status(400).json({ ok: false, error: msg })

function parseConfig(raw) {
  if (raw == null) return '{}'
  if (typeof raw === 'string') {
    try {
      return JSON.stringify(JSON.parse(raw))
    } catch {
      return null
    }
  }
  return JSON.stringify(raw)
}

/** 时间/节奏的合法性在这里一次判完，create 与 update 共用 */
function validateSchedule(payload) {
  const name = String(payload.name || '').trim()
  if (!name) return { error: '任务名称不能为空' }
  const type = String(payload.type || '')
  if (!TASK_TYPE_KEYS.includes(type)) return { error: `不支持的任务类型：${type}` }
  const kind = String(payload.kind || 'daily')
  if (!KINDS.includes(kind)) return { error: `不支持的执行频率：${kind}` }

  const timeOfDay = payload.time_of_day ? String(payload.time_of_day) : null
  const intervalMin = payload.interval_min == null ? null : Number(payload.interval_min)
  const weekdays = payload.weekdays ? String(payload.weekdays) : null

  if (kind !== 'interval') {
    if (!/^\d{1,2}:\d{2}$/.test(timeOfDay || '')) return { error: '执行时间需要是 HH:MM 格式' }
    const [h, m] = timeOfDay.split(':').map(Number)
    if (h > 23 || m > 59) return { error: '执行时间超出范围' }
    if (kind === 'weekly') {
      const days = String(weekdays || '')
        .split(',')
        .map((x) => Number(x.trim()))
        .filter((n) => n >= 1 && n <= 7)
      if (!days.length) return { error: '每周任务至少选一天' }
    }
  } else if (!(intervalMin > 0)) {
    return { error: '间隔分钟数需要是正整数' }
  }

  const config = parseConfig(payload.config)
  if (config === null) return { error: '任务配置不是合法 JSON' }

  let channelId = null
  if (payload.channel_id != null && payload.channel_id !== '') {
    channelId = Number(payload.channel_id)
    const ch = db.prepare('SELECT id FROM notify_channels WHERE id = ?').get(channelId)
    if (!ch) return { error: `通知通道不存在：${channelId}` }
  }

  return {
    value: {
      name,
      type,
      kind,
      time_of_day: kind === 'interval' ? null : timeOfDay,
      weekdays: kind === 'weekly' ? weekdays : null,
      interval_min: kind === 'interval' ? intervalMin : null,
      config_json: config,
      channel_id: channelId
    }
  }
}

function shape(row) {
  if (!row) return null
  let config = {}
  try {
    config = JSON.parse(row.config_json || '{}')
  } catch {
    config = {}
  }
  return {
    ...row,
    config,
    config_json: undefined,
    type_label: TASK_TYPES[row.type]?.label || row.type,
    enabled: Boolean(row.enabled)
  }
}

schedules.get('/types', (req, res) => {
  res.json({
    ok: true,
    data: {
      types: TASK_TYPE_KEYS.map((k) => ({ key: k, ...TASK_TYPES[k] })),
      kinds: [
        { key: 'daily', label: '每天' },
        { key: 'weekly', label: '每周（可多选）' },
        { key: 'interval', label: '按小时间隔' }
      ],
      weekdays: [
        { key: 1, label: '一' },
        { key: 2, label: '二' },
        { key: 3, label: '三' },
        { key: 4, label: '四' },
        { key: 5, label: '五' },
        { key: 6, label: '六' },
        { key: 7, label: '日' }
      ]
    }
  })
})

schedules.get('/', (req, res) => {
  const rows = db
    .prepare(
      `SELECT s.*, c.name AS channel_name, c.type AS channel_type
         FROM schedules s
         LEFT JOIN notify_channels c ON c.id = s.channel_id
        ORDER BY s.enabled DESC, s.id`
    )
    .all()
  res.json({ ok: true, data: { items: rows.map(shape) } })
})

schedules.post('/', (req, res) => {
  const v = validateSchedule(req.body || {})
  if (v.error) return badRequest(res, v.error)
  const val = v.value
  const next = computeNextRun(val, new Date())
  if (!next) return badRequest(res, '算不出下次执行时间，请检查频率设置')

  const info = db
    .prepare(
      `INSERT INTO schedules (name, type, config_json, kind, time_of_day, weekdays, interval_min, channel_id, enabled, next_run_at)
       VALUES (@name, @type, @config_json, @kind, @time_of_day, @weekdays, @interval_min, @channel_id, @enabled, @next_run_at)`
    )
    .run({ ...val, enabled: req.body.enabled === false ? 0 : 1, next_run_at: next })

  res.json({ ok: true, data: { id: info.lastInsertRowid, next_run_at: next } })
})

schedules.put('/:id', (req, res) => {
  const id = Number(req.params.id)
  const cur = db.prepare('SELECT * FROM schedules WHERE id = ?').get(id)
  if (!cur) return res.status(404).json({ ok: false, error: '任务不存在' })

  const merged = { ...cur, ...(req.body || {}) }
  const v = validateSchedule(merged)
  if (v.error) return badRequest(res, v.error)
  const val = v.value
  // 改了节奏就重新排下一次；只改名或改配置则保留原计划，避免「改一下标题就把今天这次挤没了」
  const scheduleChanged =
    cur.kind !== val.kind ||
    cur.time_of_day !== val.time_of_day ||
    cur.weekdays !== val.weekdays ||
    cur.interval_min !== val.interval_min
  const next = scheduleChanged ? computeNextRun(val, new Date()) : cur.next_run_at

  db.prepare(
    `UPDATE schedules
        SET name = @name, type = @type, config_json = @config_json, kind = @kind,
            time_of_day = @time_of_day, weekdays = @weekdays, interval_min = @interval_min,
            channel_id = @channel_id, next_run_at = @next_run_at, updated_at = @updated_at
      WHERE id = @id`
  ).run({ ...val, next_run_at: next, updated_at: nowSql(), id })

  res.json({ ok: true, data: { id, next_run_at: next } })
})

schedules.delete('/:id', (req, res) => {
  const info = db.prepare('DELETE FROM schedules WHERE id = ?').run(Number(req.params.id))
  if (!info.changes) return res.status(404).json({ ok: false, error: '任务不存在' })
  res.json({ ok: true, data: { id: Number(req.params.id) } })
})

schedules.post('/:id/toggle', (req, res) => {
  const id = Number(req.params.id)
  const cur = db.prepare('SELECT * FROM schedules WHERE id = ?').get(id)
  if (!cur) return res.status(404).json({ ok: false, error: '任务不存在' })
  const enabled = cur.enabled ? 0 : 1
  const next = enabled ? computeNextRun(cur, new Date()) || cur.next_run_at : cur.next_run_at
  db.prepare('UPDATE schedules SET enabled = ?, next_run_at = ?, updated_at = ? WHERE id = ?').run(
    enabled,
    next,
    nowSql(),
    id
  )
  res.json({ ok: true, data: { id, enabled: Boolean(enabled), next_run_at: next } })
})

/** 立即执行一次。手动触发不改变节奏，只额外跑一遍 */
schedules.post('/:id/run', async (req, res) => {
  const id = Number(req.params.id)
  const cur = db.prepare('SELECT * FROM schedules WHERE id = ?').get(id)
  if (!cur) return res.status(404).json({ ok: false, error: '任务不存在' })
  try {
    const r = await runSchedule(cur)
    res.json({ ok: true, data: { id, ...r } })
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e) })
  }
})

schedules.get('/:id/runs', (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 20, 100)
  const rows = db
    .prepare('SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY id DESC LIMIT ?')
    .all(Number(req.params.id), limit)
  res.json({ ok: true, data: { items: rows } })
})

/* ---------------------------------- 通知通道 ---------------------------------- */

const maskUrl = (u) => {
  const s = String(u || '')
  // 只留域名和最后 4 位，中间整段打码 —— webhook 后面那串 key 等价于群发权限
  try {
    const url = new URL(s)
    const tail = url.pathname.slice(-4)
    return `${url.protocol}//${url.hostname}/…${tail}`
  } catch {
    return s.slice(0, 24) + '…'
  }
}

const shapeChannel = (row) =>
  row && {
    ...row,
    webhook: undefined,
    webhook_mask: maskUrl(row.webhook),
    has_secret: Boolean(row.secret),
    secret: undefined,
    enabled: Boolean(row.enabled),
    type_label: CHANNEL_TYPES[row.type]?.label || row.type
  }

notifies.get('/', (req, res) => {
  const rows = db.prepare('SELECT * FROM notify_channels ORDER BY id').all()
  res.json({
    ok: true,
    data: {
      items: rows.map(shapeChannel),
      types: CHANNEL_TYPE_KEYS.map((k) => ({ key: k, ...CHANNEL_TYPES[k] }))
    }
  })
})

async function validateChannel(payload) {
  const name = String(payload.name || '').trim()
  if (!name) return { error: '通道名称不能为空' }
  const type = String(payload.type || 'wecom')
  if (!CHANNEL_TYPE_KEYS.includes(type)) return { error: `不支持的通道类型：${type}` }
  const webhook = String(payload.webhook || '').trim()
  const staticCheck = assertPublicUrl(webhook)
  if (!staticCheck.ok) return { error: staticCheck.error }
  // 深度校验只在新增/修改时做：要走一次 DNS，不能放进每次推送
  const dns = await assertHostResolvesPublic(staticCheck.hostname)
  if (!dns.ok) return { error: dns.error }
  return { value: { name, type, webhook, secret: String(payload.secret || '').trim() || null } }
}

notifies.post('/', async (req, res) => {
  const v = await validateChannel(req.body || {})
  if (v.error) return badRequest(res, v.error)
  const info = db
    .prepare(
      'INSERT INTO notify_channels (name, type, webhook, secret, enabled) VALUES (@name, @type, @webhook, @secret, @enabled)'
    )
    .run({ ...v.value, enabled: req.body.enabled === false ? 0 : 1 })
  res.json({ ok: true, data: { id: info.lastInsertRowid } })
})

notifies.put('/:id', async (req, res) => {
  const id = Number(req.params.id)
  const cur = db.prepare('SELECT * FROM notify_channels WHERE id = ?').get(id)
  if (!cur) return res.status(404).json({ ok: false, error: '通道不存在' })

  // 前端回显的是掩码，没改地址时会把掩码传回来 —— 这时保留原值，别把掩码写进库
  const incoming = String((req.body || {}).webhook || '').trim()
  const webhook = incoming.includes('…') ? cur.webhook : incoming
  const v = await validateChannel({ ...cur, ...(req.body || {}), webhook })
  if (v.error) return badRequest(res, v.error)

  db.prepare(
    'UPDATE notify_channels SET name = @name, type = @type, webhook = @webhook, secret = @secret WHERE id = @id'
  ).run({ ...v.value, id })
  res.json({ ok: true, data: { id } })
})

notifies.delete('/:id', (req, res) => {
  const id = Number(req.params.id)
  const used = db.prepare('SELECT COUNT(*) AS n FROM schedules WHERE channel_id = ?').get(id).n
  if (used) return badRequest(res, `还有 ${used} 个任务在用这个通道，先改掉再删`)
  const info = db.prepare('DELETE FROM notify_channels WHERE id = ?').run(id)
  if (!info.changes) return res.status(404).json({ ok: false, error: '通道不存在' })
  res.json({ ok: true, data: { id } })
})

notifies.post('/:id/toggle', (req, res) => {
  const id = Number(req.params.id)
  const cur = db.prepare('SELECT * FROM notify_channels WHERE id = ?').get(id)
  if (!cur) return res.status(404).json({ ok: false, error: '通道不存在' })
  db.prepare('UPDATE notify_channels SET enabled = ? WHERE id = ?').run(cur.enabled ? 0 : 1, id)
  res.json({ ok: true, data: { id, enabled: !cur.enabled } })
})

notifies.post('/:id/test', async (req, res) => {
  const id = Number(req.params.id)
  const cur = db.prepare('SELECT * FROM notify_channels WHERE id = ?').get(id)
  if (!cur) return res.status(404).json({ ok: false, error: '通道不存在' })
  const r = await testChannel(cur)
  res.json(r.ok ? { ok: true, data: { sent: true } } : { ok: false, error: r.error })
})

export default schedules
export { notifies }
