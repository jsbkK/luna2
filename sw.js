/**
 * Service Worker —— luna-v1（子站 luna.baizhou.xin）
 *
 * 策略（与主站 gamezone-v14 同源）：
 *  - /_astro/*、/covers/*、favicon、og-cover 等不可变静态资源：Cache-First
 *  - HTML 导航请求：Network-First + 1.5s 超时回退缓存，后台 waitUntil 续刷
 *  - 绝不对 HTML 导航用 Cache-First（发文后必须能拿到新页面）
 *
 * 背景：GitHub Pages 国内访问 TTFB 约 1s 且线路不稳；SW 只优化回访与资源命中，
 * 首访 TTFB 受架构限制，需国内 CDN 回源才能治本。
 */

const VERSION = 'luna-v2';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((n) => n !== VERSION)
          .map((n) => caches.delete(n))
      );
      await self.clients.claim();
      if (self.registration.navigationPreload) {
        await self.registration.navigationPreload.enable();
      }
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const isAsset =
    url.pathname.startsWith('/_astro/') ||
    url.pathname.startsWith('/covers/') ||
    url.pathname.startsWith('/fonts/') ||
    url.pathname === '/favicon.png' ||
    url.pathname === '/favicon.svg' ||
    url.pathname === '/og-cover.jpg' ||
    url.pathname === '/robots.txt';

  const isDoc =
    request.mode === 'navigate' ||
    url.pathname.endsWith('.html') ||
    url.pathname.endsWith('.json');

  if (isAsset && !isDoc) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(VERSION);
        const hit = await cache.match(request);
        if (hit) return hit;
        // v2（2026-12-16）：GitHub Pages 国内线路偶发丢连接，抓取失败退避重试 3 次
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const res = await fetch(request);
            if (res.ok) {
              cache.put(request, res.clone());
              return res;
            }
            if (res.status === 404 || res.status === 410) return res;
          } catch (err) {
            /* 网络错误，继续重试 */
          }
          if (attempt < 2) await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
        }
        return hit || Response.error();
      })()
    );
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(VERSION);
        const cached = await cache.match(request);

        const update = (async () => {
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              const pre = attempt === 0 && event.preloadResponse ? await event.preloadResponse : null;
              const res = pre || (await fetch(request));
              if (res && res.ok) await cache.put(request, res.clone());
              if (res) return res;
            } catch (err) {
              /* 网络错误，再试一次 */
            }
            await new Promise((r) => setTimeout(r, 600));
          }
          return null;
        })();
        // waitUntil 必须在事件分发期同步挂上，否则后台写入会被打断，缓存永不更新
        event.waitUntil(update);

        if (!cached) {
          const res = await update;
          return res || Response.error();
        }

        const TIMEOUT = 1500;
        const winner = await Promise.race([
          update,
          new Promise((r) => setTimeout(() => r('timeout'), TIMEOUT)),
        ]);
        if (winner && winner !== 'timeout') return winner;
        return cached;
      })()
    );
  }
});
