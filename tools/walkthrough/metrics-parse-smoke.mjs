// 半自动采集冒烟：粘贴一段后台文本 → 四个字段被认出来 → 回填表单 → 存进库 → 结尾清掉
//
// 为什么断言放在这里而不是只测 UI：这功能的失效不是报错，是**认错数** ——
// 认错而不报的话，用户核一眼也未必发现，直接就把健康分基线带歪了。
// 所以每个平台样本、两个陷阱、数据源标记都得单独钉死。
// 会写一条测试记录然后删掉；没有账号就跳过而不是报失败。
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { chromium } from './playwright.js'
// 注意是静态 import 不是 createRequire：server 是 type:module，
// require() 一个 ESM 文件会直接 ERR_REQUIRE_ESM
import { parseMetrics, toNumber } from '../../server/src/metricParse.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))

const BASE = 'http://127.0.0.1:8787'
const OUT = path.resolve(process.argv[2] || '.walkthrough/metrics-smoke')
const fails = []
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' :: ' + extra : ''}`)
  if (!cond) fails.push(name)
}

console.log('--- 单位换算 ---')
check('12.3万 → 123000', toNumber('12.3', '万') === 123000)
check('1,234 → 1234', toNumber('1,234', '') === 1234)
check('5.6w → 56000', toNumber('5.6', 'w') === 56000)

const SAMPLES = [
  {
    platform: '抖音',
    text: '近7日数据\n播放量 12.3万\n点赞数 4,521\n评论数 233\n分享数 88\n粉丝总数 1.2万\n作品数 3',
    expect: { value: 123000, interactions: 4842, fans_total: 12000, posts: 3, primary_metric: '播放量' }
  },
  {
    platform: '小红书',
    text: '曝光量 3.2万\n点赞 890\n收藏 234\n评论 56\n粉丝 5678\n笔记 12',
    expect: { value: 32000, interactions: 1180, fans_total: 5678, posts: 12, primary_metric: '曝光量' }
  },
  {
    platform: '公众号',
    text: '阅读人数：1,024  在看：12  留言：5  收藏：30  分享：18  关注人数：880  发文数：2',
    expect: { value: 1024, interactions: 65, fans_total: 880, posts: 2, primary_metric: '阅读量' }
  }
]

console.log('\n--- 平台样本 ---')
for (const s of SAMPLES) {
  const r = parseMetrics(s.text, s.platform)
  for (const [k, v] of Object.entries(s.expect)) {
    check(`${s.platform} ${k} = ${v}`, r.fields[k] === v, String(r.fields[k]))
  }
}

console.log('\n--- 两个陷阱 ---')
const head = parseMetrics('指标 | 阅读量 | 分享次数 | 收藏次数\n数值 | 100 | 3 | 1', '公众号')
check('表头行的「阅读量」不许跨标签偷取 100', head.fields.value === null, String(head.fields.value))

const dup = parseMetrics('点赞 100', '抖音')
check('「点赞」与「赞」命中同一个数，只算一次', dup.fields.interactions === 100, String(dup.fields.interactions))

const junk = parseMetrics('随便复制了一句话，没有任何数字', '抖音')
check('无关文本不假装识别成功', junk.ok === false)
check('未收录平台用通用词表但不伪造 platform', parseMetrics('播放量 500', '冷门平台').dict_used === '通用')

/**
 * 端到端样本必须按账号**实际的平台**来。
 * 曾经给公众号账号喂了「播放量 5,000」导致断言失败 —— 那其实是对的行为：
 * 公众号后台不叫播放量，词典里也没有这个别名，解析器选择不猜而不是认错。
 * 平台不同则口径不同，这是刻意设计。
 */
const E2E_SAMPLE = {
  公众号: { text: '阅读人数 5,000\n在看数 120\n关注人数 300\n发文数 1', value: 5000, metric: '阅读量' },
  抖音: { text: '播放量 5,000\n点赞数 120\n粉丝总数 300\n作品数 1', value: 5000, metric: '播放量' },
  小红书: { text: '曝光量 5,000\n点赞 120\n粉丝 300\n笔记 1', value: 5000, metric: '曝光量' },
  B站: { text: '播放量 5,000\n点赞 120\n粉丝 300\n稿件 1', value: 5000, metric: '播放量' },
  视频号: { text: '播放量 5,000\n点赞 120\n粉丝 300\n发表数 1', value: 5000, metric: '播放量' },
  通用: { text: '播放量 5,000\n点赞 120\n粉丝 300\n作品 1', value: 5000, metric: '阅读量' }
}

async function main() {
  const accounts = (await (await fetch(`${BASE}/api/accounts`)).json()).data?.items || []
  if (!accounts.length) {
    console.log('SKIP  没有账号，跳过接口与 UI 部分（不是失败）')
    return done()
  }
  const acc = accounts[0]
  console.log(`\n--- 接口端（账号 ${acc.id} ${acc.name} / ${acc.platform}）---`)

  const sample = E2E_SAMPLE[acc.platform] || E2E_SAMPLE['通用']
  const pr = await post(`${BASE}/api/accounts/${acc.id}/metrics/parse`, { text: sample.text })
  check('parse 接口 200', pr.status === 200, `HTTP ${pr.status}`)
  check(`认出主指标 ${sample.value}（${acc.platform} 口径）`, pr.json?.data?.fields?.value === sample.value, String(pr.json?.data?.fields?.value))

  // 存一条进去再删掉，验证 source 真的落到了库里
  const start = '2020-01-06'
  const sv = await post(`${BASE}/api/accounts/${acc.id}/metrics`, {
    period: 'week',
    period_start: start,
    primary_metric: sample.metric,
    value: 5000,
    interactions: 120,
    fans_total: 300,
    posts: 1,
    source: 'paste'
  })
  check('保存成功', sv.status === 200, `HTTP ${sv.status}`)

  const after = (await (await fetch(`${BASE}/api/accounts/${acc.id}`)).json()).data?.metrics || []
  const row = after.find((m) => m.period_start === start)
  check('库里能查到这条', Boolean(row))
  check('source 标记为 paste', row?.source === 'paste', String(row?.source))

  console.log('\n--- UI：粘贴 → 自动回填 ---')
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 200)))
  page.on('response', (r) => {
    if (r.url().includes('/api/') && r.status() >= 400) errors.push(`http${r.status()} ${r.url()}`)
  })

  await page.goto(`${BASE}/accounts/${acc.id}`, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2000)
  await page.locator('textarea').first().fill(sample.text)
  await page.locator('button', { hasText: '自动识别' }).first().click()
  await page.waitForTimeout(1500)

  const filled = await page.evaluate(() =>
    [...document.querySelectorAll('input')].map((i) => i.value)
  )
  check(`表单回填了识别结果 ${sample.value}`, filled.includes(String(sample.value)), filled.join(' | ').slice(0, 120))
  const body = await page.evaluate(() => document.body.innerText)
  check('页面提示认出了哪些字段', body.includes('识到') || body.includes('手动补') || body.includes('核一眼'), '')
  await page.screenshot({ path: path.join(OUT, 'metrics-parse.png'), fullPage: true })

  check('无控制台/接口错误', errors.length === 0, errors.join(' | '))
  await browser.close()

  // 清理
  if (row?.id) {
    const del = await fetch(`${BASE}/api/accounts/${acc.id}/metrics/${row.id}`, { method: 'DELETE' })
    check('测试记录已删除', del.status === 200, `HTTP ${del.status}`)
  }
  const clean = (await (await fetch(`${BASE}/api/accounts/${acc.id}`)).json()).data?.metrics || []
  check('删干净了', !clean.some((m) => m.period_start === start))
  done()
}

async function post(url, body) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  let json = null
  try {
    json = await r.json()
  } catch {}
  return { status: r.status, json }
}

function done() {
  console.log(fails.length ? `\n失败 ${fails.length} 项：${fails.join('、')}` : '\n全部通过')
  process.exit(fails.length ? 1 : 0)
}

await main()
