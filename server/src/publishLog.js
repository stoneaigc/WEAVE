/**
 * 发布台账的唯一写入口。
 *
 * 单独成文件而不是塞进路由：自动发布（drafts 路由）、手动补记（publishes 路由）、
 * 以后的定时任务补记都要写这张表，三处各自拼 SQL 迟早会写出三种口径
 * （比如一处记本地时间一处记 UTC）。这里只留一个函数，口径只可能有一个。
 */

import db from './db.js'

/**
 * @param {object} o
 * @param {number|null} o.draftId   关联成稿，手动补记可以没有
 * @param {string}      o.title     标题（冗余存一份：成稿删了台账还得能看懂）
 * @param {string}      o.platform  平台 key，未知填 'unknown'
 * @param {'auto'|'manual'} [o.way]
 * @param {'success'|'submitted'|'failed'} [o.status]
 * @param {string} [o.url]       发布后的链接
 * @param {string} [o.remoteId]  平台返回的发布号
 * @param {string} [o.note]
 * @param {string} [o.publishedAt] 'YYYY-MM-DD[ HH:MM:SS]'，缺省记当前时间
 * @returns {number} 新记录 id
 */
export function recordPublish({
  draftId = null,
  title = '',
  platform,
  way = 'auto',
  status = 'success',
  url = null,
  remoteId = null,
  note = null,
  publishedAt = null
}) {
  const info = db
    .prepare(
      `INSERT INTO publishes (draft_id, title, platform, way, status, url, remote_id, note, published_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now','localtime')))`
    )
    .run(draftId, title, platform, way, status, url, remoteId, note, publishedAt)
  return Number(info.lastInsertRowid)
}

/**
 * 自动发布成功后调用：写台账 + 把成稿置为已发布。
 * 两件事必须一起成，否则会出现「台账里有但成稿还显示待发布」。
 */
export function recordAutoPublish({ draft, platform, result, images = [] }) {
  const title = draft?.title || ''
  const id = recordPublish({
    draftId: draft?.id ?? null,
    title,
    platform,
    way: 'auto',
    // 公众号这类"提交成功但还要过审核"的，落到 submitted 更诚实；
    // publishers 那边在 note 里已经写明了这一点，这里保持一致
    status: result?.note ? 'submitted' : 'success',
    url: result?.url || null,
    remoteId: result?.remoteId ? String(result.remoteId) : null,
    note: result?.note || (images.length ? `附图 ${images.length} 张` : null)
  })
  if (draft?.id) {
    db.prepare(
      "UPDATE drafts SET status = 'published', updated_at = datetime('now','localtime') WHERE id = ?"
    ).run(draft.id)
  }
  return id
}
