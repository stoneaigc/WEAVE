// 对「HTTP 200 但解析为空」「热度为 0」的源做结构诊断
import { get, safeJson } from './lib.mjs';

const cases = [
  { name: '百度（原接口）', url: 'https://top.baidu.com/api/board?platform=wise&tab=realtime' },
  { name: '百度（pc 版）', url: 'https://top.baidu.com/api/board?platform=pc&tab=realtime' },
  { name: '澎湃', url: 'https://cache.thepaper.cn/contentapi/wwwIndex/rightSidebar' },
  { name: '微博（第三方聚合 vvhan）', url: 'https://api.vvhan.com/api/hotlist/wbHot' },
];

for (const c of cases) {
  const r = await get(c.url);
  console.log(`\n===== ${c.name} =====`);
  console.log(`status=${r.status} latency=${r.latencyMs}ms len=${r.text.length}`);
  const j = safeJson(r.text);
  if (j) {
    console.log('JSON keys:', Object.keys(j).join(', '));
    if (j.data) {
      console.log('data type:', Array.isArray(j.data) ? `array(${j.data.length})` : typeof j.data);
      if (!Array.isArray(j.data)) console.log('data keys:', Object.keys(j.data).join(', '));
      const first = Array.isArray(j.data) ? j.data[0] : j.data.hotNews?.[0] ?? j.data.list?.[0];
      if (first) console.log('first item:', JSON.stringify(first).slice(0, 400));
    }
  } else {
    console.log('非 JSON，前 400 字符：', r.text.slice(0, 400).replace(/\s+/g, ' '));
  }
  await new Promise((r2) => setTimeout(r2, 1500));
}
