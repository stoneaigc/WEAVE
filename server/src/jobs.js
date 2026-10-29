/**
 * 定时任务的执行体 —— 「到点了到底干什么」都在这里。
 *
 * 每个任务类型的形状固定：
 *   run(config) => Promise<{ ok, title, text, data? }>
 *     ok    ：任务本身有没有跑成功（推送失败不算任务失败，那是另一回事）
 *     title ：推送消息的标题行
 *     text  ：推送正文，纯文本 + 简单 markdown，长度控制在企业微信 4000 字节内
 *
 * 为什么要跟调度器（scheduler.js）分开：调度只回答「什么时候跑」，
 * 执行体回答「跑什么」。以后加新类型（比如「每日配图」）只动这个文件。
 */

import db from './db.js'
import path from 'node:path'
import { runAll, pruneHotspots } from './collector.js'
import { detectAlerts } from './alerts.js'
import { nowSql, hoursAgoSql } from './time.js'
import { backupNow, KEEP } from './backup.js'
import { fetchWechatMetrics } from './wechatMetrics.js'
import { pruneTrash } from './trash.js'

/** 供前端渲染表单用：类型标识 → 中文名 / 说明 / 默认配置 */
export const TASK_TYPES = {
  collect: {
    label: '采集全部热点',
    desc: '按数据源列表跑一轮全量采集，顺带清过期数据、拉当日 AI 日报',
    config: {}
  },
  daily_digest: {
    label: '每日热点日报',
    desc: '汇总当日热点 TOP N + AI 日报头条，生成一段可直接发群的摘要。默认只取 AIHOT 两个源，勾掉可看全平台',
    config: { topN: 10, windowHours: 24, onlyAi: true }
  },
  account_alert: {
    label: '账号巡检告警',
    desc: '对所有在运营账号跑一遍预警规则，有异常才推，正常不打扰',
    config: { skipIfEmpty: true }
  },
  prune: {
    label: '清理过期热点',
    desc: '删除超过保留天数的热点与热度日志，控制数据库体积',
    config: { days: 30 }
  },
  backup: {
    label: '备份数据库',
    desc: '用 VACUUM INTO 产一份独立副本到 data/backups/，保留最近 7 份',
    config: { force: false }
  },
  sync_metrics: {
    label: '自动录入公众号指标',
    desc: '对所有公众号账号拉上一周数据。默认只推送预览不写库，确认口径无误后可关掉「仅预览」',
    config: { dry_run: true }
  },
  remind: {
    label: '发布提醒',
    desc: '到点推一条提醒，顺带列出待发的成稿与在做选题，不用翻后台',
    config: { text: '' }
  }
}

export const TASK_TYPE_KEYS = Object.keys(TASK_TYPES)

const num = (v, def) => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : def
}

function readConfig(raw) {
  if (!raw) return {}
  if (typeof raw === 'object') return raw
  try {
    return JSON.parse(raw) || {}
  } catch {
    return {}
  }
}

/** 采集：直接复用 60 分钟循环里那一套，不另起炉灶 */
async function jobCollect() {
  const r = await runAll()
  const ok = r.okCount > 0 || r.total === 0
  const failed = (r.results || []).filter((x) => !x.ok).map((x) => x.key)
  return {
    ok,
    title: `采集完成 · ${r.okCount}/${r.total} 源成功`,
    text: [
      `本轮新增/更新 ${r.itemCount} 条，耗时 ${(r.costMs / 1000).toFixed(1)}s`,
      r.pruned?.hotspots ? `清理过期热点 ${r.pruned.hotspots} 条` : '',
      r.daily?.ok && !r.daily?.skipped ? `已更新当日 AI 日报：${r.daily.lead || r.daily.date}` : '',
      failed.length ? `失败源：${failed.join('、')}（连续失败会熔断，30 分钟后自动恢复）` : ''
    ]
      .filter(Boolean)
      .join('\n'),
    data: r
  }
}

