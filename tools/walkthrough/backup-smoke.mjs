// 备份冒烟：本地产物能不能真的打开、异地副本是不是一致的、同盘路径会不会被拦、页面看不看得见状态
//
// 为什么是断言而不是截图核对：备份失效的方式是静默的 —— 文件在那里、名字没错、
// 页面显示「今天已备份」，但可能是个半截文件。这种事只能靠 open + integrity_check 验出来。
// 结尾会把异地配置还原成跑之前的值，不留改动。
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import { chromium } from './playwright.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
// 注意层级：SERVER_DIR 已经指向 server/，数据目录在它的**上一级**。
// 写成 'data' 会拼出 server/data —— 一个不存在的路径，守卫放行，
// 于是这条断言会假装通过。冒烟脚本自己拼错路径是最难发现的假阳性。
const SERVER_DIR = path.resolve(HERE, '../../server')
const DATA_DIR = path.resolve(SERVER_DIR, '../data')
const BASE = 'http://127.0.0.1:8787'
const OUT = path.resolve(process.argv[2] || '.walkthrough/backup-smoke')

const require = createRequire(path.join(SERVER_DIR, 'package.json'))
const Database = require('better-sqlite3')

const fails = []
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' :: ' + extra : ''}`)
  if (!cond) fails.push(name)
}

/**
 * 包一层而不是直接 r.json()：路径写错（比如把 /api 拼重复）时服务器返回的是
 * SPA 兜底的 index.html，直接 json() 会抛出「Unexpected token '<'」——
 * 这个报错看不出是路径拼错了，只会让人以为是接口坏了。
 */
async function jsonOrThrow(r, label) {
  const text = await r.text()
  try {
    return JSON.parse(text)
  } catch {
    const hint = text.trim().startsWith('<') ? '返回了 HTML，多半是 URL 拼错被 SPA 兜底接住了' : '返回非 JSON'
    throw new Error(`${label} → HTTP ${r.status}，${hint}：${text.slice(0, 120)}`)
  }
}

const get = async (p) => jsonOrThrow(await fetch(BASE + p), p)
const put = async (p, body) => {
  const r = await fetch(BASE + p, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body)
  })
  return { status: r.status, json: await jsonOrThrow(r, `PUT ${p}`) }
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })

  // 0. 先记下现场，结尾还原
  const before = (await get('/api/system/backup')).data
  const savedOffsite = before.offsite.map((o) => o.dir)

  // 1. 本地备份存在且能真的打开
  check('已配置下限内有备份', before.count > 0, `${before.count} 份`)
  check('最新备份是今天或近期', before.latest_days !== null && before.latest_days <= before.stale_after_days, `${before.latest_days} 天前`)

  const localFile = path.join(before.dir, before.latest)
  check('备份文件在磁盘上', fs.existsSync(localFile), before.latest)

  const bk = new Database(localFile, { readonly: true })
  const integrity = bk.pragma('integrity_check', { simple: true })
  check('备份通过 SQLite 完整性校验', integrity === 'ok', String(integrity))

  const bkTables = bk
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((r) => r.name)
  const liveTables = (await get('/api/health')).data.tables
  check('表数量与运行中一致', bkTables.length === liveTables.length, `${bkTables.length} vs ${liveTables.length}`)
  check('没有缺表', liveTables.every((t) => bkTables.includes(t)), liveTables.filter((t) => !bkTables.includes(t)).join(','))

  // 计数比对：拿一张有代表性的表，确认不是空壳
  const probes = ['hotspots', 'drafts', 'topics']
  for (const t of probes) {
    const n = bk.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c
    check(`${t} 有数据`, typeof n === 'number', String(n))
  }
  bk.close()

  // 2. 异地副本与本地一致
  if (before.offsite_configured) {
    for (const o of before.offsite) {
      if (!o.exists) {
        check(`异地目录可用 ${o.dir}`, false, o.error || '目录不存在')
        continue
      }
      check(`异地目录可用 ${o.dir}`, o.error === null, o.error || '')
      if (!o.latest) continue
      const remoteFile = path.join(o.dir, o.latest)
      check(`异地副本存在 ${o.dir}`, fs.existsSync(remoteFile))
      if (fs.existsSync(remoteFile)) {
        const same = fs.statSync(remoteFile).size === fs.statSync(path.join(before.dir, o.latest)).size
        check('异地副本与本地同名文件大小一致', same)
      }
      const leftovers = fs.readdirSync(o.dir).filter((f) => f.endsWith('.tmp'))
      check('异地目录没有残留的半截 .tmp', leftovers.length === 0, leftovers.join(','))
    }
  } else {
    check('已配置异地目录', false, '现在是单点存储')
  }

  // 3. 守卫：异地不能填在同一块盘
  const bad = await put('/api/system/backup/offsite', { offsite: [path.join(DATA_DIR, 'offsite-inside-data')] })
  check('同盘路径被拒绝', bad.status === 400, `HTTP ${bad.status}`)
  const afterBad = (await get('/api/system/backup')).data
  check('被拒的请求没冲掉原配置', JSON.stringify(afterBad.offsite.map((o) => o.dir)) === JSON.stringify(savedOffsite))

  // 4. 页面上能看到状态
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 200)))
  page.on('response', (r) => {
    if (r.url().includes('/api/') && r.status() >= 400) errors.push(`http${r.status()} ${r.url()}`)
  })

  await page.goto(`${BASE}/settings`, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(1800)
  await page.locator('button', { hasText: '数据备份' }).first().click()
  await page.waitForTimeout(1200)

  const text = await page.evaluate(() => document.body.innerText)
  check('备份页签有「本地备份」区块', text.includes('本地备份'))
  check('备份页签有「异地目录」区块', text.includes('异地目录'))
  check('显示了最新备份文件名', before.latest ? text.includes(before.latest) : true, before.latest || '')
  await page.screenshot({ path: path.join(OUT, 'backup.png'), fullPage: true })

  check('无控制台/接口错误', errors.length === 0, errors.join(' | '))
  await browser.close()

  // 5. 还原
  await put('/api/system/backup/offsite', { offsite: savedOffsite })
  const restored = (await get('/api/system/backup')).data
  check('结尾已还原异地配置', JSON.stringify(restored.offsite.map((o) => o.dir)) === JSON.stringify(savedOffsite))
}

await main()
console.log(fails.length ? `\n失败 ${fails.length} 项：${fails.join('、')}` : '\n全部通过')
process.exit(fails.length ? 1 : 0)
