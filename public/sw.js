// ============================================================
// Service Worker Tienda-FG
// Actualización inmediata y caché solo como respaldo offline.
// Nunca sirve HTML ni respuestas API desde caché.
// ============================================================

const CACHE_NAME = 'tienda-fg-v38';
const SHELL_ASSETS = [
    '/manifest-admin.json',
    '/css/admin.css',
    '/js/admin/api.js',
    '/js/admin/ui.js',
    '/js/admin/notifications.js',
    '/js/sentinela-3d.js?v=20261212-brain-scale-10',
    '/js/sentinela-client.js?v=20261211-request-trace-4'
];

self.addEventListener('install', (event) => {
    self.skipWaiting();
    event.waitUntil((async () => {
        const cache = await caches.open(CACHE_NAME);
        await Promise.allSettled(SHELL_ASSETS.map(async (url) => {
            try {
                const response = await fetch(url, { cache: 'no-cache' });
                if (response.ok) await cache.put(url, response);
            } catch (_) { /* La precarga no debe bloquear la instalación. */ }
        }));
    })());
});

self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        // Solo administrar cachés que pertenecen a Tienda FG. No borrar cachés
        // de otras aplicaciones alojadas bajo el mismo origen.
        await Promise.all(keys.filter((key) => key.startsWith('tienda-fg-') && key !== CACHE_NAME).map((key) => caches.delete(key)));
        await self.clients.claim();
    })());
});

self.addEventListener('message', (event) => {
    if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.method !== 'GET') return;

    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return;

    // Datos dinámicos y documentos: siempre red, nunca caché.
    const acceptsHtml = request.headers.get('accept')?.includes('text/html');
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/manifest') || acceptsHtml || url.pathname === '/sw.js') {
        event.respondWith(fetch(request, { cache: 'no-store' }));
        return;
    }

    // JavaScript y CSS de la aplicación: red primero para no mostrar diseños
    // antiguos después de un despliegue. La caché solo es respaldo sin conexión.
    const isAppAsset = /\.(?:js|css)$/i.test(url.pathname);
    if (isAppAsset) {
        event.respondWith((async () => {
            try {
                const fresh = await fetch(request, { cache: 'no-store' });
                if (fresh.ok && fresh.type === 'basic') {
                    const cache = await caches.open(CACHE_NAME);
                    await cache.put(request, fresh.clone());
                }
                return fresh;
            } catch (error) {
                const cached = await caches.match(request);
                if (cached) return cached;
                throw error;
            }
        })());
        return;
    }

    // Otros recursos estáticos: caché inmediata con actualización en segundo plano.
    const refresh = fetch(request, { cache: 'no-cache' }).then(async response => {
        if (response.ok && response.type === 'basic') {
            const cache = await caches.open(CACHE_NAME);
            await cache.put(request, response.clone());
        }
        return response;
    });
    event.waitUntil(refresh.then(() => undefined).catch(() => {}));
    event.respondWith((async () => (await caches.match(request)) || refresh)());
});

self.addEventListener('push', (event) => {
    let payload = {};
    try {
        payload = event.data ? event.data.json() : {};
    } catch (_) {
        payload = { title: 'Tienda-FG', body: event.data ? event.data.text() : 'Nueva notificación' };
    }

    const title = payload.title || 'Tienda-FG';
    const options = {
        body: payload.body || 'Tienes una nueva notificación',
        icon: payload.icon || '/img/icon-192.png',
        badge: payload.badge || '/img/icon-72.png',
        tag: payload.tag || `tienda-fg-${payload.tienda || 'admin'}`,
        renotify: true,
        requireInteraction: false,
        data: {
            url: payload.url || '/admin',
            tienda: payload.tienda || null,
            contacto_nombre: payload.contacto_nombre || null,
            extra: payload.extra || null,
            ts: Date.now()
        },
        vibrate: [120, 60, 120],
        actions: payload.actions || []
    };
    event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const data = event.notification.data || {};
    let targetUrl = data.url || '/admin';
    if (!data.url && data.tienda) targetUrl = `/admin-cliente?tienda=${encodeURIComponent(data.tienda)}`;
    // Las notificaciones no pueden dirigir al navegador a otro origen.
    let safeTarget;
    try {
        safeTarget = new URL(targetUrl, self.location.origin);
    } catch (_) {
        safeTarget = new URL('/admin', self.location.origin);
    }
    if (safeTarget.origin !== self.location.origin) {
        safeTarget = new URL('/admin', self.location.origin);
    }
    const urlToOpen = safeTarget.href;

    event.waitUntil((async () => {
        const allClients = await clients.matchAll({ type: 'window', includeUncontrolled: true });
        const target = new URL(urlToOpen);
        for (const client of allClients) {
            if (client.url === urlToOpen && 'focus' in client) return client.focus();
        }
        for (const client of allClients) {
            const current = new URL(client.url);
            const samePanel = current.origin === target.origin && current.pathname === target.pathname;
            if (samePanel && (current.pathname === '/admin' || current.pathname === '/admin-cliente') && 'focus' in client) {
                return client.focus();
            }
        }
        for (const client of allClients) {
            if ((client.url.includes('/admin-cliente') || client.url.includes('/admin')) && 'focus' in client) {
                try {
                    if ('navigate' in client) await client.navigate(urlToOpen);
                    return client.focus();
                } catch (_) { /* Continuar con el siguiente cliente. */ }
            }
        }
        if (clients.openWindow) return clients.openWindow(urlToOpen);
    })());
});
