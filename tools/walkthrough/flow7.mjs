/**
 * 本轮补的四项走查（FR-04 调优 / FR-07 自定义源 / FR-02 排名序 / FR-10 二次确认）
 * 用法：node flow7.mjs <输出目录>
 */
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'

const require = createRequire('F:/Program_Files/nodejs/node_global/node_modules/@playwright/cli/')
const { chromium } = require('playwright-core')

const OUT = path.resolve(process.argv[2] || '.')
const BASE = 'http://localhost:8787'
const API = `${BASE}/api`
const errors = []
const log = (...a) => console.log(...a)

const browser = await chromium.launch({ channel: 'chrome', headless: false })
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1100 } })
const page = await ctx.newPage()
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message.slice(0, 200)}`))
page.on('dialog', (d) => d.accept())

const shot = (n) => page.screenshot({ path: path.join(OUT, `${n}.png`), fullPage: false })

/* ============ 1. 数据源：新增自定义源 ============ */
await page.goto(`${BASE}/sources`, { waitUntil: 'networkidle' })
await page.waitForTimeout(800)

await page.click('text=+ 新增数据源')
await page.waitForTimeout(400)

const fill = async (ph, val) => {
  const el = await page.$(`input[placeholder*="${ph}"]`)
  if (!el) throw new Error(`找不到输入框：${ph}`)
  await el.fill(val)
}

await fill('源名称', '走查自测源')
await fill('平台标签', '走查')
await fill('接口地址', 'https://aihot.virxact.com/api/v1/hot-topics')
await fill('列表路径', 'items')
await fill('标题字段', 'title')
await fill('热度字段', 'signalCount')
await fill('链接字段', 'links.aihot')
await shot('m01-source-form')

await page.click('text=试采一次')
await page.waitForTimeout(2500)
const testTxt = await page.innerText('body')
const previewOk = /解析到 \d+ 条/.test(testTxt)
log(`[自定义源] 试采：${previewOk ? (testTxt.match(/解析到 \d+ 条[^\n]*/) || [''])[0] : '未看到预览 ✗'}`)
await shot('m02-source-test')

await page.click('button:has-text("保存")')
await page.waitForTimeout(1200)
const listTxt = await page.innerText('body')
const added = listTxt.includes('走查自测源') && listTxt.includes('自定义')
log(`[自定义源] 保存后出现在列表并标「自定义」：${added ? '✓' : '✗'}`)
await shot('m03-source-added')

// 采集一次
const rows = await page.$$('tbody tr')
for (const r of rows) {
  const t = await r.innerText()
  if (t.includes('走查自测源')) {
    await (await r.$('button:has-text("采集")')).click()
    break
  }
}
await page.waitForTimeout(2500)
log(`[自定义源] 采集结果：${(await page.innerText('body')).match(/走查自测源[^\n]*/)?.[0] || '（见页面）'}`)
await shot('m04-source-collected')

/* ============ 2. 看板：百度显示排名序 ============ */
await page.goto(`${BASE}/dashboard`, { waitUntil: 'networkidle' })
await page.waitForTimeout(1500)
await page.selectOption('select', 'baidu').catch(() => {})
await page.waitForTimeout(1500)
const boardTxt = await page.innerText('body')
const rankShown = /第 \d+ 位/.test(boardTxt)
log(`[百度排名序] 看板出现「第 N 位」：${rankShown ? '✓' : '✗'}`)
await shot('m05-board-rank')

/* ============ 3. 工作台：AI 调优 ============ */
await page.goto(`${BASE}/workspace`, { waitUntil: 'networkidle' })
await page.waitForTimeout(1200)
await page.click('ul li button')
await page.waitForTimeout(1500)

const before = await page.inputValue('textarea')
log(`[调优] 选中选题后正文 ${before.length} 字`)
await shot('m06-workspace-loaded')

await page.click('button:has-text("缩短")')
await page.waitForTimeout(20000)
const after = await page.inputValue('textarea')
log(`[调优] 点「缩短」后 ${after.length} 字 → ${after.length < before.length ? '变短 ✓' : '没变短 ✗'}`)
log(`[调优] 提示：${(await page.innerText('body')).match(/缩短完成[^\n]*/)?.[0] || '（无提示）'}`)
await shot('m07-refined')

await page.click('button:has-text("撤销调优")')
await page.waitForTimeout(800)
const undone = await page.inputValue('textarea')
log(`[调优] 撤销后 ${undone.length} 字 → ${undone === before ? '已还原 ✓' : '未还原 ✗'}`)
await shot('m08-undone')

/* ============ 4. 账号详情：>500% 提示 ============ */
await page.goto(`${BASE}/accounts`, { waitUntil: 'networkidle' })
await page.waitForTimeout(1200)
await page.click('tbody tr a, tbody tr button')
await page.waitForTimeout(1500)
const url = page.url()
if (url.includes('/accounts/')) {
  const inputs = await page.$$('input')
  // 主指标值填成上期的 10 倍，应出现警示 + 保存时弹确认
  for (const i of inputs) {
    const ph = await i.getAttribute('placeholder')
    if (ph && ph.includes('本期')) {
      await i.fill('999999')
      break
    }
  }
  await page.waitForTimeout(600)
  const warn = /差 5 倍以上/.test(await page.innerText('body'))
  log(`[二次确认] 输入异常值后出现警示：${warn ? '✓' : '✗'}`)
  await shot('m09-wild-diff')
} else {
  log(`[二次确认] 未进入详情页（当前 ${url}），跳过`)
}

/* ============ 清理：删掉走查建的源 ============ */
const srcList = await (await fetch(`${API}/hotspots/sources`)).json()
const junk = srcList.data.sources.filter((s) => !s.builtin && s.name === '走查自测源')
for (const s of junk) {
  await fetch(`${API}/hotspots/sources/${s.key}`, { method: 'DELETE' })
  log(`[清理] 已删除自测源 ${s.key}`)
}

log(`\n控制台错误 ${errors.length} 条`)
errors.slice(0, 5).forEach((e) => log('  ' + e))

fs.writeFileSync(
  path.join(OUT, 'flow7-report.json'),
  JSON.stringify({ errors, at: new Date().toISOString() }, null, 2)
)

await browser.close()
