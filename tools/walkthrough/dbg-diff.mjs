/** 调试：填入夸张主指标值后，表单区到底渲染了什么 */
import { createRequire } from 'node:module'
const require = createRequire('F:/Program_Files/nodejs/node_global/node_modules/@playwright/cli/')
const { chromium } = require('playwright-core')

const browser = await chromium.launch({ channel: 'chrome', headless: false })
const page = await (await browser.newContext({ viewport: { width: 1600, height: 1100 } })).newPage()
await page.goto('http://localhost:8787/accounts/1', { waitUntil: 'networkidle' })
await page.waitForTimeout(1500)

const inputs = await page.$$('input')
const info = []
for (const i of inputs) info.push(await i.getAttribute('placeholder'))
console.log('页面输入框：', JSON.stringify(info))

const el = await page.$('input[placeholder*="主指标数值"]')
await el.fill('9999999')
await page.waitForTimeout(800)
console.log('填入后 value =', await el.inputValue())

const formTxt = await page.evaluate(() => {
  const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('保存本期'))
  return btn ? btn.parentElement.innerText : '（找不到保存按钮）'
})
console.log('---- 表单区文本 ----')
console.log(formTxt)
await browser.close()
