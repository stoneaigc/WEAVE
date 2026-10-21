/**
 * 系统级接口：目前只有备份。
 * 单独成一个路由文件而不是塞进 hotspots / schedules —— 备份跟热点和任务都没关系，
 * 硬塞进去只会让「哪个模块管备份」这件小事变成下次要重新找一遍的事。
 */

import { Router } from 'express'
import { backupNow, backupStatus } from '../backup.js'

const router = Router()

router.get('/backup', (req, res) => {
  res.json({ ok: true, data: backupStatus() })
})

/** force=1 覆盖当天已有备份；默认当天只保留一份 */
router.post('/backup', (req, res) => {
  const r = backupNow({ force: req.body?.force === true || req.query?.force === '1' })
  if (!r.ok) return res.status(500).json({ ok: false, error: r.error })
  res.json({ ok: true, data: { ...r, size: r.size || 0, skipped: Boolean(r.skipped) } })
})

export default router
