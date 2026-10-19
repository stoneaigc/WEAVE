// 深度交互走查：AI 成稿 / 适配 / 发布 / 诊断闭环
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
  console.log(JSON.stringify(data, null, 2).slice(0, 2200))
}

async function step(name, fn) {
  const t0 = Date.now()
  try {
    const r = await fn()
    log(`${name} (${((Date.now() - t0) / 1000).toFixed(1)}s)`, r ?? {})
    return r
  } catch (e) {
    const msg = String(e.message).split('\n')[0]
    log(`${name} !!`, { ERROR: msg })
    errors.push(`[${name}] ${msg}`)
  }
}

const browser = await chromium.launch({ channel: 'chrome', headless: false })
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1100 } })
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
const btnList = () =>
  page.locator('button').evaluateAll((els) => els.map((e) => e.innerText.trim().slice(0, 12)).filter(Boolean))

async function visit(hash, wait = 2200) {
  await page.goto(`${BASE}${hash}`, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(wait)
  return txt()
}

// ---- A. 账号总览（验证白屏修复） ----
await step('A1 账号总览渲染', async () => {
  const t = await visit('/accounts', 2500)
  await shot('f01-accounts')
  return {
    卡片区: t.split('账号总览')[1]?.slice(0, 400).replace(/\n+/g, ' | '),
    按钮: (await btnList()).slice(0, 12).join(' | ')
  }
})

// ---- B. 账号详情：录入第 2 期 → 出健康分 ----
await step('B1 打开抖音账号详情', async () => {
  const t = await visit('/accounts/3', 2500)
  await shot('f02-account-detail')
  return { 摘要: t.split('AI 模型设置')[1]?.slice(0, 500).replace(/\n+/g, ' | ') }
})

await step('B2 录入新一期指标', async () => {
  await page.locator('input[type="date"]').fill('2026-10-19')
  await page.locator('input[placeholder*="主指标名"]').fill('播放量')
  await page.locator('input[placeholder="主指标数值"]').fill('88000')
  await page.locator('input[placeholder*="互动合计"]').fill('3600')
  await page.locator('input[placeholder="粉丝总数"]').fill('4200')
  await page.locator('input[placeholder*="发文数"]').fill('6')
  await B('保存本期').click()
  await page.waitForTimeout(2500)
  const t = await txt()
  await shot('f03-metrics-saved')
  return {
    toast: t.split('\n').filter((l) => l.includes('保存')).slice(-1)[0],
    健康分区: t.match(/健康分[\s\S]{0,220}/)?.[0]?.replace(/\n+/g, ' | '),
    历史期数: t.match(/主指标趋势（(\d+) 期）/)?.[1]
  }
})

await step('B3 AI 诊断', async () => {
  await B('AI 诊断').click()
  await page.waitForTimeout(20000)
  const t = await txt()
  await shot('f04-diagnosed')
  return {
    toast: t.split('\n').filter((l) => l.includes('诊断')).slice(-1)[0],
    诊断区: t.match(/AI 诊断[\s\S]{0,600}/)?.[0]?.replace(/\n+/g, ' | ')
  }
})

await step('B4 诊断项转选题', async () => {
  const b = B('转选题')
  if (!(await b.count())) return { 说明: '未找到转选题按钮' }
  await b.click()
  await page.waitForTimeout(2000)
  const t = await txt()
  return { toast: t.split('\n').filter((l) => l.includes('选题')).slice(-1)[0] }
})

// ---- C. 选题池 AI 建议 ----
await step('C1 选题池首页', async () => {
  const t = await visit('/topics', 2500)
  await shot('f05-topics')
  return {
    统计: t.match(/全部\d+[\s\S]{0,80}/)?.[0]?.replace(/\n+/g, ' '),
    按钮: (await btnList()).slice(0, 10).join(' | ')
  }
})

await step('C2 AI 选题建议', async () => {
  await B('AI 选题建议').click()
  await page.waitForTimeout(25000)
  const t = await txt()
  await shot('f06-ai-suggest')
  return { 建议区: t.match(/AI 建议[\s\S]{0,500}/)?.[0]?.replace(/\n+/g, ' | ') }
})

await step('C3 采纳建议', async () => {
  const b = B('采用')
  const cnt = await b.count()
  if (!cnt) return { 说明: '没有可采纳建议' }
  await b.first().click()
  await page.waitForTimeout(2500)
  const t = await txt()
  await shot('f07-adopted')
  return {
    toast: t.split('\n').filter((l) => l.includes('采纳') || l.includes('选题')).slice(-1)[0],
    统计: t.match(/全部\d+/)?.[0]
  }
})

// ---- D. 成稿工作台 ----
await step('D1 打开成稿台并选选题', async () => {
  const t = await visit('/workspace', 2500)
  const firstTopic = page.locator('li').filter({ hasText: /./ }).first()
  await firstTopic.click()
  await page.waitForTimeout(1500)
  await shot('f08-workspace')
  return { 摘要: t.split('AI 模型设置')[1]?.slice(0, 300).replace(/\n+/g, ' | ') }
})

await step('D2 AI 成稿', async () => {
  await B('AI 成稿').click()
  await page.waitForTimeout(30000)
  const t = await txt()
  await shot('f09-generated')
  return {
    toast: t.split('\n').filter((l) => l.includes('成稿') || l.includes('字')).slice(-1)[0],
    字数: t.match(/(\d+)\s*字/)?.[1],
    正文开头: await page
      .locator('textarea')
      .first()
      .inputValue()
      .then((v) => v.slice(0, 120))
      .catch(() => '')
  }
})

await step('D3 一键适配全部', async () => {
  await B('一键适配全部').click()
  await page.waitForTimeout(6000)
  const t = await txt()
  await shot('f10-adapted')
  return {
    适配区: t.match(/一键适配全部[\s\S]{0,700}/)?.[0]?.replace(/\n+/g, ' | ')
  }
})

await step('D4 编辑某平台文案', async () => {
  const editBtn = B('编辑')
  if (!(await editBtn.count())) return { 说明: '未找到编辑按钮' }
  await editBtn.first().click()
  await page.waitForTimeout(1200)
  const ta = page.locator('textarea').nth(1)
  await ta.fill('【走查测试】这是一次 UI 走查的编辑验证，覆盖原适配文案。')
  await B('保存').first().click()
  await page.waitForTimeout(2000)
  const t = await txt()
  return {
    toast: t.split('\n').filter((l) => l.includes('保存') || l.includes('已更新')).slice(-1)[0],
    含测试文案: t.includes('走查测试')
  }
})

// ---- E. 发布管理 ----
await step('E1 发布管理展开分发', async () => {
  const t = await visit('/publish', 2500)
  const b = B('分发')
  if (!(await b.count())) return { 说明: '未找到分发按钮', 页面: t.slice(0, 300) }
  await b.first().click()
  await page.waitForTimeout(2500)
  const t2 = await txt()
  await shot('f11-publish')
  return { 展开后: t2.split('AI 模型设置')[1]?.slice(0, 700).replace(/\n+/g, ' | ') }
})

await step('E2 标记已发布', async () => {
  const b = B('标已发')
  if (!(await b.count())) return { 说明: '未找到标已发按钮' }
  await b.first().click()
  await page.waitForTimeout(2000)
  const t = await txt()
  await shot('f12-published')
  return { toast: t.split('\n').filter((l) => l.includes('已发')).slice(-1)[0], 状态: t.match(/已发布/g)?.length }
})

// ---- F. 设置页测试 ----
await step('F1 设置页测试模型', async () => {
  const t = await visit('/settings', 2500)
  const b = B('测试所选模型')
  if (!(await b.count())) return { 说明: '未找到测试按钮', 按钮: (await btnList()).join(' | ') }
  await b.click()
  await page.waitForTimeout(25000)
  const t2 = await txt()
  await shot('f13-settings-test')
  return { 结果区: t2.split('2 从清单里选模型')[1]?.slice(-600).replace(/\n+/g, ' | ') }
})

await step('F2 确认使用', async () => {
  const b = B('确认使用')
  if (!(await b.count())) return { 说明: '未找到确认按钮' }
  const disabled = await b.isDisabled()
  if (disabled) return { 说明: '确认按钮仍禁用（测试未通过）' }
  await b.click()
  await page.waitForTimeout(2500)
  const t = await txt()
  await shot('f14-settings-confirmed')
  return { toast: t.split('\n').filter((l) => l.includes('保存') || l.includes('确认') || l.includes('已')).slice(-1)[0] }
})

console.log('\n===== 错误 / 异常汇总 =====')
console.log(errors.length ? [...new Set(errors)].join('\n') : '(无)')
fs.writeFileSync(
  path.join(OUT, 'flow-report.json'),
  JSON.stringify({ steps, errors: [...new Set(errors)] }, null, 2),
  'utf8'
)
await browser.close()
