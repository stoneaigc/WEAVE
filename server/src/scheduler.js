/**
 * 调度器 —— 只回答「什么时候跑」，不回答「跑什么」（那是 jobs.js 的事）。
 *
 * 三个刻意的取舍：
 *   1. 不用 node-cron。任务节奏是「每天 9 点」这种粒度，30 秒轮询一次足够，
 *      多一个依赖就要多维护一份语义（cron 的时区、秒位、跨月规则都是坑）。
 *   2. next_run_at 落库。进程里只记一个 busy 标志，重启后按库里的时间接上，
 *      不会一开机把「上次关机期间欠的」全部补跑一遍 —— 补跑日报只会刷屏。
 *   3. 串行执行。任务之间可能同时写 hotspots / accounts，
 *      并发跑要处理一堆锁，而一天就跑几次，串行完全够。
 */

import db from './db.js'
import { runJob } from './jobs.js'
import { sendToChannel } from './notifier.js'
import { nowSql, parseSqlTime } from './time.js'

const TICK_MS = 30 * 1000
/** 欠跑多久以内还算「刚过」：超出就认为这台机器当时没开机，直接顺延到下一次 */
const GRACE_MS = 5 * 60 * 1000

let timer = null
let busy = false

const pad = (n) => String(n).padStart(2, '0')
const sqlOf = (d) => nowSql(d)

/** JS getDay() 周日是 0，界面上按 ISO 习惯用 1–7（周一–周日） */
function isoDay(d) {
  return d.getDay() === 0 ? 7 : d.getDay()
}

function parseTimeOfDay(value) {
  const m = String(value || '').match(/^(\d{1,2}):(\d{2})$/)
  if (!m) return null
  const h = Number(m[1])
  const mi = Number(m[2])
  if (h > 23 || mi > 59) return null
  return [h, mi]
}

function parseWeekdays(value) {
  const list = String(value || '')
    .split(',')
    .map((x) => Number(x.trim()))
    .filter((n) => n >= 1 && n <= 7)
  return [...new Set(list)].sort((a, b) => a - b)
}

/**
 * 计算下一次触发时刻。
 * 传入的 from 是「相对 now 往后找」，调用方负责决定是 now 还是上次运行时间。
 * @returns {string|null} 'YYYY-MM-DD HH:MM:SS'，算不出来返回 null
 */
export function computeNextRun(schedule, from = new Date()) {
  const kind = schedule.kind || 'daily'

  if (kind === 'interval') {
    const mins = Number(schedule.interval_min)
    if (!(mins > 0)) return null
    return sqlOf(new Date(from.getTime() + mins * 60 * 1000))
  }

  const hhmm = parseTimeOfDay(schedule.time_of_day)
  if (!hhmm) return null
  const [h, mi] = hhmm

  if (kind === 'weekly') {
    const days = parseWeekdays(schedule.weekdays)
    if (!days.length) return null
    for (let i = 0; i < 8; i++) {
      const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + i, h, mi, 0, 0)
      if (days.includes(isoDay(d)) && d.getTime() > from.getTime()) return sqlOf(d)
    }
    return null
  }

  // daily
  const today = new Date(from.getFullYear(), from.getMonth(), from.getDate(), h, mi, 0, 0)
  const target = today.getTime() > from.getTime() ? today : new Date(today.getTime() + 86400000)
  return sqlOf(target)
}

function setNext(id, next) {
  db.prepare('UPDATE schedules SET next_run_at = ?, updated_at = ? WHERE id = ?').run(
    next,
    nowSql(),
    id
  )
}

/**
 * 启动时整理一遍时间。
 * 只在「空」或「明显是欠跑」时重写，用户手工设过的值不动。
 */
export function reconcileSchedules() {
  const rows = db.prepare('SELECT * FROM schedules WHERE enabled = 1').all()
  const now = Date.now()
  for (const s of rows) {
    const nextTs = parseSqlTime(s.next_run_at)
    const overdueBy = Number.isFinite(nextTs) ? now - nextTs : Number.POSITIVE_INFINITY
    // 还在未来、或者只是刚过几分钟（服务重启那一下）：保持原样，让它自然触发
    if (overdueBy <= GRACE_MS) continue
    const next = computeNextRun(s, new Date())
    if (next) setNext(s.id, next)
  }
}

