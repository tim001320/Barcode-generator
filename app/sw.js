/* 条码工坊 Service Worker —— 全量离线缓存 + 核心文件优先更新 */
/* v17：会员状态直接显示剩余时间，激活框去掉多余说明 */
const CACHE_NAME = 'barcode-studio-v17';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/style.css',
  './js/qrcode.min.js',
  './js/JsBarcode.all.min.js',
  './js/zxing.min.js',
  './js/jsqr.min.js',
  './js/bwip-js.min.js',
  './js/jszip.min.js',
  './js/app.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-192.png',
  './icons/icon-maskable-512.png'
];

/* 这些文件每次都先取服务端最新版本，取不到（离线）才用缓存，
   保证重新生成/重新安装后不会继续显示旧版界面。 */
const CORE_FILES = [
  './', './index.html', './manifest.webmanifest',
  './css/style.css', './js/app.js', './sw.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/* 允许页面在发现新版本后立刻要求跳过等待 */
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

function isCore(url) {
  const p = url.pathname.replace(/\\/g, '/');
  return CORE_FILES.some((f) => {
    const name = f.replace(/^\.\//, '');
    if (name === '' || name === '/') return p.endsWith('/');
    return p.endsWith('/' + name) || p === '/' + name;
  });
}

function offlineFallback(req) {
  if (req.mode === 'navigate') return caches.match('./index.html');
  return new Response('', { status: 504, statusText: 'Offline' });
}

function putInCache(req, response) {
  if (!response || !response.ok) return response;
  const copy = response.clone();
  caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
  return response;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (isCore(url)) {
    event.respondWith(
      fetch(req)
        .then((res) => putInCache(req, res))
        .catch(() => caches.match(req).then((cached) => cached || offlineFallback(req)))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req)
        .then((res) => putInCache(req, res))
        .catch(() => offlineFallback(req));
    })
  );
});
