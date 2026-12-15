// Service Worker exclusivo del panel Admin del propietario.
// Comparte las funciones de notificaciones y recursos comunes, pero gestiona
// explícitamente la navegación del panel para cumplir el ciclo PWA de Chrome.
importScripts('/sw.js');

self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.method !== 'GET' || request.mode !== 'navigate') return;

    const url = new URL(request.url);
    if (url.origin !== self.location.origin || url.pathname !== '/admin-cliente') return;

    // El panel contiene información privada: siempre consultar el servidor.
    // No guardar HTML de administración en caché ni servirlo sin conexión.
    event.respondWith(fetch(request, { cache: 'no-store' }));
});
