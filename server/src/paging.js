/**
 * 统一分页：所有列表接口共用一套解析与响应结构。
 *
 * 约定：
 * - 入参 page（从 1 起）、perPage（兼容旧参数 limit）
 * - 出参 固定 { items, pagination: { page, perPage, total, totalPages, from, to, hasPrev, hasNext } }
 * 前端拿到 pagination 直接喂给 <Pagination>，不再各屏各写一套。
 */

const DEFAULT_PER_PAGE = 20
const MAX_PER_PAGE = 200

export function parsePaging(query = {}, { perPage = DEFAULT_PER_PAGE } = {}) {
  let page = Number.parseInt(query.page, 10)
  let size = Number.parseInt(query.perPage ?? query.limit, 10)

  if (!Number.isFinite(page) || page < 1) page = 1
  if (!Number.isFinite(size) || size < 1) size = perPage
  size = Math.min(size, MAX_PER_PAGE)

  return { page, perPage: size, offset: (page - 1) * size }
}

/**
 * 执行分页查询。
 * @param {Database} db better-sqlite3 实例
 * @param {object} opt
 * @param {string} opt.select  SELECT 后面的字段
 * @param {string} opt.from    FROM 后面的表/子查询（支持 JOIN）
 * @param {string[]} opt.where 条件片段，用 AND 连接
 * @param {any[]} opt.params   与 where 一一对应的参数
 * @param {string} opt.order   ORDER BY 片段
 */
export function paginate(db, { select, from, where = [], params = [], order = 'id DESC', page, perPage, offset }) {
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''

  const total = db.prepare(`SELECT COUNT(*) AS c FROM ${from} ${whereSql}`).get(...params).c
  const totalPages = Math.max(1, Math.ceil(total / perPage))

  // 页码越界（比如删到只剩 1 页时还停在第 5 页）自动夹回最后一页，避免用户看到空列表
  const safePage = page > totalPages ? totalPages : page
  const safeOffset = (safePage - 1) * perPage

  const items = db
    .prepare(`SELECT ${select} FROM ${from} ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .all(...params, perPage, safeOffset)

  return {
    items,
    pagination: {
      page: safePage,
      perPage,
      total,
      totalPages,
      from: total === 0 ? 0 : safeOffset + 1,
      to: Math.min(safeOffset + perPage, total),
      hasPrev: safePage > 1,
      hasNext: safePage < totalPages
    }
  }
}

/** 供内存分页用（比如飙升榜要先算增速再排序，没法在 SQL 里直接 LIMIT） */
export function paginateArray(list, { page, perPage }) {
  const total = list.length
  const totalPages = Math.max(1, Math.ceil(total / perPage))
  const safePage = page > totalPages ? totalPages : page
  const offset = (safePage - 1) * perPage
  return {
    items: list.slice(offset, offset + perPage),
    pagination: {
      page: safePage,
      perPage,
      total,
      totalPages,
      from: total === 0 ? 0 : offset + 1,
      to: Math.min(offset + perPage, total),
      hasPrev: safePage > 1,
      hasNext: safePage < totalPages
    }
  }
}
