/* Joneer ERP Production-Safe Service Worker (PWA + Web Push VAPID + Safe Caching) */
const STATIC_CACHE = 'factory-erp-static-v2';
const PRECACHE_URLS = ['/icons/icon-192.png', '/icons/icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .catch(() => undefined)
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== STATIC_CACHE)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Only handle same-origin GET requests; never interfere with POST/PUT/PATCH/DELETE or cross-origin requests.
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never cache version.json — always fetch fresh from network with cache bypass for instant update detection.
  if (url.pathname === '/version.json') {
    event.respondWith(fetch(request, { cache: 'no-store' }));
    return;
  }

  // Always fetch API calls and manifest fresh from network (NEVER cache /api/* responses so live ERP data is never stale).
  if (url.pathname.startsWith('/api/') || url.pathname === '/manifest.webmanifest') {
    event.respondWith(fetch(request));
    return;
  }

  // SPA navigation requests: network-first with cached fallback when offline.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone();
            caches.open(STATIC_CACHE).then((cache) => cache.put('/index.html', copy)).catch(() => undefined);
          }
          return response;
        })
        .catch(() => caches.match('/index.html').then((cached) => cached || Response.error()))
    );
    return;
  }

  // Static build assets & icons: stale-while-revalidate for fast repeat loads.
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const networkFetch = fetch(request)
          .then((response) => {
            if (response && response.ok && response.type === 'basic') {
              const copy = response.clone();
              caches.open(STATIC_CACHE).then((cache) => cache.put(request, copy)).catch(() => undefined);
            }
            return response;
          })
          .catch(() => cached || Response.error());

        return cached || networkFetch;
      })
    );
    return;
  }

  // Default: safe network-first pass-through.
  event.respondWith(
    fetch(request).catch(() => caches.match(request).then((cached) => cached || Response.error()))
  );
});

/* ---------------------------------------------------------------------------
 * Real Web Push (VAPID) Notification Display & Click Routing
 * ------------------------------------------------------------------------- */
self.addEventListener('push', (event) => {
  let payload = {
    title: 'Joneer ERP',
    body: 'لديك إشعار جديد في نظام إدارة المصنع',
    url: '/',
    tag: undefined,
    category: 'task',
    requireInteraction: false
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = {
          title: String(parsed.title || payload.title),
          body: String(parsed.body || payload.body),
          url: String(parsed.url || '/'),
          tag: parsed.tag ? String(parsed.tag) : undefined,
          category: String(parsed.category || 'task'),
          requireInteraction: Boolean(parsed.requireInteraction)
        };
      }
    } catch {
      try {
        const text = event.data.text();
        if (text) payload.body = text;
      } catch {
        // fallback to default payload
      }
    }
  }

  const options = {
    body: payload.body,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    dir: 'rtl',
    lang: 'ar',
    tag: payload.tag,
    renotify: Boolean(payload.tag),
    requireInteraction: Boolean(payload.requireInteraction),
    vibrate: payload.category === 'buzz' ? [260, 120, 260, 120, 360] : [180, 80, 180],
    data: {
      url: payload.url || '/',
      category: payload.category || 'task',
      tag: payload.tag || null
    }
  };

  event.waitUntil(self.registration.showNotification(payload.title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = (event.notification && event.notification.data) || {};
  const targetUrl = String(data.url || '/');
  const fullTargetUrl = new URL(targetUrl, self.location.origin).href;

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((windowClients) => {
        for (const client of windowClients) {
          try {
            const clientOrigin = new URL(client.url).origin;
            if (clientOrigin === self.location.origin && 'focus' in client) {
              return client.focus().then(() => {
                client.postMessage({
                  type: 'JONEER_NOTIFICATION_CLICK',
                  url: targetUrl,
                  category: data.category || 'task',
                  tag: data.tag || null
                });
              });
            }
          } catch {
            // continue checking other clients
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(fullTargetUrl);
        }
        return undefined;
      })
  );
});
