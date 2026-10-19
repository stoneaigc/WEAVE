// 探针公共工具：统一 HTTP 行为，模拟真实采集场景（串行、单 UA、带超时）
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

/**
 * 发起一次请求，不重试（要看真实失败率）
 * @returns {Promise<{ok:boolean,status:number,latencyMs:number,text:string,error?:string}>}
 */
export async function get(url, { timeout = 10000, headers = {} } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  const start = Date.now();
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': UA,
        Accept: 'application/json, text/plain, text/html, */*',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        ...headers,
      },
      signal: ctrl.signal,
      redirect: 'follow',
    });
    const text = await res.text();
    return { ok: res.ok, status: res.status, latencyMs: Date.now() - start, text };
  } catch (e) {
    return {
      ok: false,
      status: 0,
      latencyMs: Date.now() - start,
      text: '',
      error: e.name === 'AbortError' ? 'timeout' : String(e.message || e),
    };
  } finally {
    clearTimeout(timer);
  }
}

export function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** 只取标题/热度/链接，不碰正文，符合合规口径 */
export function norm(items) {
  return (items || [])
    .filter((x) => x && x.title)
    .map((x) => ({
      title: String(x.title).trim().slice(0, 60),
      heat: Number(x.heat) || 0,
      url: x.url ? String(x.url).slice(0, 120) : '',
    }));
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