/** 日报：热点榜 TOP N + AI 日报头条。没有日报数据也不算失败，只少一段 */
/** AI 专属源。中台里 AIHOT 的两路（榜单 / 条目）才是「AI 圈」的口径 */
const AI_SOURCE_KEYS = ['aihot_hot', 'aihot_items']

function jobDailyDigest(config) {
  const topN = num(config.topN, 10)
  const windowHours = num(config.windowHours, 24)
  // 默认只取 AI 源：混进百度/抖音热搜的话，「AI 日报」里会冒出婚礼、智驾这类无关条目
  const onlyAi = config.onlyAi !== false
  const since = hoursAgoSql(windowHours)
  const scope = onlyAi
    ? `AND source_key IN (${AI_SOURCE_KEYS.map(() => '?').join(',')})`
    : ''
  const scopeArgs = onlyAi ? AI_SOURCE_KEYS : []

  const rows = db
    .prepare(
      `SELECT title, platform, heat_norm, heat_raw, rank_no, url
       FROM hotspots
       WHERE fetched_at IS NOT NULL AND fetched_at >= ? ${scope}
       ORDER BY heat_norm DESC
       LIMIT ?`
    )
    .all(since, ...scopeArgs, topN)

  const daily = db
    .prepare('SELECT date, lead_title, lead_paragraph, url FROM ai_daily ORDER BY date DESC LIMIT 1')
    .get()

  if (!rows.length && !daily) {
    return { ok: false, title: '日报生成失败', text: `最近 ${windowHours} 小时内没有热点数据，先跑一轮采集再加这个任务。` }
  }

  const lines = rows.map((r, i) => {
    const heat = r.rank_no ? `#${r.rank_no}` : (r.heat_norm || 0).toFixed(0)
    return `${i + 1}. ${r.title}（${r.platform} · ${heat}）`
  })

  const text = [
    `数据窗口：最近 ${windowHours} 小时 · 共 ${rows.length} 条`,
    '',
    ...lines,
    daily?.lead_title ? `\n日报头条：${daily.lead_title}` : '',
    daily?.lead_paragraph ? daily.lead_paragraph.slice(0, 160) : ''
  ]
    .filter((x) => x !== '')
    .join('\n')

  return {
    ok: true,
    title: `今日${onlyAi ? ' AI ' : ' '}热点 TOP${rows.length}${daily?.date ? ` · ${daily.date}` : ''}`,
    text,
    data: { count: rows.length, date: daily?.date || null }
  }
}

/** 巡检：复用账号页那条实时预警规则，只是改成定时跑一遍并汇总 */
function jobAccountAlert(config) {
  const skipIfEmpty = config.skipIfEmpty !== false
  const accounts = db.prepare("SELECT * FROM accounts WHERE status = 'active'").all()
  if (!accounts.length) {
    return { ok: true, title: '账号巡检', text: '还没有在运营的账号，跳过。', data: { skipped: true } }
  }

  const stmt = db
    .prepare('SELECT * FROM metrics WHERE account_id = ? ORDER BY period_start ASC, id ASC')
  const rows = []
  for (const a of accounts) {
    const metrics = stmt.all(a.id)
    const alerts = detectAlerts(metrics, a)
    if (!alerts.length) continue
    rows.push({ account: a, alerts })
  }

  const total = rows.reduce((n, r) => n + r.alerts.length, 0)
  if (!total) {
    return {
      ok: true,
      title: '账号巡检 · 无异常',
      text: `${accounts.length} 个账号全部正常，本次不推送明细。`,
      data: { skipped: skipIfEmpty, total: 0 }
    }
  }

  const levelText = { danger: '严重', warn: '提醒' }
  const text = rows
    .map((r) => {
      const head = `【${r.account.platform} / ${r.account.name}】`
      const body = r.alerts.map((al) => `· [${levelText[al.level] || al.level}] ${al.title}：${al.reason}`)
      return [head, ...body].join('\n')
    })
    .join('\n\n')

  return {
    ok: true,
    title: `账号巡检 · ${total} 条异常`,
    text: `巡检 ${accounts.length} 个账号，发现 ${total} 条：\n\n${text}`,
    data: { total, accounts: rows.length }
  }
}

