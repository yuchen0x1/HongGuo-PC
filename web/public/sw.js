/*
 * 红果短剧网页版 Service Worker（生产构建注册；开发模式不注册）
 * 职责范围：
 *  - 安装时缓存应用外壳（index、manifest、图标），不预缓存 hashed assets（名字在构建后才确定）；
 *  - 导航请求：network-first，离线回退缓存的 index.html；
 *  - 同源 `assets/` 静态资源：cache-first + 回源后写入缓存；
 *  - 明确不缓存：`/api/` 请求、非 GET 请求、跨域请求，以及媒体/字体等其它同源请求（直接走网络）。
 */

const CACHE_PREFIX = 'hongguo-web-shell-';
const CACHE_VERSION = 'v1';
const CACHE_NAME = CACHE_PREFIX + CACHE_VERSION;
const SCOPE_URL = self.registration ? self.registration.scope : self.location.href;
const INDEX_URL = new URL('./index.html', SCOPE_URL).href;
const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
];

function isCacheableShellPath(relativePath) {
  if (relativePath === '' || relativePath === 'index.html' || relativePath === 'manifest.webmanifest') return true;
  if (relativePath === 'icons/icon-192.png' || relativePath === 'icons/icon-512.png' || relativePath === 'icons/icon-maskable-512.png') return true;
  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  // 只处理同源请求；跨域（内容源、海报 CDN、上游媒体）交给浏览器默认行为。
  if (url.origin !== self.location.origin) return;
  // 绝不缓存 API（同步/搜索/取源等响应可能含会话或签名地址）。
  if (url.pathname === '/api' || url.pathname.includes('/api/')) return;

  const scopePath = new URL(SCOPE_URL).pathname;
  const relativePath = url.pathname.startsWith(scopePath) ? url.pathname.slice(scopePath.length) : url.pathname.replace(/^\//, '');

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(INDEX_URL, copy)).catch(() => {});
          }
          return response;
        })
        .catch(() =>
          caches.match(INDEX_URL).then((cached) => cached || caches.match(new URL('./', SCOPE_URL).href)).then((cached) =>
            cached ||
            new Response('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>离线</title></head><body><p>当前处于离线状态，且应用外壳尚未缓存。请联网后刷新页面。</p></body></html>', {
              status: 503,
              headers: { 'Content-Type': 'text/html; charset=utf-8' },
            }),
          ),
        ),
    );
    return;
  }

  const isAsset = relativePath.startsWith('assets/');
  if (!isAsset && !isCacheableShellPath(relativePath)) return;

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response && response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
      });
    }),
  );
});
