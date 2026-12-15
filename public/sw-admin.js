// Service Worker autónomo del panel privado del propietario.
// No importa ni comparte el Service Worker de la tienda pública.
// No almacena HTML, datos privados ni respuestas de API.

self.addEventListener('install', (event) => {
    event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
    event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.method !== 'GET' || request.mode !== 'navigate') return;

    const url = new URL(request.url);
    if (url.origin !== self.location.origin || url.pathname !== '/admin-cliente') return;

    // El panel contiene información privada: siempre consultar el servidor.
    event.respondWith(fetch(request, { cache: 'no-store' }));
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