function jobPrune(config) {
  const days = num(config.days, 30)
  const r = pruneHotspots(days)
  // 回收站一起收：它是后悔药不是仓库，留太久就成了第二个数据库
  const trashed = pruneTrash(days)
  return {
    ok: true,
    title: '清理完成',
    text:
      `删除 ${r.hotspots} 条过期热点、${r.logs} 条热度日志（保留 ${days} 天）` +
      (trashed ? `，回收站彻底清除 ${trashed} 条超期记录` : ''),
    data: { ...r, trashed }
  }
}

function jobBackup(config) {
  const r = backupNow({ force: config.force === true })
  if (!r.ok) return { ok: false, title: '备份失败', text: r.error }
  return {
    ok: true,
    title: '数据库已备份',
    text: `${path.basename(r.file)}${r.skipped ? '（今日已有，跳过）' : ` · ${(r.size / 1024).toFixed(0)}KB`} · 共保留 ${Math.min(7, KEEP)} 份以内`,
    data: r
  }
}

/**
 * 指标同步（目前只有公众号有官方取数接口）。
 *
 * 两个刻意的安全设计：
 *   1. **默认 dry_run**：新增的自动化先当观察试用期。跑两周，确认口径对得上、
 *      数值没问题，再由用户在任务里勾掉「仅预览」。默认直接写库，等于让人在没核过
 *      这套口径之前就接受它的数据。
 *   2. **沿用 FR-10 的「差 5 倍就刹车」**：无人值守时没法弹窗让人确认，
 *      那就把「这一期数字怪」变成「不写，告诉你会儿」 —— 宁可少一期，
 *      也不让一期错值把后面所有健康分基线带歪。
 */
function lastWeekRange() {
  const pad = (n) => String(n).padStart(2, '0')
  const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  const now = new Date()
  const dow = (now.getDay() + 6) % 7 // 周一 = 0
  const thisMonday = new Date(now)
  thisMonday.setDate(now.getDate() - dow)
  const lastSunday = new Date(thisMonday)
  lastSunday.setDate(thisMonday.getDate() - 1)
  const lastMonday = new Date(lastSunday)
  lastMonday.setDate(lastSunday.getDate() - 6)
  return { start: fmt(lastMonday), end: fmt(lastSunday) }
}

function wildDiff(last, fields) {
  if (!last) return []
  const pairs = [
    ['主指标', fields.value, last.value],
    ['互动', fields.interactions, last.interactions],
    ['粉丝', fields.fans_total, last.fans_total]
  ]
  const out = []
  for (const [label, cur, prev] of pairs) {
    if (!cur || !prev) continue
    const r = cur / prev
    if (r > 5 || r < 0.2) out.push(`${label} ${prev} → ${cur}`)
  }
  return out
}

