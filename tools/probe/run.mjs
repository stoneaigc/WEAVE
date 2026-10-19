// 数据源可行性探针：每个源连测 3 次，串行、间隔 2s、不重试
import { get, norm, sleep } from './lib.mjs';
import { sources } from './sources.mjs';
import { writeFileSync } from 'node:fs';

const ROUNDS = 3;
const GAP_MS = 2000;

async function testSource(src) {
  const rounds = [];
  for (let i = 0; i < ROUNDS; i++) {
    if (i > 0) await sleep(GAP_MS);
    const res = src.fetch ? await src.fetch() : await get(src.url);
    let parsed = { items: [] };
    let parseError = '';
    try {
      parsed = src.parse(res) || { items: [] };
    } catch (e) {
      parseError = String(e.message || e);
    }
    const items = norm(parsed.items);
    rounds.push({
      round: i + 1,
      status: res.status,
      ok: !!res.ok && items.length > 0,
      latencyMs: res.latencyMs,
      itemCount: items.length,
      error: res.error || parseError || '',
      sample: items.slice(0, 3),
    });
  }
  const success = rounds.filter((r) => r.ok).length;
  const grade = success === 3 ? 'PASS' : success === 2 ? 'DEGRADED' : 'FAIL';
  const needsCookie = rounds.some((r) => r.status === 403 || r.status === 418 || r.status === 401);
  return {
    ...src,
    grade,
    success,
    rounds,
    needsCookie,
    avgLatencyMs: Math.round(rounds.reduce((s, r) => s + r.latencyMs, 0) / rounds.length),
    itemCount: Math.max(...rounds.map((r) => r.itemCount)),
    note: rounds.at(-1)?.error || '',
  };
}

const results = [];
for (const src of sources) {
  const r = await testSource(src);
  results.push(r);
  const flag = r.grade === 'PASS' ? 'OK  ' : r.grade === 'DEGRADED' ? 'WARN' : 'FAIL';
  console.log(
    `[${flag}] ${r.platform.padEnd(4)} ${r.grade.padEnd(8)} ${r.success}/3  条数=${String(
      r.itemCount
    ).padEnd(4)} 均耗时=${r.avgLatencyMs}ms  ${r.note ? '| ' + r.note.slice(0, 40) : ''}`
  );
}

// 生成报告
const pad = (s, n) => String(s).padEnd(n);
let md = `# 数据源可行性探针报告\n\n`;
md += `- 测试时间：${new Date().toLocaleString('zh-CN')}\n`;
md += `- 方法：每源连测 ${ROUNDS} 次，间隔 ${GAP_MS / 1000}s，串行、不重试、超时 10s、统一桌面端 UA\n`;
md += `- 合规：仅取标题 / 热度 / 链接，不抓取正文\n\n`;
md += `## 结论总览\n\n`;
md += `| 平台 | 源 | 判定 | 成功 | 条数 | 均耗时 | 备注 |\n|------|----|------|------|------|--------|------|\n`;
for (const r of results) {
  md += `| ${r.platform} | ${r.name} | **${r.grade}** | ${r.success}/${ROUNDS} | ${r.itemCount} | ${r.avgLatencyMs}ms | ${
    r.needsCookie ? '疑似需 cookie/风控；' : ''
  }${r.note || ''} |\n`;
}
md += `\n## 明细与样例\n\n`;
for (const r of results) {
  md += `### ${r.platform} · ${r.name}\n\n`;
  md += `- URL：\`${r.url}\`\n`;
  md += `- 判定：**${r.grade}**（${r.success}/${ROUNDS} 成功）\n`;
  for (const rd of r.rounds) {
    md += `  - 第 ${rd.round} 次：HTTP ${rd.status}｜${rd.latencyMs}ms｜${rd.itemCount} 条${
      rd.error ? '｜错误：' + rd.error : ''
    }\n`;
  }
  const samples = r.rounds.find((x) => x.sample.length)?.sample || [];
  if (samples.length) {
    md += `- 样例数据：\n\n| 标题 | 热度 |\n|------|------|\n`;
    for (const s of samples) md += `| ${s.title.replace(/\|/g, '/')} | ${s.heat} |\n`;
  }
  md += `\n`;
}
const pass = results.filter((r) => r.grade === 'PASS');
const deg = results.filter((r) => r.grade === 'DEGRADED');
md += `## 下一步建议\n\n`;
md += `- PASS ${pass.length} 个：${pass.map((r) => r.platform).join('、') || '无'}\n`;
md += `- DEGRADED ${deg.length} 个：${deg.map((r) => r.platform).join('、') || '无'}\n`;
md += `- 按规划分叉：≥4 PASS → 直接 4–6 源；2–3 PASS → 只上 PASS 源；≤1 PASS → 主入口改手动粘贴\n`;

writeFileSync(new URL('./report.md', import.meta.url), md, 'utf8');
console.log('\n报告已写入 probe/report.md');
console.log(`PASS ${pass.length} / DEGRADED ${deg.length} / FAIL ${results.length - pass.length - deg.length}`);
