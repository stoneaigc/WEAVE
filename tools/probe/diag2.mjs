// 第二轮：确认百度 cards 结构与澎湃 hotNews 字段
import { get, safeJson } from './lib.mjs';

const b = await get('https://top.baidu.com/api/board?platform=wise&tab=realtime');
const bj = safeJson(b.text);
const cards = bj?.data?.cards ?? [];
console.log('===== 百度 cards =====');
console.log('cards 数量:', cards.length);
cards.forEach((c, i) => {
  console.log(`card[${i}] keys=${Object.keys(c).join(',')} component=${c.component || '-'} topContent=${(c.topContent || []).length} content=${(c.content || []).length}`);
});
const target = cards.find((c) => (c.content || []).length > 0) || cards[0];
const item = (target?.content || target?.topContent || [])[0];
console.log('首条:', JSON.stringify(item).slice(0, 500));

await new Promise((r) => setTimeout(r, 1500));

const p = await get('https://cache.thepaper.cn/contentapi/wwwIndex/rightSidebar');
const pj = safeJson(p.text);
const hot = pj?.data?.hotNews ?? [];
console.log('\n===== 澎湃 hotNews =====');
console.log('条数:', hot.length);
console.log('字段:', Object.keys(hot[0] || {}).join(','));
hot.slice(0, 3).forEach((x, i) => {
  console.log(`${i + 1}. title=${x.name || x.title || x.cont} | praise=${x.praiseTimes} | inter=${x.interactionNum} | id=${x.contId}`);
});
