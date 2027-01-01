// ============================================================
// Service Worker Tienda-FG
// Navegación y consultas públicas con respaldo offline de solo lectura.
// Nunca almacena operaciones POST/PUT/PATCH/DELETE ni datos privados.
// ============================================================

const CACHE_NAME = 'tienda-fg-v50';
const STORE_ASSET_CACHE_NAME = 'tienda-fg-store-assets-v1';
const SHELL_ASSETS = [
    '/css/store.css?v=20261224-plans-layout-root-8',
    '/css/agent-chat.css?v=20261210-storefront-agent-1',
    '/js/store/utils.js?v=20261205-1',
    '/js/store/api.js?v=20261210-catalog-fresh-1',
    '/js/store/cart.js?v=20261205-2',
    '/js/store/ui.js?v=20261215-store-install-recovery-2',
    '/js/store/app.js?v=20270101-courier-tracking-1',
    '/js/courier-map.js?v=20270101-courier-map-1',
    '/js/store/offline-mode.js?v=20261214-offline-1',
    '/js/store/agent-chat.js?v=20261210-storefront-agent-1',
    '/js/sentinela-client.js?v=20261211-request-trace-4',
    '/js/sentinela-3d.js?v=20261212-brain-scale-10'
];

self.addEventListener('install', (event) => {
    self.skipWaiting();
    event.waitUntil((async () => {
        const cache = await caches.open(CACHE_NAME);
        await Promise.allSettled(SHELL_ASSETS.map(async (url) => {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 8000);
            try {
                const response = await fetch(url, {
                    cache: 'no-cache',
                    signal: controller.signal
                });
                if (response.ok) await cache.put(url, response);
            } catch (_) {
                // Un recurso lento o inaccesible no debe bloquear la instalación PWA.
            } finally {
                clearTimeout(timeoutId);
            }
        }));
    })());
});

self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        // Solo administrar cachés que pertenecen a Tienda FG. No borrar cachés
        // de otras aplicaciones alojadas bajo el mismo origen.
        await Promise.all(keys.filter((key) => key.startsWith('tienda-fg-') && ![CACHE_NAME, STORE_ASSET_CACHE_NAME].includes(key)).map((key) => caches.delete(key)));

        // El panel central es privado y siempre debe venir del servidor.
        // Eliminar únicamente sus entradas antiguas; conservar el resto del
        // almacenamiento offline de la tienda y sus recursos.
        await Promise.all(keys.filter((key) => key.startsWith('tienda-fg-')).map(async (key) => {
            const cache = await caches.open(key);
            const requests = await cache.keys();
            await Promise.all(requests.filter((request) => {
                const url = new URL(request.url);
                return url.origin === self.location.origin &&
                    (url.pathname === '/admin' || url.pathname === '/admin/');
            }).map((request) => cache.delete(request)));
        }));
        await self.clients.claim();
    })());
});

