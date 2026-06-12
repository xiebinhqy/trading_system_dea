// Service Worker - 静态资源缓存
// 策略: Cache-First for static assets, Network-First for API
const CACHE_NAME = 'encrypted-notes-v1';
const STATIC_ASSETS = [
  '/modern/css/tailwind.css',
  '/modern/css/app.css',
  '/modern/css/global.css',
  '/modern/js/app.js',
  '/modern/js/auto-lock.js',
  '/modern/js/components.js',
  '/modern/js/login.js',
  '/modern/js/restore-dialog.js',
  '/modern/js/version-history.js',
  '/shared/crypto/index.js',
  '/shared/crypto/key.js',
  '/shared/crypto/aes.js',
  '/shared/api/index.js',
  '/shared/api/note.api.js',
  '/shared/api/user.api.js',
  '/shared/api/settings.api.js',
];

// 安装: 预缓存静态资源
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_ASSETS).catch((err) => {
        console.warn('SW: Some assets failed to cache:', err);
      });
    })
  );
  self.skipWaiting();
});

// 激活: 清理旧缓存
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      );
    })
  );
  self.clients.claim();
});

// 请求拦截: 静态资源走缓存, API走网络
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // API 请求: Network-First (数据必须最新)
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/notes') ||
      url.pathname.startsWith('/note') || url.pathname.startsWith('/category') ||
      url.pathname.startsWith('/categories') || url.pathname.startsWith('/share')) {
    event.respondWith(
      fetch(event.request).catch(() => caches.match(event.request))
    );
    return;
  }

  // 第三方资源: Cache-First (CDN稳定)
  if (url.hostname !== location.hostname) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        return cached || fetch(event.request).then((response) => {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          return response;
        });
      })
    );
    return;
  }

  // 本地静态资源: Cache-First (版本化部署)
  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((response) => {
        if (response.ok) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return response;
      });
    })
  );
});