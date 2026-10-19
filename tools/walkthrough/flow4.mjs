// 最终验证：适配编辑落库 + 发布复制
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
  console.log(JSON.stringify(data, null, 2).slice(0, 1800))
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
  permissions: ['clipboard-read', 'clipboard-write']
})
const page = await ctx.newPage()
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message.slice(0, 200)}`))
page.on('response', (r) => {
  if (r.url().includes('/api/') && r.status() >= 400)
    errors.push(`[http${r.status()}] ${r.url().slice(0, 100)}`)
})

const shot = (n) => page.screenshot({ path: path.join(OUT, `${n}.png`), fullPage: true })
const txt = () => page.evaluate(() => document.body.innerText)
const B = (t) => page.locator('button').filter({ hasText: t }).first()
async function visit(hash, wait = 2200) {
  await page.goto(`${BASE}${hash}`, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(wait)
  return txt()
}

const MARK = '【走查标记】验证编辑落库。'

await step('1 选题回填 + 编辑按钮', async () => {
  await visit('/workspace', 2500)
  const input = page.locator('input[placeholder*="搜索选题"]')
  await input.fill('镇痛药')
  await input.press('Enter')
  await page.waitForTimeout(2000)
  await page.locator('li').filter({ hasText: '镇痛药' }).first().click()
  await page.waitForTimeout(4000)
  const t = await txt()
  await shot('i01-picked')
  return {
    字数: t.match(/(\d+)\s*字/)?.[1],
    编辑按钮数: await page.locator('button').filter({ hasText: '编辑' }).count(),
    重新适配数: await page.locator('button').filter({ hasText: '重新适配' }).count()
  }
})

await step('2 编辑公众号文案并保存', async () => {
  await page.locator('button').filter({ hasText: '编辑' }).first().click()
  await page.waitForTimeout(1500)
  await page.locator('textarea').last().fill(MARK)
  await page.locator('button').filter({ hasText: '保存' }).last().click()
  await page.waitForTimeout(2500)
  const t = await txt()
  await shot('i02-edited')
  return {
    toast: t.split('\n').filter((l) => l.includes('更新') || l.includes('保存')).slice(-1)[0],
    含标记: t.includes('走查标记')
  }
})

await step('3 刷新后确认落库', async () => {
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2500)
  const input = page.locator('input[placeholder*="搜索选题"]')
  await input.fill('镇痛药')
  await input.press('Enter')
  await page.waitForTimeout(1800)
  await page.locator('li').filter({ hasText: '镇痛药' }).first().click()
  await page.waitForTimeout(4000)
  const t = await txt()
  await shot('i03-reload')
  return { 刷新后含标记: t.includes('走查标记') }
})

await step('4 重新适配还原', async () => {
  const b = page.locator('button').filter({ hasText: '重新适配' }).first()
  await b.click()
  await page.waitForTimeout(3500)
  const t = await txt()
  await shot('i04-restored')
  return { 仍含标记: t.includes('走查标记') }
})

await step('5 发布页复制', async () => {
  await visit('/publish', 2500)
  await B('分发').click()
  await page.waitForTimeout(2500)
  await B('复制').click()
  await page.waitForTimeout(1800)
  const t = await txt()
  const clip = await page.evaluate(() => navigator.clipboard.readText().catch(() => ''))
  await shot('i05-copy')
  return {
    toast: t.split('\n').filter((l) => l.includes('复制')).slice(-1)[0],
    剪贴板长度: clip.length,
    前40字: clip.slice(0, 40)
  }
})

console.log('\n===== 错误 / 异常汇总 =====')
console.log(errors.length ? [...new Set(errors)].join('\n') : '(无)')
fs.writeFileSync(
  path.join(OUT, 'flow4-report.json'),
  JSON.stringify({ steps, errors: [...new Set(errors)] }, null, 2),
  'utf8'
)
await browser.close()