self.addEventListener('message', (event) => {
    if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

function isPublicStoreApi(url) {
    if (url.pathname === '/api/tiendas/info') return true;
    if (/^\/api\/tiendas\/[a-zA-Z0-9_-]{1,80}(?:\/config)?$/.test(url.pathname)) return true;
    if (['/api/productos', '/api/categorias', '/api/product-ratings'].includes(url.pathname)) {
        return /^[a-zA-Z0-9_-]{1,80}$/.test(url.searchParams.get('tienda') || '');
    }
    return false;
}

function publicApiCacheKey(url) {
    const keyUrl = new URL(url.origin + url.pathname);
    if (url.searchParams.has('tienda')) keyUrl.searchParams.set('tienda', url.searchParams.get('tienda'));
    return new Request(keyUrl.href, { method: 'GET', headers: { Accept: 'application/json' } });
}

async function networkFirstPublicApi(request, url) {
    const cache = await caches.open(CACHE_NAME);
    const key = publicApiCacheKey(url);
    try {
        const response = await fetch(request, { cache: 'no-store' });
        if (response.ok && response.headers.get('content-type')?.includes('application/json')) {
            await cache.put(key, response.clone());
        }
        return response;
    } catch (error) {
        const saved = await cache.match(key);
        if (saved) return saved;
        throw error;
    }
}

async function networkFirstStorePage(request) {
    try {
        const response = await fetch(request, { cache: 'no-store' });
        if (response.ok && response.headers.get('content-type')?.includes('text/html')) {
            const cache = await caches.open(CACHE_NAME);
            await cache.put(request, response.clone());
        }
        return response;
    } catch (error) {
        const saved = await caches.match(request);
        if (saved) return saved;
        return new Response(
            '<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sin conexión</title><body style="font:16px system-ui;padding:32px;color:#0c2d48"><h1>Sin conexión</h1><p>Conecta el teléfono a Internet y abre la tienda al menos una vez para guardar su contenido y poder consultarlo sin conexión.</p></body></html>',
            { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        );
    }
}

async function cacheExternalStoreAsset(request, clientId) {
    const client = clientId ? await self.clients.get(clientId) : null;
    if (!client) return fetch(request);
    const pageUrl = new URL(client.url);
    if (pageUrl.origin !== self.location.origin || pageUrl.pathname !== '/' ||
        !/^[a-zA-Z0-9_-]{1,80}$/.test(pageUrl.searchParams.get('tienda') || '')) return fetch(request);
    const cache = await caches.open(STORE_ASSET_CACHE_NAME);
    try {
        const response = await fetch(request);
        if (response.ok || response.type === 'opaque') await cache.put(request, response.clone());
        return response;
    } catch (error) {
        const saved = await cache.match(request);
        if (saved) return saved;
        throw error;
    }
}

self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.method !== 'GET') return;

    const url = new URL(request.url);

    // Ambos paneles administrativos contienen información privada y deben
    // cargarse siempre desde el servidor, nunca desde la caché offline.
    // El panel del propietario tiene un SW dedicado; el central usa este SW.
    if (url.origin === self.location.origin && request.mode === 'navigate' &&
        (url.pathname === '/admin' || url.pathname === '/admin/' ||
         url.pathname === '/admin-cliente' || url.pathname.startsWith('/admin-cliente/'))) {
        event.respondWith(fetch(request, { cache: 'no-store' }));
        return;
    }

    if (url.origin !== self.location.origin) {
        if (['image', 'style', 'script', 'font'].includes(request.destination)) event.respondWith(cacheExternalStoreAsset(request, event.clientId));
        return;
    }

    // La portada institucional y el selector de planes no pertenecen a una tienda.
    // Nunca servirlos desde la caché de una PWA de tienda ni guardar HTML genérico.
    if (request.mode === 'navigate' &&
        ((url.pathname === '/' && !url.searchParams.has('tienda')) ||
         url.pathname === '/planes' || url.pathname === '/index.html')) {
        event.respondWith(fetch(request, { cache: 'no-store' }));
        return;
    }

    // Solo se guarda el HTML de la tienda pública ya visitada, por URL de tienda.
    if (request.mode === 'navigate' && url.pathname === '/' &&
        /^[a-zA-Z0-9_-]{1,80}$/.test(url.searchParams.get('tienda') || '')) {
        event.respondWith(networkFirstStorePage(request));
        return;
    }

    // Respaldo de lectura exclusivamente para datos públicos del escaparate.
    // Disponibilidad, reservas, pedidos, sesiones y rutas privadas nunca se cachean.
    if (url.pathname.startsWith('/api/')) {
        if (isPublicStoreApi(url)) event.respondWith(networkFirstPublicApi(request, url));
        else event.respondWith(fetch(request, { cache: 'no-store' }));
        return;
    }

    if (url.pathname.startsWith('/manifest') || url.pathname === '/sw.js' || url.pathname === '/sw-admin.js') {
        event.respondWith(fetch(request, { cache: 'no-store' }));
        return;
    }

    // JavaScript y CSS: red primero; caché como respaldo sin conexión.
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

    // Otros recursos estáticos del mismo origen: caché inmediata con actualización.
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
        tag: payload.tag || (payload.orderId ? `tienda-fg-order-${payload.orderId}` : `tienda-fg-${payload.tienda || 'admin'}`),
        renotify: true,
        requireInteraction: false,
        data: {
            url: payload.url || '/admin',
            tienda: payload.tienda || null,
            orderId: Number.isSafeInteger(Number(payload.orderId)) ? Number(payload.orderId) : null,
            status: typeof payload.status === 'string' ? payload.status.slice(0, 24) : null,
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
            const sameStore = current.origin === target.origin && current.pathname === '/' && target.pathname === '/' &&
                current.searchParams.get('tienda') && current.searchParams.get('tienda') === target.searchParams.get('tienda');
            if (samePanel && (current.pathname === '/admin' || current.pathname === '/admin-cliente') && 'focus' in client) {
                return client.focus();
            }
            if (sameStore && 'focus' in client) {
                try { if ('navigate' in client) await client.navigate(urlToOpen); } catch (_) { /* Mantener la pestaña abierta. */ }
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
