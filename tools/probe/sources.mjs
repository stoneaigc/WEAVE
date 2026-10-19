// 待测公开热点源：只解析「标题 + 热度 + 链接」，不抓正文
// 用户决策（2026-10-15）：有风控的源一律砍掉（微博 403 / 知乎 401），微信缺口由 skill 通道补
import { safeJson } from './lib.mjs';
import { spawn } from 'node:child_process';

// 调用本地 skill 脚本（微信走搜狗检索，无公开热榜接口）
function runNode(script, args, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn(process.execPath, [script, ...args], { windowsHide: true });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    const timer = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.on('close', () => {
      clearTimeout(timer);
      resolve({ out, err, latencyMs: Date.now() - t0 });
    });
    p.on('error', (e) => {
      clearTimeout(timer);
      resolve({ out: '', err: String(e.message || e), latencyMs: Date.now() - t0 });
    });
  });
}

const WECHAT_SKILL =
  process.env.WECHAT_SEARCH_SKILL ||
  'C:/Users/1/.workbuddy/skills/wechat-article-search/scripts/search_wechat.js';

export const sources = [
  {
    id: 'baidu',
    platform: '百度',
    name: '百度热搜（实时榜）',
    url: 'https://top.baidu.com/api/board?platform=wise&tab=realtime',
    parse(res) {
      if (!res.ok) return { items: [] };
      const j = safeJson(res.text);
      // 注意：cards[0].content 外层还包了一层 {content:[...]}
      const list = j?.data?.cards?.[0]?.content?.[0]?.content ?? [];
      return {
        // 百度实时榜不返回热度值，只有排名 index → 用排名换算成热度分
        items: list.map((x) => ({
          title: x.word || x.query,
          heat: x.isTop ? 10000 : Math.max(0, 1000 - (Number(x.index) || 0) * 10),
          url: x.url || `https://www.baidu.com/s?wd=${encodeURIComponent(x.word || '')}`,
        })),
        note: '无原生热度值，heat 由排名换算',
      };
    },
  },
  {
    id: 'bilibili',
    platform: 'B站',
    name: 'B站全站排行榜',
    url: 'https://api.bilibili.com/x/web-interface/ranking/v2?rid=0&type=all',
    parse(res) {
      if (!res.ok) return { items: [] };
      const j = safeJson(res.text);
      const list = j?.data?.list ?? [];
      return {
        items: list.map((x) => ({
          title: x.title,
          heat: Number(x?.stat?.view) || 0,
          url: x.short_link_v2 || `https://www.bilibili.com/video/${x.bvid}`,
        })),
      };
    },
  },
  // ✂️ 已移除：微博（HTTP 403 风控）、知乎（HTTP 401 需登录）—— 用户决策，风控源一律不接
  {
    id: 'toutiao',
    platform: '头条',
    name: '今日头条热榜',
    url: 'https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc',
    parse(res) {
      if (!res.ok) return { items: [] };
      const j = safeJson(res.text);
      const list = j?.data ?? [];
      return {
        items: list.map((x) => ({
          title: x.Title,
          heat: Number(x.HotValue) || 0,
          url: x.Url,
        })),
      };
    },
  },
  {
    id: 'douyin',
    platform: '抖音',
    name: '抖音热搜榜（历史 web 接口）',
    url: 'https://www.iesdouyin.com/web/api/v2/hotsearch/billboard/word/',
    parse(res) {
      if (!res.ok) return { items: [] };
      const j = safeJson(res.text);
      const list = j?.word_list ?? j?.data?.word_list ?? [];
      return {
        items: list.map((x) => ({
          title: x.word,
          heat: Number(x.hot_value) || 0,
          url: `https://www.douyin.com/hot/${x.sentence_id || ''}`,
        })),
      };
    },
  },
  {
    id: 'thepaper',
    platform: '澎湃',
    name: '澎湃新闻热榜（侧栏接口）',
    url: 'https://cache.thepaper.cn/contentapi/wwwIndex/rightSidebar',
    parse(res) {
      if (!res.ok) return { items: [] };
      const j = safeJson(res.text);
      const list = j?.data?.hotNews ?? [];
      return {
        items: list.map((x) => ({
          title: x.name,
          heat: (Number(x.praiseTimes) || 0) + (Number(x.interactionNum) || 0),
          url: x.link || `https://www.thepaper.cn/newsDetail_forward_${x.contId}`,
        })),
        note: list.length ? '热度=点赞+互动' : '接口可达但热榜结构未命中',
      };
    },
  },
  {
    id: 'aihot_hot',
    platform: 'AIHOT',
    name: 'AI 热点榜（skill 通道 · aihot）',
    url: 'https://aihot.virxact.com/api/v1/hot-topics',
    parse(res) {
      if (!res.ok) return { items: [] };
      const j = safeJson(res.text);
      const list = j?.items ?? [];
      return {
        // signalCount = 跨平台信号数，是真实热度值，可直接归一
        items: list.map((x) => ({
          title: x.title,
          heat: Number(x.signalCount) || Number(x.sourceCount) || 0,
          url: x?.links?.aihot || '',
          extra: { rank: x.rank, sourceCount: x.sourceCount },
        })),
        note: '热度=signalCount（信号数），含 rank 排名',
      };
    },
  },
  {
    id: 'aihot_items',
    platform: 'AIHOT',
    name: 'AI 精选资讯流（skill 通道 · aihot）',
    url: 'https://aihot.virxact.com/api/v1/items?mode=selected&window=24h&limit=50',
    parse(res) {
      if (!res.ok) return { items: [] };
      const j = safeJson(res.text);
      const list = j?.items ?? [];
      return {
        items: list.map((x) => ({
          title: x.title,
          heat: Number(x.score) || 0,
          url: x?.links?.aihot || x?.links?.original || '',
          summary: x.summary || '',
        })),
        note: '含 summary 摘要 + category 分类，score 为策展分',
      };
    },
  },
  {
    id: 'wechat_mp',
    platform: '微信',
    name: '公众号文章检索（skill 通道 · 搜狗微信）',
    url: `skill:${WECHAT_SKILL}`,
    // 关键词驱动：微信无公开热榜，只能按关键词检索，定位为「补搜通道」而非自动采集源
    async fetch() {
      const r = await runNode(WECHAT_SKILL, ['AI', '-n', '10']);
      const start = r.out.indexOf('{');
      const text = start >= 0 ? r.out.slice(start) : '';
      return {
        ok: text.includes('"articles"'),
        status: text.includes('"articles"') ? 200 : 500,
        text,
        latencyMs: r.latencyMs,
        error: text ? '' : (r.err || r.out).slice(0, 120),
      };
    },
    parse(res) {
      if (!res.ok) return { items: [] };
      const j = safeJson(res.text);
      const list = j?.articles ?? [];
      return {
        // 无热度值：按检索顺序递减赋分，仅供排序参考
        items: list.map((x, i) => ({
          title: x.title,
          heat: Math.max(0, 100 - i * 5),
          url: x.url || '',
          summary: (x.summary || '').slice(0, 80),
          extra: { source: x.source, datetime: x.datetime },
        })),
        note: '无原生热度值（heat 为序值）；链接为搜狗中转，需 -r 解析真实地址',
      };
    },
  },
];
