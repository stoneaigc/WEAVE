/** FR-08 走查：素材区按需补搜 → 转选题 → 按来源筛选 → 删除 */
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire('F:/Program_Files/nodejs/node_global/node_modules/@playwright/cli/')
const { chromium } = require('playwright-core')

const OUT = path.resolve(process.argv[2] || '.')
const BASE = 'http://localhost:8787'
const API = `${BASE}/api`

const shot = async (page, name) => {
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: false })
  console.log('  截图', name)
}

const browser = await chromium.launch({ channel: 'chrome', headless: false })
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1100 } })
const page = await ctx.newPage()
const errors = []
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text())
})
page.on('dialog', (d) => d.accept())

// ---- 1. 选题池 → 补搜素材入口 ----
await page.goto(`${BASE}/topics`, { waitUntil: 'networkidle' })
await page.waitForTimeout(1000)
await shot(page, 'p01-topics')

// 从一条选题点「补搜素材」，应自动切到素材区并预填关键词
const kwBefore = await page.$eval('input[placeholder*="检索关键词"]', (el) => el.value).catch(() => null)
const buttons = await page.$$('button')
let clicked = false
for (const b of buttons) {
  const t = (await b.innerText()).trim()
  if (t === '补搜素材') {
    await b.click()
    clicked = true
    break
  }
}
await page.waitForTimeout(800)
const kwAfter = await page.$eval('input[placeholder*="检索关键词"]', (el) => el.value).catch(() => null)
console.log('1. 补搜素材入口 点击=', clicked, '| 预填关键词:', JSON.stringify(kwAfter))
await shot(page, 'p02-material-view')

// ---- 2. 触发补搜 ----
await page.fill('input[placeholder*="检索关键词"]', 'AI 编程')
await page.click('button:has-text("开始补搜")')
await page.waitForTimeout(1000)
// 检索是子进程调用，最多等 60 秒
for (let i = 0; i < 60; i++) {
  const txt = await page.innerText('body')
  if (/搜到|没搜到|检索失败|未检测到/.test(txt)) break
  await page.waitForTimeout(1000)
}
const resTxt = await page.innerText('body')
const m = resTxt.match(/搜到[^\n]*|没搜到[^\n]*|[^\n]*失败[^\n]*/)
console.log('2. 补搜结果提示：', m ? m[0].slice(0, 80) : '(未捕获)')
await shot(page, 'p03-searched')

// ---- 3. 素材列表与勾选收录 ----
const matRows = await page.$$('ul.divide-y > li')
console.log('3. 素材区条目数：', matRows.length)
const cbs = await page.$$('input[type="checkbox"]')
console.log('   可勾选数量：', cbs.length)
if (cbs.length) {
  await cbs[0].click()
  await page.waitForTimeout(300)
  const adoptBtn = await page.$('button:has-text("收录所选进选题池")')
  console.log('   收录按钮可用：', !!(adoptBtn && (await adoptBtn.isEnabled())))
  await adoptBtn.click()
  await page.waitForTimeout(1500)
}
await shot(page, 'p04-adopted')
const afterTxt = await page.innerText('body')
console.log('   收录后提示：', (afterTxt.match(/已转[^\n]*/) || ['(无)'])[0].slice(0, 60))

// ---- 4. 切回选题池按「来自素材」筛选 ----
await page.click('button:has-text("选题池")')
await page.waitForTimeout(800)
await page.selectOption('select', 'material')
await page.waitForTimeout(1200)
const topicTxt = await page.innerText('body')
const hasMaterialTag = /素材/.test(topicTxt)
const rows2 = await page.$$('ul.divide-y > li')
console.log('4. 按「来自素材」筛选：条目', rows2.length, '| 含素材标记:', hasMaterialTag)
await shot(page, 'p05-topics-from-material')

// ---- 5. 删除一条素材 ----
await page.click('button:has-text("素材区")')
await page.waitForTimeout(1200)
const delBtns = await page.$$('button:has-text("删")')
console.log('5. 素材区删除按钮数：', delBtns.length)
if (delBtns.length) {
  await delBtns[0].click()
  await page.waitForTimeout(1200)
}
const finalTxt = await page.innerText('body')
console.log('   删除后统计：', (finalTxt.match(/共 \d+ 篇[^\n]*/) || ['(无)'])[0])
await shot(page, 'p06-after-delete')

console.log('\n控制台错误：', errors.length ? errors.slice(0, 3) : '无')
await browser.close()