async function jobSyncMetrics(config) {
  const dry = config.dry_run !== false
  const { start, end } = lastWeekRange()
  const list = db.prepare("SELECT id, name FROM accounts WHERE platform = '公众号'").all()

  if (!list.length) {
    return {
      ok: true,
      title: '没有可取数的账号',
      text: '只有公众号有官方取数接口，且必须是已认证号。其他平台用录入页的「自动识别」粘贴即可。',
      data: { skipped_no_account: true }
    }
  }

  const done = []
  const failed = []
  const braked = []
  const preview = []

  for (const acc of list) {
    try {
      const r = await fetchWechatMetrics({ start, end })
      const f = r.fields
      const last = db
        .prepare('SELECT value, interactions, fans_total FROM metrics WHERE account_id = ? ORDER BY period_start DESC, id DESC LIMIT 1')
        .get(acc.id)

      const wild = wildDiff(last, f)
      if (wild.length) {
        braked.push(`${acc.name}：${wild.join('；')}`)
        continue
      }

      if (dry) {
        preview.push(`${acc.name}　阅读 ${f.value} · 互动 ${f.interactions} · 粉丝 ${f.fans_total ?? '—'} · 发文 ${f.posts ?? '—'}`)
        continue
      }

      db.prepare(
        `INSERT INTO metrics (account_id, period, period_start, period_end, primary_metric, value, interactions, fans_total, posts, source)
         VALUES (?, 'week', ?, ?, ?, ?, ?, ?, ?, 'auto')
         ON CONFLICT(account_id, period, period_start) DO UPDATE SET
           primary_metric = excluded.primary_metric,
           value = excluded.value,
           interactions = excluded.interactions,
           fans_total = excluded.fans_total,
           posts = excluded.posts`
      ).run(acc.id, start, end, f.primary_metric, f.value, f.interactions, f.fans_total, f.posts)
      done.push(acc.name)
    } catch (e) {
      failed.push(`${acc.name}：${e.message}`)
    }
  }

  const lines = [`周期 ${start} ~ ${end}`]
  if (done.length) lines.push(`已写入：${done.join('、')}`)
  if (preview.length) lines.push('（仅预览，未写入）', ...preview)
  if (braked.length) lines.push('与上期差 5 倍以上，未写入请人工处理：', ...braked)
  if (failed.length) lines.push('取数失败：', ...failed)
  if (dry && !preview.length && !failed.length && !braked.length) lines.push('没有可预览的内容')

  return {
    ok: failed.length === 0,
    title: dry ? '公众号指标预览' : '公众号指标已同步',
    text: lines.join('\n'),
    data: { dry_run: dry, done: done.length, failed: failed.length, braked: braked.length }
  }
}

/**
 * 发布提醒。
 * 提醒本身没什么信息量，真正有用的是顺带带上的「待发清单」——
 * 否则用户收到消息还得回后台翻一遍，提醒就成了另一种打扰。
 */
function jobRemind(config) {
  const custom = String(config.text || '').trim()
  const ready = db
    .prepare("SELECT id, title FROM drafts WHERE status IN ('draft','ready') ORDER BY updated_at DESC LIMIT 8")
    .all()
  const doing = db
    .prepare("SELECT id, title FROM topics WHERE status IN ('selected','drafting') ORDER BY updated_at DESC LIMIT 8")
    .all()

  const lines = []
  if (custom) lines.push(custom, '')
  lines.push(`待发成稿 ${ready.length} 篇`)
  ready.forEach((d, i) => lines.push(`${i + 1}. ${d.title}`))
  if (doing.length) {
    lines.push('', `在做选题 ${doing.length} 条`)
    doing.forEach((t, i) => lines.push(`${i + 1}. ${t.title}`))
  }
  if (!ready.length && !doing.length) {
    lines.push('暂时没有待发的东西，可以去找选题了。')
  }

  return {
    ok: true,
    title: custom ? '发布提醒' : `发布提醒 · 待发 ${ready.length} 篇`,
    text: lines.join('\n'),
    // 什么都没有的时候也值得推 —— 那就该去找选题了，不算空跑
    data: { ready: ready.length, doing: doing.length }
  }
}

/**
 * 执行入口。
 * @param {string} type 任务类型
 * @param {object|string} rawConfig 配置（DB 里是 JSON 串）
 */
export async function runJob(type, rawConfig) {
  const config = readConfig(rawConfig)
  switch (type) {
    case 'collect':
      return jobCollect()
    case 'daily_digest':
      return jobDailyDigest(config)
    case 'account_alert':
      return jobAccountAlert(config)
    case 'prune':
      return jobPrune(config)
    case 'backup':
      return jobBackup(config)
    case 'sync_metrics':
      return jobSyncMetrics(config)
    case 'remind':
      return jobRemind(config)
    default:
      return { ok: false, title: '未知任务类型', text: `没有登记类型为「${type}」的任务，可能已被移除。` }
  }
}

export { nowSql }
