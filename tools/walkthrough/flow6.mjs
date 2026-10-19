// 补测：复制草稿 → 自动置「待发布」；导出 md 分隔线后应有空行
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'

const require = createRequire('F:/Program_Files/nodejs/node_global/node_modules/@playwright/cli/')
const { chromium } = require('playwright-core')

const OUT = path.resolve(process.argv[2] || '.')
const BASE = 'http://localhost:8787'
const errors = []

const browser = await chromium.launch({ channel: 'chrome', headless: false })
const ctx = await browser.newContext({
  viewport: { width: 1600, height: 1100 },
  acceptDownloads: true,
  permissions: ['clipboard-read', 'clipboard-write']
})
const page = await ctx.newPage()
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message.slice(0, 200)}`))

await page.goto(`${BASE}/publish`, { waitUntil: 'networkidle' })
await page.waitForTimeout(1200)

// 找到状态为「草稿」的那一行，展开后复制
const rows = await page.$$('ul > li')
let target = null
for (const r of rows) {
  const t = await r.innerText()
  if (t.includes('草稿')) {
    target = r
    break
  }
}

let result = { found: false }
if (target) {
  const openBtn = await target.$('button:has-text("分发")')
  await openBtn.click()
  await page.waitForTimeout(1500)

  const copyBtn = await target.$('button:has-text("复制")')
  await copyBtn.click()
  await page.waitForTimeout(1800)
  const after = await target.innerText()
  result = {
    found: true,
    statusAfterCopy: after.match(/草稿|待发布|已发布/)?.[0],
    toast: await page.evaluate(() => document.body.innerText.match(/内容已复制[^\n]*/)?.[0] || '')
  }
}

// 导出一份 md，检查分隔线格式
let md = null
const dlBtn = await page.$('button:has-text("下载 .md")')
if (dlBtn) {
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), dlBtn.click()])
  const p = path.join(OUT, 'export-fmt.md')
  await download.saveAs(p)
  const c = fs.readFileSync(p, 'utf8')
  md = {
    file: download.suggestedFilename(),
    hasBlankAfterRule: /\n---\n\n/.test(c),
    firstLines: c.split('\n').slice(0, 6)
  }
}

await page.screenshot({ path: path.join(OUT, 'k01-copy-ready.png') })
await browser.close()
console.log(JSON.stringify({ result, md, errors }, null, 2))
