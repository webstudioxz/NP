// Service Worker exclusivo del Admin Central.
// Tiene ámbito /admin y nunca comparte el control de la tienda pública.
// El panel contiene información privada: todas las solicitudes van a la red.
self.addEventListener('install', (event) => {
    event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
    event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.method !== 'GET') return;
    const url = new URL(request.url);
    if (url.origin !== self.location.origin || !url.pathname.startsWith('/admin')) return;
    event.respondWith(fetch(request, { cache: 'no-store' }));
});
