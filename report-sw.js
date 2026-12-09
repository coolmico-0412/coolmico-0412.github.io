/* ══════════════════════════════════════════
   REPORT Service Worker  v1.2.0
   HTML               → Network First（4.5 秒逾時回退快取）
   同源 js/json/圖片   → Stale-While-Revalidate（shop-images.js 等更新後，下次開啟即生效）
   Firebase SDK       → Cache First（版本號在 URL 內，內容不會變）
   Google Fonts       → CSS: SWR／字型檔: Cache First
   Firebase RTDB/Auth → 不攔截，交給瀏覽器直連

   ★ v1.2.0 修正：
   1. caches.match() 會搜尋「整個來源」所有快取，可能撈到 pos-* / shop-*
      的同網址舊檔。改成只在自己的快取 open(name).match()，真正做到隔離。
   2. 不再攔截 Firebase RTDB：原本 10 秒逾時會中斷 long-polling，
      且每個一次性的 poll 網址都被寫入快取，快取無限成長並可能回傳過期資料。
   3. 同源 js/json 原本是 Cache First（永遠不更新，除非改版號）。
      shop-images.js 更新後 REPORT 會一直用舊版。改為 SWR。
   4. cache.put 原本沒有 waitUntil，SW 可能在寫入完成前被終止。
   5. 非 GET 請求直接 return，不再 respondWith(fetch())。
   ══════════════════════════════════════════ */
const VER          = 'report-v1.2.0';
const CACHE_PREFIX = 'report-';
const STATIC_CACHE = `${CACHE_PREFIX}static-${VER}`;
const FONT_CACHE   = `${CACHE_PREFIX}fonts-${VER}`;
const KEEP         = [STATIC_CACHE, FONT_CACHE];
const PRECACHE     = ['./REPORT.html', './report-manifest.json'];

/* 跨來源 no-cors 請求會得到 opaque 回應（ok 恆為 false），這裡仍視為可快取 */
const cacheable = r => !!r && (r.ok || r.type === 'opaque');

/* ── Install ── */
self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(STATIC_CACHE)
      .then(c => c.addAll(PRECACHE))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

/* ── Activate：只清除自己的舊快取 ── */
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(k => k.startsWith(CACHE_PREFIX) && !KEEP.includes(k))
            .map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

/* ── Fetch ── */
self.addEventListener('fetch', e => {
  const { request } = e;
  if (request.method !== 'GET') return;                       // 不攔截

  const url     = new URL(request.url);
  const host    = url.hostname;
  const isFonts = host === 'fonts.googleapis.com';

  // Firebase RTDB / Auth / Installations 等：完全不攔截
  if (!isFonts && /(firebasedatabase\.app|firebaseio\.com|googleapis\.com)$/.test(host)) return;

  if (host === 'www.gstatic.com') {
    if (url.pathname.startsWith('/firebasejs/')) e.respondWith(cacheFirst(e, STATIC_CACHE));
    return;
  }
  if (isFonts)                   { e.respondWith(staleWhileRevalidate(e, FONT_CACHE)); return; }
  if (host === 'fonts.gstatic.com') { e.respondWith(cacheFirst(e, FONT_CACHE));        return; }
  if (url.origin !== location.origin) return;                 // 其他跨來源：不攔截

  if (request.mode === 'navigate' || url.pathname.endsWith('.html')) {
    e.respondWith(networkFirstHTML(e));
    return;
  }
  e.respondWith(staleWhileRevalidate(e, STATIC_CACHE));
});

/* ── Cache First ── */
async function cacheFirst(e, name) {
  const cache = await caches.open(name);
  const hit   = await cache.match(e.request);
  if (hit) return hit;
  try {
    const res = await fetch(e.request);
    if (cacheable(res)) e.waitUntil(cache.put(e.request, res.clone()).catch(() => {}));
    return res;
  } catch { return Response.error(); }
}

/* ── Stale While Revalidate ── */
async function staleWhileRevalidate(e, name) {
  const cache = await caches.open(name);
  const hit   = await cache.match(e.request);
  const net   = fetch(e.request)
    .then(async res => {
      if (cacheable(res)) await cache.put(e.request, res.clone()).catch(() => {});
      return res;
    })
    .catch(() => null);
  if (hit) { e.waitUntil(net); return hit; }
  return (await net) || Response.error();
}

/* ── Network First for HTML（含離線 fallback）── */
async function networkFirstHTML(e, timeout = 4500) {
  const { request } = e;
  const cache = await caches.open(STATIC_CACHE);
  try {
    const ctrl = new AbortController();
    const t    = setTimeout(() => ctrl.abort(), timeout);
    let res;
    try { res = await fetch(request, { signal: ctrl.signal }); }
    finally { clearTimeout(t); }
    if (res.ok) e.waitUntil(cache.put(request, res.clone()).catch(() => {}));
    return res;
  } catch {
    return (await cache.match(request, { ignoreSearch: true }))
        || (await cache.match('./REPORT.html'))
        || offlinePage();
  }
}

function offlinePage() {
  return new Response(
    `<!DOCTYPE html><html lang="zh-TW"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>離線中 - REPORT</title>
<style>body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;
justify-content:center;gap:16px;background:#f1f5f9;font-family:sans-serif;text-align:center;padding:20px}
h2{color:#1e3a8a;margin:0}p{color:#64748b;font-size:14px;margin:0}
button{padding:12px 28px;border:none;border-radius:50px;background:#1e3a8a;color:#fff;font-size:15px;cursor:pointer}</style>
</head><body><div style="font-size:52px">📵</div><h2>離線中</h2><p>請連接網路後重試</p>
<button onclick="location.reload()">重試</button></body></html>`,
    { status: 503, headers: { 'Content-Type': 'text/html;charset=utf-8' } }
  );
}

/* ── Message ── */
self.addEventListener('message', e => {
  if (e.data?.type === 'SKIP_WAITING') self.skipWaiting();
});
