/**
 * 回收站：删除改成「整行搬进 trash 表」，不再物理删掉。
 *
 * 为什么不给原表加 deleted_at 做软删除：
 * topics 上有 UNIQUE(hotspot_id)、materials 上有 UNIQUE(content_hash)。
 * 软删除的行还占着这两个唯一位——删掉一个选题之后，同一个热点就再也
 * 转不进选题池了；删掉一条素材，再采集到同一篇就插不进去。
 * 也就是说软删除会顺手改掉「删除」这个动作原本的语义，这比删了找不回来更隐蔽。
 * 把整行搬走，唯一位照样释放，restore 时再放回去，语义不变。
 *
 * 代价是 restore 可能撞唯一约束（删了之后又采到同一篇素材），
 * 这种情况明确报错交给用户决定，不静默改数据。
 */

import db from './db.js'

export const ENTITIES = {
  draft: {
    label: '成稿',
    table: 'drafts',
    titleCol: 'title',
    // 适配版跟着成稿一起走，否则恢复出来的是一篇没有各平台版本的空壳
    children: [{ table: 'draft_versions', fk: 'draft_id' }]
  },
  topic: {
    label: '选题',
    table: 'topics',
    titleCol: 'title',
    children: []
  },
  material: {
    label: '素材',
    table: 'materials',
    titleCol: 'title',
    children: []
  }
}

export const ENTITY_KEYS = Object.keys(ENTITIES)

function insertRow(table, row) {
  const cols = Object.keys(row)
  const sql = `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
  db.prepare(sql).run(...cols.map((c) => row[c]))
}

/**
 * 把一条记录（及其子表）搬进回收站，然后物理删除。
 * 两步放在一个事务里：搬家成功但删除失败，会留下一行重复数据。
 * @returns {number} trash 记录 id
 */
export function moveToTrash(entity, id) {
  const def = ENTITIES[entity]
  if (!def) throw new Error(`不支持回收的类型：${entity}`)
  const row = db.prepare(`SELECT * FROM ${def.table} WHERE id = ?`).get(id)
  if (!row) return null

  const children = {}
  for (const c of def.children) {
    children[c.table] = db.prepare(`SELECT * FROM ${c.table} WHERE ${c.fk} = ?`).all(id)
  }

  const tx = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO trash (entity, ref_id, title, payload_json, children_json)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(entity, row.id, row[def.titleCol] || '', JSON.stringify(row), JSON.stringify(children))
    db.prepare(`DELETE FROM ${def.table} WHERE id = ?`).run(id)
    for (const c of def.children) {
      db.prepare(`DELETE FROM ${c.table} WHERE ${c.fk} = ?`).run(id)
    }
    return Number(info.lastInsertRowid)
  })

  return tx()
}

/**
 * 还原。
 *
 * 唯一约束冲突按类型分别处理：
 *  - topic：允许丢掉 hotspot_id 再放回去。选题本身是用户自己写的角度，
 *     hotspot 那个外键只是「从哪条热点转来的」，丢了不影响内容；
 *    但整个还原失败等于白删，两害相权取其轻。
 *  - material / draft：不猜，直接报错。素材撞 content_hash 说明后来又采到了
 *    同一篇，让用户自己看是留新的还是留恢复的。
 */
export function restoreFromTrash(trashId) {
  const t = db.prepare('SELECT * FROM trash WHERE id = ?').get(trashId)
  if (!t) return { ok: false, error: '回收站里没有这条记录' }
  const def = ENTITIES[t.entity]
  if (!def) return { ok: false, error: `未知类型：${t.entity}` }

  const row = JSON.parse(t.payload_json)
  const children = JSON.parse(t.children_json || '{}')

  const tx = db.transaction(() => {
    try {
      insertRow(def.table, row)
    } catch (e) {
      if (!String(e.message).includes('UNIQUE')) throw e
      if (t.entity === 'topic' && row.hotspot_id != null) {
        insertRow(def.table, { ...row, hotspot_id: null })
      } else {
        throw e
      }
    }
    for (const c of def.children) {
      for (const child of children[c.table] || []) insertRow(c.table, child)
    }
    db.prepare('DELETE FROM trash WHERE id = ?').run(trashId)
  })

  try {
    tx()
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) {
      return {
        ok: false,
        error:
          t.entity === 'material'
            ? '还原失败：库里已经有一条内容相同的素材（删掉之后又采集到了同一篇）'
            : '还原失败：库里已存在冲突的同 id 记录'
      }
    }
    return { ok: false, error: `还原失败：${e.message}` }
  }

  return { ok: true, entity: t.entity, ref_id: t.ref_id, title: t.title }
}

/** 彻底删除（回收站里的这一条） */
export function purgeTrash(trashId) {
  const info = db.prepare('DELETE FROM trash WHERE id = ?').run(trashId)
  return info.changes > 0
}

/** 清空回收站，返回清掉几条 */
export function emptyTrash() {
  const info = db.prepare('DELETE FROM trash').run()
  return info.changes
}

/** 列表：给前端展示「什么时候删的、删的是什么」 */
export function listTrash({ entity = '', q = '' } = {}) {
  const where = []
  const params = []
  if (entity) {
    if (!ENTITY_KEYS.includes(entity)) return { ok: false, error: `不支持的类型：${entity}` }
    where.push('entity = ?')
    params.push(entity)
  }
  if (q) {
    where.push('title LIKE ?')
    params.push(`%${q}%`)
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const items = db
    .prepare(`SELECT * FROM trash ${whereSql} ORDER BY deleted_at DESC, id DESC`)
    .all(...params)
  return {
    ok: true,
    items: items.map((r) => ({ ...r, entity_label: ENTITIES[r.entity]?.label || r.entity }))
  }
}

/**
 * 过期清理：回收站不是仓库，超过保留期的彻底删掉。
 * 30 天是拍的，够一次「月底发现删错了」的回头周期，再长就变成第二个数据库了。
 */
export function pruneTrash(keepDays = 30) {
  const info = db
    .prepare(`DELETE FROM trash WHERE deleted_at < datetime('now','localtime','-${Number(keepDays)} days')`)
    .run()
  return info.changes
}
