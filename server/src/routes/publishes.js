/**
 * 发布台账：记「哪一篇、在哪个平台、什么时候、以什么方式发出去的」。
 *
 * 它要解决的是「发过什么查不出来」——以前只有 drafts.status 一个布尔位，
 * 答不了日期、平台、同一篇发过几次。PRD 的发布转化与看板的「本周已发」
 * 都仰仗这张表，所以它必须有独立的时间字段，不能再用 updated_at 凑。
 *
 * 校验上刻意宽松：平台允许填 unknown（手工补记时可能真没记住发哪儿），
 * 日期允许补过去的时间。台账的价值在于「记下来」，把用户挡在门外
 * 比记错一条更伤。
 */

import { Router } from 'express'
import db from '../db.js'
import { PLATFORMS } from '../adapter.js'
import { parsePaging, paginate } from '../paging.js'
import { recordPublish } from '../publishLog.js'

const router = Router()

const badRequest = (res, msg) => res.status(400).json({ ok: false, error: msg })

/** 平台下拉：内置平台 + unknown（迁移补进来的老数据可能就是它） */
const PLATFORM_KEYS = [...PLATFORMS.map((p) => p.key), 'unknown']
const PLATFORM_LABEL = Object.fromEntries([
  ...PLATFORMS.map((p) => [p.key, p.label]),
  ['unknown', '未记录平台']
])

/** 日期既接受 'YYYY-MM-DD' 也接受 'YYYY-MM-DD HH:MM:SS'，空则记当前时间 */
function normalizeDateTime(raw) {
  const s = String(raw ?? '').trim()
  if (!s) return null
  if (!/^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2})?)?$/.test(s)) return false
  return s.replace('T', ' ').length === 10 ? `${s} 12:00:00` : s.replace('T', ' ')
}

const label = (r) => ({ ...r, platform_label: PLATFORM_LABEL[r.platform] || r.platform })

const SELECT = `id, draft_id, title, platform, way, status, url, remote_id, note,
                published_at, created_at`

/** 列表：支持按平台 / 方式 / 关键词 / 时间区间筛选 */
router.get('/', (req, res) => {
  const { platform, way, q, from, to } = req.query
  const { page, perPage, offset } = parsePaging(req.query, { perPage: 20 })

  const where = []
  const params = []
  if (platform) {
    if (!PLATFORM_KEYS.includes(String(platform))) return badRequest(res, `未登记的平台：${platform}`)
    where.push('platform = ?')
    params.push(String(platform))
  }
  if (way) {
    if (!['auto', 'manual'].includes(String(way))) return badRequest(res, `不支持的发布方式：${way}`)
    where.push('way = ?')
    params.push(String(way))
  }
  if (q) {
    where.push('(title LIKE ? OR note LIKE ? OR url LIKE ?)')
    params.push(`%${q}%`, `%${q}%`, `%${q}%`)
  }
  // 日期是字符串比较，'YYYY-MM-DD HH:MM:SS' 的字典序恰好等于时间序
  if (from) {
    where.push('published_at >= ?')
    params.push(String(from))
  }
  if (to) {
    // 只给日期时补到当天末尾，否则 '2026-10-23' < '2026-10-23 09:00:00'，当天会被漏掉
    where.push('published_at <= ?')
    params.push(String(to).length === 10 ? `${to} 23:59:59` : String(to))
  }

  const { items, pagination } = paginate(db, {
    select: SELECT,
    from: 'publishes',
    where,
    params,
    order: 'published_at DESC, id DESC',
    page,
    perPage,
    offset
  })

  res.json({ ok: true, data: { items: items.map(label), pagination, platforms: PLATFORM_LABEL } })
})

