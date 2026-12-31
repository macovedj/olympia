const CACHE_NAME = 'olympia-pwa-v9';
const APP_SHELL = [
  '/',
  '/manifest.webmanifest',
  '/olympia.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .catch(() => {})
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

function shouldBypass(url) {
  return (
    url.pathname === '/health' ||
    url.pathname === '/rtc-config' ||
    url.pathname.startsWith('/push/') ||
    url.pathname.startsWith('/spotify/') ||
    url.pathname.startsWith('/lastfm/') ||
    url.pathname.startsWith('/room/') ||
    url.pathname.startsWith('/@vite/') ||
    url.pathname.startsWith('/@fs/') ||
    url.pathname.startsWith('/@react-refresh') ||
    url.pathname.startsWith('/src/') ||
    url.pathname.startsWith('/node_modules/')
  );
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin || shouldBypass(url)) return;

  // Navigation requests: network-first, fall back to cached app shell when offline.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/', copy)).catch(() => {});
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match('/');
          return cached || Response.error();
        }),
    );
    return;
  }

  // Immutable Vite-hashed bundles: cache-first.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
            }
            return response;
          }),
      ),
    );
    return;
  }

  // Other static files (icons, manifest, svg): network-first with cache fallback.
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request);
        return cached || Response.error();
      }),
  );
});

self.addEventListener('message', (event) => {
  if (!event.data) return;
  if (event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  } else if (event.data.type === 'GET_VERSION' && event.ports && event.ports[0]) {
    event.ports[0].postMessage({ version: CACHE_NAME });
  }
});

self.addEventListener('push', (event) => {
  let data = {
    title: 'Olympia Academy',
    body: 'New activity in your room.',
    url: '/',
    tag: '',
    roomId: '',
    force: false,
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        data = { ...data, ...parsed };
      }
    } catch {
      try {
        const text = event.data.text();
        if (text) data.body = text;
      } catch {
        // ignore
      }
    }
  }

  event.waitUntil(
    (async () => {
      const windowClients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });

      if (!data.force && data.roomId) {
        const viewingSameRoom = windowClients.some((client) => {
          if (!client.focused || client.visibilityState !== 'visible') return false;
          try {
            const clientUrl = new URL(client.url);
            return (
              clientUrl.searchParams.get('room') === data.roomId &&
              clientUrl.hash === '#in'
            );
          } catch {
            return false;
          }
        });
        if (viewingSameRoom) return;
      }

      const uniqueTag = data.tag || `olympia-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const isCall = data.kind === 'call' || uniqueTag.startsWith('call-');
      let shown = false;
      let showError = '';
      try {
        const notifOpts = {
          body: data.body,
          icon: '/icons/icon-192.png',
          badge: '/icons/icon-192.png',
          tag: uniqueTag,
          renotify: isCall,
          requireInteraction: isCall,
          silent: false,
          vibrate: isCall
            ? [650, 150, 650, 150, 650, 250, 650, 150, 650]
            : [140, 80, 140],
          data: {
            url: data.url || '/',
            kind: data.kind || '',
            callId: data.callId || '',
            roomId: data.roomId || '',
          },
        };
        if (isCall) {
          notifOpts.actions = [
            { action: 'answer', title: 'Answer' },
            { action: 'decline', title: 'Decline' },
          ];
        }
        await self.registration.showNotification(data.title, notifOpts);
        shown = true;
      } catch (err) {
        showError = err && err.message ? String(err.message) : 'showNotification failed';
      }

      for (const client of windowClients) {
        try {
          client.postMessage({
            type: 'olympia-push',
            shown,
            error: showError,
            swVersion: CACHE_NAME,
            ...data,
          });
        } catch {
          // ignore
        }
      }
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const notifData = event.notification.data || {};
  if (event.action === 'decline') {
    if (notifData.roomId && notifData.callId) {
      event.waitUntil(
        fetch(`/room/${encodeURIComponent(notifData.roomId)}/call/decline`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ callId: notifData.callId }),
        }).catch(() => {}),
      );
    }
    return;
  }
  const targetPath = notifData.url || '/';
  const targetUrlObj = new URL(targetPath, self.location.origin);
  if (event.action === 'answer' && notifData.callId) {
    targetUrlObj.searchParams.set('autoAccept', '1');
  }
  const targetUrl = targetUrlObj.href;

  event.waitUntil(
    (async () => {
      const windowClients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });

      for (const client of windowClients) {
        if (client.url === targetUrl && 'focus' in client) {
          await client.focus();
          return;
        }
      }

      for (const client of windowClients) {
        if ('navigate' in client && 'focus' in client) {
          try {
            await client.navigate(targetUrl);
            await client.focus();
            return;
          } catch {
            // fall through to openWindow
          }
        }
      }

      if (self.clients.openWindow) {
        await self.clients.openWindow(targetUrl);
      }
    })(),
  );
});