/** 是否已经有某个类型的任务交给用户自己管了（用来关掉内置的同款循环，避免双跑） */
export function hasManagedType(type) {
  const row = db
    .prepare('SELECT 1 AS hit FROM schedules WHERE enabled = 1 AND type = ? LIMIT 1')
    .get(type)
  return Boolean(row?.hit)
}

/**
 * 跑一次任务。API 的「立即执行」也走这里，保证手动和自动的行为一致。
 * @returns {Promise<{ok:boolean, message:string, notified?:boolean}>}
 */
export async function runSchedule(schedule) {
  const startedAt = new Date()
  const startedSql = nowSql(startedAt)
  const stmtUpdate = db.prepare(
    `UPDATE schedules
        SET last_run_at = ?, next_run_at = ?, last_status = ?, last_message = ?, updated_at = ?
      WHERE id = ?`
  )

  db.prepare('UPDATE schedules SET last_status = ? WHERE id = ?').run('running', schedule.id)

  let result
  try {
    result = await runJob(schedule.type, schedule.config_json)
  } catch (e) {
    result = { ok: false, title: '任务异常', text: String(e.message || e) }
  }

  const finishedMs = Date.now()
  const status = result.ok ? 'ok' : 'fail'
  const message = [result.title, result.text].filter(Boolean).join(' · ').slice(0, 500)

  // 推送失败不改变任务成败：任务跑成了就是跑成了，消息没送到是另一回事，
  // 但要把原因记进运行历史，不然用户只看到「成功」却什么都没收到。
  let notified = 0
  let notifyError = ''
  const channel = schedule.channel_id
    ? db.prepare('SELECT * FROM notify_channels WHERE id = ?').get(schedule.channel_id)
    : null

  if (channel && channel.enabled && result.ok && !result.data?.skipped) {
    const r = await sendToChannel(channel, { title: result.title, text: result.text })
    notified = r.ok ? 1 : 0
    if (!r.ok) notifyError = r.error || '推送失败'
  } else if (channel && !channel.enabled) {
    notifyError = '通道已停用，未推送'
  }

  db.prepare(
    `INSERT INTO schedule_runs (schedule_id, started_at, finished_at, status, duration_ms, message, notified)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    schedule.id,
    startedSql,
    nowSql(new Date(finishedMs)),
    status,
    finishedMs - startedAt.getTime(),
    notifyError ? `${message}（${notifyError}）` : message,
    notified
  )

  stmtUpdate.run(
    startedSql,
    computeNextRun(schedule, new Date(finishedMs)),
    status,
    notifyError ? `${message}（${notifyError}）` : message,
    nowSql(),
    schedule.id
  )

  return { ok: result.ok, message: notifyError ? `${message}（${notifyError}）` : message, notified: Boolean(notified) }
}

async function tick() {
  if (busy) return
  busy = true
  try {
    const due = db
      .prepare(
        `SELECT * FROM schedules
          WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?
          ORDER BY next_run_at`
      )
      .all(nowSql())
    for (const s of due) {
      try {
        const r = await runSchedule(s)
        console.log(`[schedule] #${s.id} ${s.name} → ${r.ok ? 'ok' : 'fail'}：${r.message}`)
      } catch (e) {
        console.error(`[schedule] #${s.id} ${s.name} 执行失败：`, e.message)
      }
    }
  } finally {
    busy = false
  }
}

export function startScheduler() {
  if (timer) return
  reconcileSchedules()
  timer = setInterval(tick, TICK_MS)
  const count = db.prepare('SELECT COUNT(*) AS n FROM schedules WHERE enabled = 1').get().n
  console.log(`[schedule] 调度器已启动，每 ${TICK_MS / 1000}s 检查一次，当前 ${count} 条启用任务`)
}

export function stopScheduler() {
  if (!timer) return
  clearInterval(timer)
  timer = null
}
