// 补测：诊断闭环 / 建议收录 / 适配文案编辑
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

// ---- 1. 诊断闭环 ----
await step('1a AI 诊断（开始诊断按钮）', async () => {
  await visit('/accounts/3', 2500)
  const b = B('开始诊断')
  const disabled = await b.isDisabled()
  if (disabled) return { 说明: '按钮禁用（数据仍不足 2 期）' }
  await b.click()
  await page.waitForTimeout(25000)
  const t = await txt()
  await shot('g01-diagnosed')
  return {
    诊断区: t.match(/AI 诊断[\s\S]{0,800}/)?.[0]?.replace(/\n+/g, ' | ')
  }
})

await step('1b 诊断项转选题', async () => {
  const b = B('转为选题')
  if (!(await b.count())) return { 说明: '未找到转为选题按钮' }
  await b.first().click()
  await page.waitForTimeout(2500)
  const t = await txt()
  await shot('g02-to-topic')
  return { 结果: t.includes('已转选题'), toast: t.split('\n').filter((l) => l.includes('选题')).slice(-1)[0] }
})

await step('1c 标采纳', async () => {
  const b = B('标采纳')
  if (!(await b.count())) return { 说明: '未找到标采纳按钮' }
  await b.first().click()
  await page.waitForTimeout(1500)
  return { 已采纳: (await txt()).includes('已采纳') }
})

// ---- 2. 选题池建议收录 ----
await step('2a AI 建议 + 收录所选', async () => {
  await visit('/topics', 2500)
  const before = (await txt()).match(/全部(\d+)/)?.[1]
  await B('AI 选题建议').click()
  await page.waitForTimeout(25000)
  const boxes = page.locator('input[type="checkbox"]')
  const n = await boxes.count()
  for (let i = 0; i < Math.min(n, 2); i++) {
    const b = boxes.nth(i)
    if (!(await b.isChecked())) await b.check()
  }
  await shot('g03-suggest-checked')
  const adopt = B('收录所选')
  if (!(await adopt.count())) return { 说明: '未找到收录所选按钮', 复选框数: n }
  await adopt.click()
  await page.waitForTimeout(2500)
  const after = (await txt()).match(/全部(\d+)/)?.[1]
  await shot('g04-adopted')
  return { 收录前: before, 收录后: after, 复选框数: n }
})

// ---- 3. 适配文案编辑 ----
await step('3a 打开已有草稿并编辑平台文案', async () => {
  await visit('/workspace', 2500)
  // 选第一个已适配的选题：列表第一项
  await page.locator('li').first().click()
  await page.waitForTimeout(2500)
  const editBtns = page.locator('button').filter({ hasText: /^编辑$/ })
  const cnt = await editBtns.count()
  if (!cnt) return { 说明: '没有可编辑的适配文案' }
  await editBtns.first().click()
  await page.waitForTimeout(1200)

  // 编辑态下，平台卡片内会出现 textarea；精确定位这张卡片里的「保存」
  const card = page
    .locator('div')
    .filter({ has: page.locator('textarea') })
    .last()
  const ta = page.locator('textarea').last()
  const MARK = '【走查标记】这段是 UI 走查写入的验证文案，用于确认编辑能落库。'
  await ta.fill(MARK)
  await page.locator('button').filter({ hasText: /^保存$/ }).last().click()
  await page.waitForTimeout(2500)
  const t = await txt()
  await shot('g05-edited')
  return { 保存提示: t.split('\n').filter((l) => l.includes('保存') || l.includes('更新')).slice(-1)[0], 页面含标记: t.includes('走查标记') }
})

await step('3b 刷新后确认落库', async () => {
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2500)
  await page.locator('li').first().click()
  await page.waitForTimeout(2500)
  const t = await txt()
  await shot('g06-after-reload')
  return { 刷新后仍含标记: t.includes('走查标记') }
})

// ---- 3c 还原：点「重新适配」把测试文案覆盖回正常文案 ----
await step('3c 重新适配还原', async () => {
  const b = page.locator('button').filter({ hasText: '重新适配' }).first()
  if (!(await b.count())) return { 说明: '未找到重新适配按钮' }
  await b.click()
  await page.waitForTimeout(3000)
  const t = await txt()
  await shot('g05b-restored')
  return { 仍含测试标记: t.includes('走查标记'), 提示: t.split('\n').filter((l) => l.includes('适配')).slice(-1)[0] }
})

// ---- 4. 发布页复制 ----
await step('4a 复制文案到剪贴板', async () => {
  await visit('/publish', 2500)
  const b = B('分发')
  if (!(await b.count())) return { 说明: '未找到分发按钮' }
  await b.first().click()
  await page.waitForTimeout(2000)
  const copyBtn = page.locator('button').filter({ hasText: /^复制$/ }).first()
  if (!(await copyBtn.count())) return { 说明: '未找到复制按钮' }
  await copyBtn.click()
  await page.waitForTimeout(1500)
  const t = await txt()
  const clip = await page.evaluate(() => navigator.clipboard.readText().catch(() => ''))
  await shot('g07-copy')
  return {
    提示: t.split('\n').filter((l) => l.includes('复制')).slice(-1)[0],
    剪贴板前30字: clip.slice(0, 30)
  }
})

console.log('\n===== 错误 / 异常汇总 =====')
console.log(errors.length ? [...new Set(errors)].join('\n') : '(无)')
fs.writeFileSync(
  path.join(OUT, 'flow2-report.json'),
  JSON.stringify({ steps, errors: [...new Set(errors)] }, null, 2),
  'utf8'
)
await browser.close()