/** 概览：看板「本周已发」与发布页台账头部的几个数 */
router.get('/stats', (req, res) => {
  const weekStart = db
    .prepare("SELECT datetime('now','localtime','weekday 0','-6 days') AS d")
    .get().d
  const monthStart = db
    .prepare("SELECT datetime('now','localtime','start of month') AS d")
    .get().d

  const one = (sql, ...p) => db.prepare(sql).get(...p)

  const week = one(
    "SELECT COUNT(*) AS c FROM publishes WHERE published_at >= substr(?,1,10)",
    weekStart
  ).c
  const month = one(
    "SELECT COUNT(*) AS c FROM publishes WHERE published_at >= substr(?,1,10)",
    monthStart
  ).c
  const total = one('SELECT COUNT(*) AS c FROM publishes').c

  const byPlatform = db
    .prepare('SELECT platform, COUNT(*) AS c FROM publishes GROUP BY platform ORDER BY c DESC')
    .all()
    .map((r) => ({ platform: r.platform, label: PLATFORM_LABEL[r.platform] || r.platform, count: r.c }))

  // 最近 14 天逐日，给发布页画节奏（无依赖的纯 CSS 条，跟项目其余图表一致）
  const daily = db
    .prepare(
      `SELECT substr(published_at,1,10) AS day, COUNT(*) AS c
         FROM publishes
        WHERE published_at >= date('now','localtime','-13 days')
        GROUP BY day`
    )
    .all()

  res.json({ ok: true, data: { week, month, total, byPlatform, daily } })
})

/** 补记一笔：手动分发（复制粘贴）走完之后在这里留痕 */
router.post('/', (req, res) => {
  const b = req.body || {}
  const platform = String(b.platform || '').trim()
  if (!platform) return badRequest(res, '平台不能为空')
  if (!PLATFORM_KEYS.includes(platform)) return badRequest(res, `未登记的平台：${platform}`)

  const publishedAt = normalizeDateTime(b.published_at)
  if (publishedAt === false) return badRequest(res, '发布日期格式不对，用 YYYY-MM-DD 或 YYYY-MM-DD HH:MM:SS')

  const draftId = b.draft_id == null || b.draft_id === '' ? null : Number(b.draft_id)
  if (draftId != null && !Number.isFinite(draftId)) return badRequest(res, 'draft_id 不合法')

  let title = String(b.title || '').trim()
  if (!title && draftId) {
    title = db.prepare('SELECT title FROM drafts WHERE id = ?').get(draftId)?.title || ''
  }
  if (!title) return badRequest(res, '标题不能为空（也没给 draft_id，取不到标题）')

  const way = String(b.way || 'manual')
  if (!['auto', 'manual'].includes(way)) return badRequest(res, `不支持的发布方式：${way}`)

  // 写入走 publishLog 那个唯一入口，跟自动发布共用一套口径
  const newId = recordPublish({
    draftId,
    title,
    platform,
    way,
    status: String(b.status || 'success'),
    url: String(b.url || '').trim() || null,
    remoteId: String(b.remote_id || '').trim() || null,
    note: String(b.note || '').trim() || null,
    publishedAt
  })

  // 补记即视为这篇已经发出去了，成稿状态跟着走，免得用户点两遍
  if (draftId) {
    db.prepare("UPDATE drafts SET status = 'published', updated_at = datetime('now','localtime') WHERE id = ?").run(draftId)
  }

  const row = db.prepare(`SELECT ${SELECT} FROM publishes WHERE id = ?`).get(newId)
  res.json({ ok: true, data: label(row), message: '已记入发布台账' })
})

/**
 * 删除一条台账。
 * 刻意不做软删除：台账是「我发过什么」的记录，删它就是为了抹掉误记，
 * 加回收站只会让"删掉一条记错的数字"变成两步操作。成稿本身的删除
 * 另有回收站兜底，两者不要混为一谈。
 */
router.delete('/:id', (req, res) => {
  const id = Number(req.params.id)
  const info = db.prepare('DELETE FROM publishes WHERE id = ?').run(id)
  if (!info.changes) return res.status(404).json({ ok: false, error: '台账里没有这条记录' })
  res.json({ ok: true, data: { id }, message: '已删除' })
})

export default router
