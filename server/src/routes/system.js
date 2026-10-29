/**
 * 系统级接口：目前只有备份。
 * 单独成一个路由文件而不是塞进 hotspots / schedules —— 备份跟热点和任务都没关系，
 * 硬塞进去只会让「哪个模块管备份」这件小事变成下次要重新找一遍的事。
 */

import path from 'node:path'
import { Router } from 'express'
import { backupNow, backupStatus, readOffsiteConfig, saveOffsiteConfig } from '../backup.js'
import { DATA_DIR } from '../db.js'

const router = Router()

/** 相对路径为空或一串 .. 说明在里头。跨盘（如 D:\ 与 E:\）relative 会带出绝对路径，判不出包含关系，先比盘符 */
function isSameOrSub(parent, child) {
  const a = path.resolve(parent)
  const b = path.resolve(child)
  if (path.parse(a).root.toLowerCase() !== path.parse(b).root.toLowerCase()) return false
  const rel = path.relative(a, b)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * 异地目录不能指回本机数据目录。
 * 这不是洁癖：把异地填成 `data/` 底下的兄弟目录，页面上照样显示「已配置异地」，
 * 但一块盘没了两边一起丢 —— 假的安全感比没有备份更糟，因为它会让人不再去想这件事。
 */
function offsiteGuard(list) {
  const bad = list.filter((d) => isSameOrSub(DATA_DIR, d))
  if (bad.length) {
    return `异地目录不能落在数据目录 ${DATA_DIR} 里：${bad.join('、')}（跟数据同一块盘，起不到异地的作用）`
  }
  return null
}

router.get('/backup', (req, res) => {
  res.json({ ok: true, data: backupStatus() })
})

/** force=1 覆盖当天已有备份；默认当天只保留一份 */
router.post('/backup', (req, res) => {
  const r = backupNow({ force: req.body?.force === true || req.query?.force === '1' })
  if (!r.ok) return res.status(500).json({ ok: false, error: r.error })
  res.json({
    ok: true,
    data: { ...r, size: r.size || 0, skipped: Boolean(r.skipped), offsite: r.offsite || [] }
  })
})

/** 读取异地目录配置 */
router.get('/backup/offsite', (req, res) => {
  res.json({ ok: true, data: readOffsiteConfig() })
})

/**
 * 保存异地目录配置。
 * ensure=true 时才建目录；否则不存在就报错，让用户确认路径拼对了再保存。
 */
router.put('/backup/offsite', (req, res) => {
  const list = Array.isArray(req.body?.offsite) ? req.body.offsite : []
  const normalized = [...new Set(list.map((d) => String(d || '').trim()).filter(Boolean))]
  const problem = offsiteGuard(normalized)
  if (problem) return res.status(400).json({ ok: false, error: problem })

  const r = saveOffsiteConfig({ offsite: normalized, ensure: req.body?.ensure === true })
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error })

  /**
   * 配完当场同步一次。
   * 不这么做的话，用户保存后会看到「已配置异地」，但目标目录里其实是空的 ——
   * 得等到下一次自动备份才真有副本。而「以为有副本」正是备份最容易出的那种事故。
   * 借 backupNow 的既有行为：今天没备份过就顺带生成一份，备份过则只补异地、不重复跑 VACUUM。
   */
  const sync = backupNow({ force: false })
  const bad = (sync.offsite || []).filter((x) => !x.ok)
  res.json({
    ok: true,
    data: {
      offsite: r.offsite,
      created: r.created,
      synced: sync.ok && !bad.length,
      offsite_result: sync.offsite || [],
      error: sync.ok ? null : sync.error
    }
  })
})

export default router
