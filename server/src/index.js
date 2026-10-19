import express from 'express'
import cors from 'cors'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import db from './db.js'
import settingsRoutes from './routes/settings.js'
import hotspotsRoutes from './routes/hotspots.js'
import topicsRoutes from './routes/topics.js'
import draftsRoutes from './routes/drafts.js'
import accountsRoutes from './routes/accounts.js'
import materialsRoutes from './routes/materials.js'
import { runAll } from './collector.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT || 8787)

const app = express()
app.use(cors())
app.use(express.json({ limit: '2mb' }))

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
app.use('/api/accounts', accountsRoutes)
app.use('/api/materials', materialsRoutes)
app.get('/api/collect/run', async (req, res) => {
  res.json({ ok: true, data: await runAll() })
})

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
  const last = new Date(String(row.last).replace(' ', 'T')).getTime()
  return Number.isNaN(last) || Date.now() - last > BASE_INTERVAL
}

async function scheduleNext() {
  const wait = BASE_INTERVAL - JITTER + Math.random() * JITTER * 2
  setTimeout(async () => {
    try {
      const r = await runAll()
      console.log(`[collect] ${r.okCount}/${r.total} 源成功，${r.itemCount} 条，耗时 ${r.costMs}ms`)
    } catch (e) {
      console.error('[collect] 失败：', e.message)
    }
    scheduleNext()
  }, wait)
}

app.listen(PORT, async () => {
  console.log(`[content-hub] server listening on http://localhost:${PORT}`)
  console.log(`[content-hub] sqlite  -> ${db.name}`)
  if (await needsCollect()) {
    const r = await runAll()
    console.log(`[collect] 启动补采：${r.okCount}/${r.total} 源成功，${r.itemCount} 条，耗时 ${r.costMs}ms`)
  } else {
    console.log('[collect] 数据仍新鲜，跳过启动补采')
  }
  scheduleNext()
})
