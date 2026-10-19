// 精确补测：适配文案编辑落库 + 发布页复制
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
  console.log(JSON.stringify(data, null, 2).slice(0, 2000))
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
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`[console] ${m.text().slice(0, 200)}`)
})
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

const MARK = '【走查标记】这段是 UI 走查写入的验证文案，用于确认编辑能真正落库。'

await step('1 选中已有草稿的选题（镇痛药）', async () => {
  await visit('/workspace', 2500)
  const input = page.locator('input[placeholder*="搜索选题"]')
  await input.fill('镇痛药')
  await input.press('Enter')
  await page.waitForTimeout(2000)
  const li = page.locator('li').filter({ hasText: '镇痛药' }).first()
  await li.click()
  await page.waitForTimeout(3000)
  const t = await txt()
  await shot('h01-picked')
  return {
    字数: t.match(/(\d+)\s*字/)?.[1],
    有编辑按钮: await page.locator('button').filter({ hasText: /^编辑$/ }).count()
  }
})

await step('2 编辑公众号文案并保存', async () => {
  const editBtns = page.locator('button').filter({ hasText: /^编辑$/ })
  const n = await editBtns.count()
  if (!n) return { 说明: '无编辑按钮' }
  await editBtns.first().click()
  await page.waitForTimeout(1200)
  const ta = page.locator('textarea').last()
  await ta.fill(MARK)
  // 编辑态的「保存」在 textarea 所在那张平台卡片里
  const saveBtn = page.locator('button').filter({ hasText: /^保存$/ }).last()
  await saveBtn.click()
  await page.waitForTimeout(2500)
  const t = await txt()
  await shot('h02-edited')
  return { 提示: t.split('\n').filter((l) => l.includes('保存') || l.includes('更新')).slice(-1)[0], 页面含标记: t.includes('走查标记') }
})

await step('3 刷新后确认落库', async () => {
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2500)
  const input = page.locator('input[placeholder*="搜索选题"]')
  await input.fill('镇痛药')
  await input.press('Enter')
  await page.waitForTimeout(1800)
  await page.locator('li').filter({ hasText: '镇痛药' }).first().click()
  await page.waitForTimeout(3000)
  const t = await txt()
  await shot('h03-after-reload')
  return { 刷新后含标记: t.includes('走查标记') }
})

await step('4 重新适配还原', async () => {
  const b = page.locator('button').filter({ hasText: '重新适配' }).first()
  if (!(await b.count())) return { 说明: '未找到重新适配按钮' }
  await b.click()
  await page.waitForTimeout(3500)
  const t = await txt()
  await shot('h04-restored')
  return { 仍含标记: t.includes('走查标记') }
})

await step('5 发布页展开已适配成稿并复制', async () => {
  await visit('/publish', 2500)
  const card = page.locator('div').filter({ hasText: /已适配 5\/5 个平台/ }).last()
  const b = card.locator('button').filter({ hasText: /分发|收起/ }).first()
  if (!(await b.count())) return { 说明: '未找到分发按钮' }
  await b.click()
  await page.waitForTimeout(2500)
  const copyBtn = page.locator('button').filter({ hasText: /^复制$/ }).first()
  if (!(await copyBtn.count())) return { 说明: '未找到复制按钮' }
  await copyBtn.click()
  await page.waitForTimeout(1800)
  const t = await txt()
  const clip = await page.evaluate(() => navigator.clipboard.readText().catch(() => ''))
  await shot('h05-copy')
  return {
    提示: t.split('\n').filter((l) => l.includes('复制')).slice(-1)[0],
    剪贴板长度: clip.length,
    剪贴板前40字: clip.slice(0, 40)
  }
})

console.log('\n===== 错误 / 异常汇总 =====')
console.log(errors.length ? [...new Set(errors)].join('\n') : '(无)')
fs.writeFileSync(
  path.join(OUT, 'flow3-report.json'),
  JSON.stringify({ steps, errors: [...new Set(errors)] }, null, 2),
  'utf8'
)
await browser.close()
