// Sentinela Web SDK mínimo: telemetría anónima, limitada y sin datos de formularios.
(() => {
  'use strict';
  if (window.__sentinelaClientLoaded || navigator.doNotTrack === '1') return;
  window.__sentinelaClientLoaded = true;

  const SESSION_KEY = 'sentinela_session_v1';
  let sessionId = '';
  try {
    const cookieSession = document.cookie.split(';')
      .map(value => value.trim())
      .find(value => value.startsWith('sentinela_session='))?.slice('sentinela_session='.length) || '';
    const storedSession = sessionStorage.getItem(SESSION_KEY) || '';
    sessionId = /^[0-9a-f-]{36}$/i.test(cookieSession) ? cookieSession : storedSession;
    if (!/^[0-9a-f-]{36}$/i.test(sessionId)) sessionId = crypto.randomUUID();
    sessionStorage.setItem(SESSION_KEY, sessionId);
  } catch { return; }

  const params = new URLSearchParams(location.search);
  const rawStore = params.get('tienda') || '';
  const initialStore = /^[a-zA-Z0-9_-]{1,80}$/.test(rawStore) ? rawStore : null;
  function currentStore() {
    const candidate = initialStore || window.AdminApp?.tiendaActual || null;
    return typeof candidate === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(candidate) ? candidate : null;
  }
  const lastSentByContext = new Map();

  // La sesión del navegador solo sirve para correlación; no autentica al visitante.
  // Se adjunta únicamente a llamadas same-origin /api y nunca contiene datos personales.
  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input, init = {}) => {
    try {
      const targetUrl = new URL(typeof input === 'string' ? input : input.url, location.href);
      if (targetUrl.origin === location.origin && targetUrl.pathname.startsWith('/api/')) {
        const headers = new Headers(init.headers || (input instanceof Request ? input.headers : undefined));
        headers.set('X-Sentinela-Session', sessionId);
        init = { ...init, headers };
      }
    } catch {}
    return nativeFetch(input, init);
  };


  function send(event, extra = {}) {
    const now = Date.now();
    const priorityEvent = event === 'checkout_error' || event === 'order_submitted';
    const contextKey = [event, location.pathname, extra.category || '', extra.productId || ''].join(':');
    const previous = lastSentByContext.get(contextKey) || 0;
    if (!priorityEvent && now - previous < 350) return;
    lastSentByContext.set(contextKey, now);
    if (lastSentByContext.size > 120) {
      for (const [key, timestamp] of lastSentByContext) {
        if (now - timestamp > 60000) lastSentByContext.delete(key);
      }
    }
    const payload = {
      event,
      sessionId,
      route: location.pathname.slice(0, 100),
      store: currentStore(),
      category: typeof extra.category === 'string' ? extra.category.slice(0, 60) : null,
      productId: extra.productId == null ? null : String(extra.productId).slice(0, 40),
      errorCode: typeof extra.errorCode === 'string' && /^[A-Z0-9_]{1,48}$/.test(extra.errorCode) ? extra.errorCode : null,
      httpStatus: Number.isInteger(extra.httpStatus) && extra.httpStatus >= 400 && extra.httpStatus <= 599 ? extra.httpStatus : null
    };
    try {
      const headers = { 'Content-Type': 'application/json' };
      // En el panel central, la telemetría se atribuye solo si el servidor
      // valida la sesión. El token nunca se incluye en el cuerpo ni en logs.
      try {
        const adminToken = localStorage.getItem('superadminToken');
        if (adminToken) headers.Authorization = 'Bearer ' + adminToken;
      } catch {}
      fetch('/api/sentinela/event', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        keepalive: true,
        credentials: 'same-origin'
      }).catch(() => {});
    } catch {}
  }

  window.SentinelaClient = Object.freeze({
    track(event, extra = {}) {
      if (['checkout_error', 'admin_page_view', 'admin_section_view', 'owner_page_view', 'owner_section_view'].includes(event)) send(event, extra);
    }
  });

  function cleanValue(value) {
    return String(value || '').trim().replace(/[<>\u0000-\u001F\u007F]/g, '').slice(0, 60);
  }

  const isCentralAdmin = /^\/admin(?:\/|$)/.test(location.pathname);
  const isOwnerPanel = /^\/admin-cliente(?:\/|$)/.test(location.pathname);
  const initialPageEvent = isCentralAdmin ? 'admin_page_view' : (isOwnerPanel ? 'owner_page_view' : 'page_view');
  window.addEventListener('DOMContentLoaded', () => send(initialPageEvent), { once: true });
  if (document.readyState !== 'loading') send(initialPageEvent);

  document.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const adminNav = target.closest('.nav-item');
    if (adminNav) {
      const label = cleanValue(adminNav.textContent || adminNav.getAttribute('aria-label') || 'sección administrativa');
      send(isOwnerPanel ? 'owner_section_view' : 'admin_section_view', { category: label });
      return;
    }

    const categoryEl = target.closest('[data-category], .category-pill, .category-chip, .category-btn, [data-filter-category]');
    if (categoryEl) {
      const category = cleanValue(categoryEl.getAttribute('data-category') || categoryEl.getAttribute('data-filter-category') || categoryEl.textContent);
      if (category) send('category_view', { category });
      return;
    }

    const productEl = target.closest('[data-product-id], .product-card, .product-item, .product-card-link');
    if (productEl) {
      const productId = productEl.getAttribute('data-product-id') || productEl.dataset?.id || null;
      send('product_view', { productId });
      return;
    }

    const cartEl = target.closest('[data-action="cart"], #cartBtn, #cartButton, .cart-toggle, .open-cart');
    if (cartEl) { send('cart_open'); return; }

    const text = cleanValue(target.closest('button, a')?.textContent || '').toLowerCase();
    if (/(finalizar pedido|confirmar pedido|enviar pedido|realizar pedido)/.test(text)) send('order_start');
  }, true);

  document.addEventListener('shown.bs.modal', event => {
    const id = String(event.target?.id || '').toLowerCase();
    if (id.includes('producto') || id.includes('product') || id.includes('detalle')) send('product_modal');
  });

  document.addEventListener('submit', event => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    const signature = (form.id + ' ' + form.className + ' ' + (form.getAttribute('action') || '')).toLowerCase();
    if (/(pedido|order|checkout|compra)/.test(signature)) send('order_submitted');
  }, true);

  let lastNavigationUrl = location.pathname + location.search + location.hash;
  function trackHistoryNavigation() {
    const nextUrl = location.pathname + location.search + location.hash;
    if (nextUrl === lastNavigationUrl) return;
    lastNavigationUrl = nextUrl;
    send('page_view');
  }
  for (const method of ['pushState', 'replaceState']) {
    const original = history[method].bind(history);
    history[method] = (...args) => {
      const result = original(...args);
      trackHistoryNavigation();
      return result;
    };
  }
  window.addEventListener('popstate', trackHistoryNavigation);
  window.addEventListener('hashchange', trackHistoryNavigation);
})();
