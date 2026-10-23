import express from 'express'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import db from './db.js'
import { parseSqlTime } from './time.js'
import settingsRoutes from './routes/settings.js'
import hotspotsRoutes from './routes/hotspots.js'
import topicsRoutes from './routes/topics.js'
import draftsRoutes from './routes/drafts.js'
import publishesRoutes from './routes/publishes.js'
import trashRoutes from './routes/trash.js'
import larkRoutes from './routes/lark.js'
import accountsRoutes from './routes/accounts.js'
import materialsRoutes from './routes/materials.js'
import schedulesRoutes, { notifies } from './routes/schedules.js'
import systemRoutes from './routes/system.js'
import { runAll } from './collector.js'
import { startScheduler, hasManagedType } from './scheduler.js'
import { ensureDailyBackup } from './backup.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT || 8787)
// 只听回环。README 承诺「不联网部署、不跨设备」，而 express 默认 listen(port)
// 会绑到 0.0.0.0 —— 同一局域网内任何人都能读写你的全部数据。
// 需要临时放开时用 HOST=0.0.0.0 npm start，用完记得改回来。
const HOST = process.env.HOST || '127.0.0.1'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * 同源写保护。
 *
 * 前端是同源的：生产由本服务托管 web/dist，开发走 vite 的 /api proxy。
 * 也就是说这里根本不需要 CORS —— 原先那句 cors() 全开，
 * 等于允许任意网站跨域读取并操作你的本机服务，白送一个 CSRF 面。
 * 这一层挡的是「正在浏览的某个网页偷偷向 localhost:8787 发写请求」。
 */
function sameSiteGuard(req, res, next) {
  const origin = req.get('origin')
  if (!origin || SAFE_METHODS.has(req.method)) return next()
  const host = req.get('host') || ''
  let same = false
  try {
    same = new URL(origin).host === host
  } catch {
    same = false
  }
  if (!same) {
    return res.status(403).json({ ok: false, error: '已拒绝跨站请求：该服务只接受同源调用' })
  }
  next()
}

/**
 * 可选的访问令牌。默认关闭 —— 绑回环 + 同源对单机自用已经够；
 * 需要额外一层时设 CONTENT_HUB_TOKEN，写操作必须带 x-content-hub-token 头。
 */
const API_TOKEN = process.env.CONTENT_HUB_TOKEN || ''
function tokenGuard(req, res, next) {
  if (!API_TOKEN || SAFE_METHODS.has(req.method)) return next()
  if (req.get('x-content-hub-token') === API_TOKEN) return next()
  return res.status(401).json({ ok: false, error: '缺少或错误的访问令牌' })
}

const app = express()
app.use(express.json({ limit: '2mb' }))
app.use('/api', sameSiteGuard, tokenGuard)

app.get('/api/health', (req, res) => {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((r) => r.name)
  res.json({
    ok: true,
    data: {
      status: 'ok',
      uptime: Number(process.uptime().toFixed(1)),
      dbFile: path.basename(db.name),
      tables
    }
  })
})

app.use('/api/settings', settingsRoutes)
app.use('/api/hotspots', hotspotsRoutes)
app.use('/api/topics', topicsRoutes)
app.use('/api/drafts', draftsRoutes)
app.use('/api/publishes', publishesRoutes)
app.use('/api/trash', trashRoutes)
app.use('/api/lark', larkRoutes)
app.use('/api/accounts', accountsRoutes)
app.use('/api/materials', materialsRoutes)
app.use('/api/schedules', schedulesRoutes)
app.use('/api/notifies', notifies)
app.use('/api/system', systemRoutes)
/**
 * 采集触发走 POST /api/hotspots/collect。
 * 这里原先留了个 GET /api/collect/run，语义上是写操作却允许 GET ——
 * 一个 <img src> 或链接预取就能触发一轮全量采集，属于白送的滥用面，去掉。
 */

const webDist = path.resolve(__dirname, '../../web/dist')
if (fs.existsSync(webDist)) {
  app.use(express.static(webDist))
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next()
    res.sendFile(path.join(webDist, 'index.html'))
  })
}

app.use('/api', (req, res) => {
  res.status(404).json({ ok: false, error: `API not found: ${req.method} ${req.path}` })
})

/**
 * 自动采集：60 分钟/轮，±5 分钟抖动。
 * 抖动不是为了藏，是为了避免每次都在整点整分发出请求，被对方判成机器。
 */
const BASE_INTERVAL = 60 * 60 * 1000
const JITTER = 5 * 60 * 1000

async function needsCollect() {
  const row = db.prepare('SELECT MAX(fetched_at) AS last FROM hotspots').get()
  if (!row?.last) return true
  // 库里存的是本地时间 'YYYY-MM-DD HH:MM:SS'。之前这里写成
  // `new Date(row.last.replace(' ','T'))`，会被当成 ISO 串按本地时区再解析一次，
  // 而当时写库用的是 UTC —— 一进一出偏了 8 小时，服务每次启动都误判数据过期、白白补采一轮
  const last = parseSqlTime(row.last)
  return Number.isNaN(last) || Date.now() - last > BASE_INTERVAL
}

async function scheduleNext() {
  const wait = BASE_INTERVAL - JITTER + Math.random() * JITTER * 2
  setTimeout(async () => {
    // 用户一旦自己建了「采集全部热点」的定时任务，就把内置的 60 分钟循环让出去，
    // 否则同一件事两套节奏在跑 —— 一边按整点抖动、一边按用户设的时间，
    // 表现出来就是热点表莫名其妙多出一轮数据、日报新鲜度判断也跟着乱。
    if (hasManagedType('collect')) {
      console.log('[collect] 已存在自定义的采集定时任务，本轮内置循环跳过')
    } else {
      try {
        const r = await runAll()
        console.log(`[collect] ${r.okCount}/${r.total} 源成功，${r.itemCount} 条，耗时 ${r.costMs}ms`)
      } catch (e) {
        console.error('[collect] 失败：', e.message)
      }
    }
    scheduleNext()
  }, wait)
}

app.listen(PORT, HOST, async () => {
  console.log(`[content-hub] server listening on http://${HOST}:${PORT}`)
  console.log(`[content-hub] sqlite  -> ${db.name}`)
  // 备份放在最前面：后面万一采集或迁移出错，至少已经有一份今天的副本
  ensureDailyBackup()
  if (await needsCollect()) {
    const r = await runAll()
    console.log(`[collect] 启动补采：${r.okCount}/${r.total} 源成功，${r.itemCount} 条，耗时 ${r.costMs}ms`)
  } else {
    console.log('[collect] 数据仍新鲜，跳过启动补采')
  }
  scheduleNext()
  startScheduler()
})
