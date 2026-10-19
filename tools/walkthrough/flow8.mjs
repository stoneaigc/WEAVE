/** 补测：录入 >500% 差异的警示与二次确认；顺带清理走查建的自定义源 */
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire('F:/Program_Files/nodejs/node_global/node_modules/@playwright/cli/')
const { chromium } = require('playwright-core')

const OUT = path.resolve(process.argv[2] || '.')
const BASE = 'http://localhost:8787'
const API = `${BASE}/api`

const browser = await chromium.launch({ channel: 'chrome', headless: false })
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1100 } })
const page = await ctx.newPage()
const dialogs = []
page.on('dialog', (d) => {
  dialogs.push(d.message())
  d.accept()
})

await page.goto(`${BASE}/accounts`, { waitUntil: 'networkidle' })
await page.waitForTimeout(1200)
await page.click('a[href^="/accounts/"]')
await page.waitForTimeout(1500)
console.log('进入：', page.url())

// 主指标填成 10 倍夸张值
const inputs = await page.$$('input')
for (const i of inputs) {
  const ph = await i.getAttribute('placeholder')
  if (ph && ph.includes('主指标数值')) {
    await i.fill('99999')
    console.log('已填写输入框：', ph)
    break
  }
}
await page.waitForTimeout(600)

const bodyTxt = await page.innerText('body')
const warned = /差 5 倍以上/.test(bodyTxt)
console.log(`[警示] 页面出现「差 5 倍以上」提示：${warned ? '✓' : '✗'}`)
await page.screenshot({ path: path.join(OUT, 'n01-wild-warn.png') })

// 点保存，应弹确认框
dialogs.length = 0
await page.click('button:has-text("保存本期")')
await page.waitForTimeout(1500)
console.log(`[二次确认] 弹窗：${dialogs.length ? dialogs[0].replace(/\n/g, ' | ') : '没弹 ✗'}`)
await page.screenshot({ path: path.join(OUT, 'n02-after-save.png') })

// 清理走查建的源
const list = await (await fetch(`${API}/hotspots/sources`)).json()
for (const s of list.data.sources.filter((x) => !x.builtin)) {
  await fetch(`${API}/hotspots/sources/${s.key}`, { method: 'DELETE' })
  console.log('[清理] 删除自测源', s.key, s.name)
}

await browser.close()
