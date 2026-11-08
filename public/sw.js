const CACHE_PREFIX = 'evidence-organizer-';
const CACHE_VERSION = 'v0.2.2';
const CACHE_NAME = CACHE_PREFIX + CACHE_VERSION;
const PRECACHE_ASSETS = [/* __PRECACHE_MANIFEST__ */];

const DEFAULT_FALLBACK_ASSETS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

function getDedupedPrecacheList() {
  const merged = new Set([...DEFAULT_FALLBACK_ASSETS, ...PRECACHE_ASSETS]);
  return Array.from(merged);
}

const PRECACHE_SET = new Set(getDedupedPrecacheList());

/**
 * 严格收敛同源 GET 缓存范围（排除开发期源码与非静态资源路径）
 */
function shouldCacheSameOriginAsset(pathname) {
  const cleanPath = (pathname || '').trim();
  if (!cleanPath.startsWith('/')) {
    return false;
  }

  if (
    cleanPath.startsWith('/@') ||
    cleanPath.startsWith('/src/') ||
    cleanPath.startsWith('/node_modules/') ||
    cleanPath.includes('__vite') ||
    cleanPath.endsWith('.map') ||
    cleanPath.endsWith('.ts') ||
    cleanPath.endsWith('.tsx')
  ) {
    return false;
  }

  if (
    cleanPath === '/' ||
    cleanPath === '/index.html' ||
    cleanPath === '/manifest.webmanifest' ||
    cleanPath.startsWith('/assets/') ||
    cleanPath.startsWith('/icons/') ||
    PRECACHE_SET.has(cleanPath)
  ) {
    return true;
  }

  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(getDedupedPrecacheList());
    })
  );
  self.skipWaiting();
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((cacheNames) =>
        Promise.all(
          cacheNames.map((name) => {
            // 修复 2：仅删除以 'evidence-organizer-' 开头且不等于当前 CACHE_NAME 的旧版本缓存桶，保留同源其他应用缓存
            if (name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME) {
              return caches.delete(name);
            }
            return Promise.resolve(false);
          })
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // 仅拦截同源 GET 请求
  if (request.method !== 'GET') {
    return;
  }

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (url.origin !== self.location.origin) {
    return;
  }

  // 修复 3：非白名单内的同源请求直接走浏览器原生网络请求，绝不写入 Cache Storage
  if (request.mode !== 'navigate' && !shouldCacheSameOriginAsset(url.pathname)) {
    return;
  }

  // Network-First with Cache Fallback（优先尝试网络获取最新并更新缓存，断网离线时立即回退返回 Cache 中的资源，导航请求离线兜底返回 /index.html）
  event.respondWith(
    fetch(request)
      .then((networkResponse) => {
        if (
          networkResponse &&
          networkResponse.status === 200 &&
          networkResponse.type === 'basic' &&
          shouldCacheSameOriginAsset(url.pathname)
        ) {
          const cloned = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(request, cloned);
          });
        }
        return networkResponse;
      })
      .catch(async () => {
        const cachedResponse = await caches.match(request);
        if (cachedResponse) {
          return cachedResponse;
        }
        if (request.mode === 'navigate') {
          const fallbackHtml =
            (await caches.match('/index.html')) || (await caches.match('/'));
          if (fallbackHtml) {
            return fallbackHtml;
          }
        }
        throw new Error('Offline and no cached asset available for: ' + request.url);
      })
  );
});
