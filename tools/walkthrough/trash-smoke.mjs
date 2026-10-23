// 回收站 UI 冒烟：真的在页面上删一条选题 → 回收站里出现 → 点还原 → 选题回来
// 会短暂改动数据，但结尾一定还原；没有可删的选题就跳过而不是报失败
import path from 'node:path'
import { chromium } from './playwright.js'

const BASE = 'http://127.0.0.1:8787'
const OUT = path.resolve(process.argv[2] || '.walkthrough/trash-smoke')
const fails = []

function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'SKIP_FAIL' === cond ? 'SKIP' : 'FAIL'}  ${name}${extra ? ' :: ' + extra : ''}`)
  if (!cond) fails.push(name)
}

async function main() {
  const topics = await (await fetch(`${BASE}/api/topics`)).json()
  const first = topics?.data?.items?.[0]
  if (!first) {
    console.log('SKIP  没有可删的选题，跳过（不是失败）')
    return
  }

  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 200)))
  page.on('response', (r) => {
    if (r.url().includes('/api/') && r.status() >= 400) errors.push(`http${r.status()} ${r.url()}`)
  })
  const body = () => page.evaluate(() => document.body.innerText)

  // 1. 选题页删掉第一条
  await page.goto(`${BASE}/topics`, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2200)
  page.once('dialog', (d) => d.accept())
  await page.locator('button', { hasText: '删' }).first().click()
  await page.waitForTimeout(1200)

  const afterDelete = await (await fetch(`${BASE}/api/topics`)).json()
  check('选题已从列表移除', !afterDelete.data.items.some((x) => x.id === first.id))

  const trash = await (await fetch(`${BASE}/api/trash`)).json()
  const row = trash.data.items.find((x) => x.entity === 'topic' && x.ref_id === first.id)
  check('回收站里出现该条', Boolean(row))

  // 2. 回收站页还原
  await page.goto(`${BASE}/trash`, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2000)
  const trashText = await body()
  check('回收站页列出该条', trashText.includes(first.title.slice(0, 8)), first.title.slice(0, 8))
  await page.screenshot({ path: path.join(OUT, 'trash.png'), fullPage: true })

  await page.locator('button', { hasText: '还原' }).first().click()
  await page.waitForTimeout(1500)

  const afterRestore = await (await fetch(`${BASE}/api/topics`)).json()
  check('选题已还原且 id 不变', afterRestore.data.items.some((x) => x.id === first.id))
  const trash2 = await (await fetch(`${BASE}/api/trash`)).json()
  check('回收站该条已清掉', !trash2.data.items.some((x) => x.id === row?.id))

  check('无控制台/接口错误', errors.length === 0, errors.join(' | '))
  await browser.close()
}

await main()
console.log(fails.length ? `\n失败 ${fails.length} 项：${fails.join('、')}` : '\n全部通过')
process.exit(fails.length ? 1 : 0)
