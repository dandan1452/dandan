const CACHE_PREFIX = 'evidence-organizer-';
const CACHE_VERSION = 'v0.3.3';
const CACHE_NAME = `${CACHE_PREFIX}${CACHE_VERSION}`;

const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/icon-192.svg',
  '/icons/icon-512.svg',
];

/**
 * 判断某个路径是否属于 Vite 开发环境内部路径或源码模块路径
 * 开发模式下（/src/*, /@vite/*, /node_modules/* 等）不应写入长期离线缓存
 */
function isDevOrInternalPath(pathname) {
  return (
    pathname.startsWith('/src/') ||
    pathname.startsWith('/@') ||
    pathname.startsWith('/node_modules/') ||
    pathname.includes('__vite')
  );
}

/**
 * 判断某个 pathname 是否允许在运行时写入 Service Worker 缓存
 * 仅缓存构建后的静态资源（/assets/*、/icons/*、/manifest.webmanifest 等）
 */
function shouldCacheAssetPath(pathname) {
  if (!pathname || isDevOrInternalPath(pathname)) {
    return false;
  }
  return (
    pathname === '/' ||
    pathname === '/index.html' ||
    pathname === '/manifest.webmanifest' ||
    pathname.startsWith('/assets/') ||
    pathname.startsWith('/icons/') ||
    pathname.endsWith('.js') ||
    pathname.endsWith('.css') ||
    pathname.endsWith('.svg') ||
    pathname.endsWith('.png') ||
    pathname.endsWith('.ico') ||
    pathname.endsWith('.woff2')
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          // 仅清理以 CACHE_PREFIX ('evidence-organizer-') 开头且不等于当前版本 CACHE_NAME 的旧缓存桶
          // 严禁误删同源下其他应用或组件的缓存
          keys
            .filter(
              (key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME
            )
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') {
    return;
  }

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  // 开发环境源码路径（/src/*, /@vite/*, /node_modules/*）直接走网络，不拦截入缓存
  if (isDevOrInternalPath(url.pathname)) {
    return;
  }

  // 页面导航请求：网络优先，离线回退至缓存的 /index.html
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.status === 200) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put('/index.html', copy);
            });
          }
          return response;
        })
        .catch(async () => {
          const cachedIndex = await caches.match('/index.html');
          if (cachedIndex) return cachedIndex;
          const cachedRoot = await caches.match('/');
          return (
            cachedRoot ||
            new Response('Offline - 本地离线页面暂未就绪，请联网刷新一次后即可永久离线使用。', {
              status: 503,
              headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            })
          );
        })
    );
    return;
  }

  // 构建静态资源（JS / CSS / SVG / 图标 / manifest）：缓存优先 + 后台更新 (Stale-While-Revalidate)
  event.respondWith(
    caches.match(request).then((cachedResponse) => {
      const networkFetch = fetch(request)
        .then((networkResponse) => {
          if (
            networkResponse &&
            networkResponse.status === 200 &&
            networkResponse.type === 'basic' &&
            shouldCacheAssetPath(url.pathname)
          ) {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(request, copy);
            });
          }
          return networkResponse;
        })
        .catch(() => cachedResponse);

      return cachedResponse || networkFetch;
    })
  );
});
