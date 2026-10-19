// 补缺口后的回归：异常预警 + 导出 Markdown + 复制置待发布 + 发布桩提示
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'

const require = createRequire('F:/Program_Files/nodejs/node_global/node_modules/@playwright/cli/')
const { chromium } = require('playwright-core')

const OUT = path.resolve(process.argv[2] || '.')
const BASE = 'http://localhost:8787'
const errors = []
const steps = []

function log(name, data) {
  steps.push({ name, data })
  console.log(`\n===== ${name} =====`)
  console.log(JSON.stringify(data, null, 2).slice(0, 1600))
}
async function step(name, fn) {
  const t0 = Date.now()
  try {
    const r = await fn()
    log(`${name} (${((Date.now() - t0) / 1000).toFixed(1)}s)`, r ?? {})
  } catch (e) {
    const msg = String(e.message).split('\n')[0]
    log(`${name} !!`, { ERROR: msg })
    errors.push(`[${name}] ${msg}`)
  }
}

const browser = await chromium.launch({ channel: 'chrome', headless: false })
const ctx = await browser.newContext({
  viewport: { width: 1600, height: 1100 },
  acceptDownloads: true,
  permissions: ['clipboard-read', 'clipboard-write']
})
const page = await ctx.newPage()
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message.slice(0, 200)}`))
page.on('dialog', (d) => d.accept('走查自测'))
page.on('response', (r) => {
  // 501 是发布通道未开通的预期返回，不算故障
  if (r.url().includes('/api/') && r.status() >= 400 && r.status() !== 501)
    errors.push(`[http${r.status()}] ${r.url().slice(0, 100)}`)
})

async function shot(name) {
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: false })
}

// ---- 1. 总览：预警条与卡片 ----
await step('1 账号总览预警', async () => {
  await page.goto(`${BASE}/accounts`, { waitUntil: 'networkidle' })
  await page.waitForTimeout(1200)
  const txt = await page.evaluate(() => document.body.innerText)
  const banner = txt.match(/巡检发现异常[\s\S]{0,80}/)?.[0] || null
  const cards = await page.$$eval('.grid > div', (els) =>
    els.slice(0, 3).map((e) => e.innerText.replace(/\n+/g, ' | ').slice(0, 160))
  )
  await shot('j01-accounts-alerts')
  return { banner, hasBanner: !!banner, cards }
})

// ---- 2. 详情：预警区 + 标记限流 ----
await step('2 详情页预警与标记', async () => {
  const link = await page.$$('a[href^="/accounts/"]')
  await link[0].click()
  await page.waitForTimeout(1500)
  const before = await page.evaluate(() => document.body.innerText.match(/异常预警[\s\S]{0,300}/)?.[0] || '')

  const btn = await page.$('button:has-text("标记疑似限流")')
  let after = ''
  if (btn) {
    await btn.click()
    await page.waitForTimeout(1500)
    after = await page.evaluate(() => document.body.innerText.match(/异常预警[\s\S]{0,300}/)?.[0] || '')
  }
  await shot('j02-detail-alerts')

  // 取消标记，避免污染数据
  const cancel = await page.$('button:has-text("取消标记")')
  if (cancel) {
    await cancel.click()
    await page.waitForTimeout(1200)
  }
  const restored = await page.evaluate(() => document.body.innerText.match(/异常预警[\s\S]{0,200}/)?.[0] || '')
  return { before: before.slice(0, 300), afterMark: after.slice(0, 300), afterCancel: restored.slice(0, 200) }
})

// ---- 3. 发布页：导出单平台 md ----
await step('3 发布页导出单平台 md', async () => {
  await page.goto(`${BASE}/publish`, { waitUntil: 'networkidle' })
  await page.waitForTimeout(1000)
  const openBtn = await page.$('button:has-text("分发")')
  if (!openBtn) return { skipped: '没有成稿' }
  await openBtn.click()
  await page.waitForTimeout(1200)

  const dlBtn = await page.$('button:has-text("下载 .md")')
  if (!dlBtn) return { error: '未找到下载按钮' }
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), dlBtn.click()])
  const p = path.join(OUT, 'export-sample.md')
  await download.saveAs(p)
  const content = fs.readFileSync(p, 'utf8')
  await shot('j03-publish-export')
  return {
    filename: download.suggestedFilename(),
    size: content.length,
    head: content.slice(0, 160)
  }
})

// ---- 4. 发布页：导出整篇 + 复制置待发布 ----
await step('4 导出整篇与复制置状态', async () => {
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    (await page.$('button:has-text("导出 .md")')).click()
  ])
  const p = path.join(OUT, 'export-bundle.md')
  await download.saveAs(p)
  const content = fs.readFileSync(p, 'utf8')

  // 复制 → 草稿应自动变「待发布」
  const statusBefore = await page.evaluate(() => document.body.innerText.match(/草稿|待发布|已发布/g)?.slice(0, 3))
  const copyBtn = await page.$('button:has-text("复制")')
  if (copyBtn) {
    await copyBtn.click()
    await page.waitForTimeout(1500)
  }
  const statusAfter = await page.evaluate(() => document.body.innerText.match(/草稿|待发布|已发布/g)?.slice(0, 3))
  await shot('j04-publish-copy')
  return {
    bundle: download.suggestedFilename(),
    bundleSize: content.length,
    sections: (content.match(/^## .*$/gm) || []).slice(0, 8),
    statusBefore,
    statusAfter
  }
})

// ---- 5. 工作台导出按钮 ----
await step('5 工作台导出', async () => {
  await page.goto(`${BASE}/workspace`, { waitUntil: 'networkidle' })
  await page.waitForTimeout(1200)
  const btn = await page.$('button:has-text("导出 .md")')
  if (!btn) return { error: '工作台未找到导出按钮' }
  const disabled = await btn.isDisabled()
  let dl = null
  if (!disabled) {
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), btn.click()])
    dl = download.suggestedFilename()
  }
  await shot('j05-workspace-export')
  return { disabled, download: dl }
})

await browser.close()

const report = { at: new Date().toISOString(), steps, errors }
fs.writeFileSync(path.join(OUT, 'flow5-report.json'), JSON.stringify(report, null, 2))
console.log(`\n===== 错误汇总（${errors.length}）=====`)
errors.forEach((e) => console.log(' -', e))
