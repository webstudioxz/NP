(() => {
  'use strict';

  const instances = new WeakMap();
  let leafletPromise = null;
  const LEAFLET_VERSION = '1.9.4';
  const LEAFLET_CSS = 'https://cdn.jsdelivr.net/npm/leaflet@' + LEAFLET_VERSION + '/dist/leaflet.css';
  const LEAFLET_JS = 'https://cdn.jsdelivr.net/npm/leaflet@' + LEAFLET_VERSION + '/dist/leaflet.js';

  function loadStyles() {
    if (document.querySelector('link[data-np-leaflet]')) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = LEAFLET_CSS;
    link.dataset.npLeaflet = 'true';
    document.head.appendChild(link);
  }

  function loadLeaflet() {
    if (window.L) return Promise.resolve(window.L);
    if (leafletPromise) return leafletPromise;
    leafletPromise = new Promise((resolve, reject) => {
      loadStyles();
      const script = document.createElement('script');
      script.src = LEAFLET_JS;
      script.async = true;
      script.onload = () => window.L ? resolve(window.L) : reject(new Error('No se pudo iniciar el mapa.'));
      script.onerror = () => {
        leafletPromise = null;
        reject(new Error('No se pudo cargar el mapa. Comprueba tu conexión.'));
      };
      document.head.appendChild(script);
    });
    return leafletPromise;
  }

  function addMapStyles() {
    if (document.getElementById('npCourierMapStyles')) return;
    const style = document.createElement('style');
    style.id = 'npCourierMapStyles';
    style.textContent = `
      .np-courier-map-canvas{width:100%;height:260px;min-height:220px;border:1px solid #d7e5ef;border-radius:15px;overflow:hidden;background:#eaf2f7;box-shadow:0 12px 28px rgba(12,45,72,.12);isolation:isolate}
      .np-courier-map-canvas .leaflet-control-attribution{font-size:9px}
      .np-courier-map-canvas .leaflet-control-zoom a{color:#123b58}
      .np-courier-map-canvas .np-courier-route{stroke-dasharray:10 12;animation:npCourierRouteFlow 1.15s linear infinite}
      .np-courier-map-canvas .np-courier-start{fill:#16a36a;stroke:#fff;stroke-width:3}
      .np-courier-map-canvas .np-courier-marker-shell{background:transparent;border:0}
      .np-courier-map-canvas .np-courier-vehicle{position:relative;width:48px;height:48px;display:grid;place-items:center;filter:drop-shadow(0 5px 5px rgba(4,35,58,.35));animation:npCourierVehicleFloat 1.8s ease-in-out infinite}
      .np-courier-map-canvas .np-courier-vehicle:before{content:"";position:absolute;inset:3px;border-radius:50%;background:rgba(2,132,199,.16);box-shadow:0 0 0 5px rgba(2,132,199,.08);animation:npCourierVehiclePulse 1.8s ease-out infinite}
      .np-courier-map-canvas .np-courier-vehicle svg{position:relative;width:39px;height:39px;transform:rotate(var(--np-bearing,0deg));transform-origin:50% 50%}
      @keyframes npCourierRouteFlow{to{stroke-dashoffset:-44}}
      @keyframes npCourierVehicleFloat{0%,100%{translate:0 0}50%{translate:0 -3px}}
      @keyframes npCourierVehiclePulse{0%{scale:.82;opacity:.8}100%{scale:1.4;opacity:0}}
      @media(max-width:575px){.np-courier-map-canvas{height:230px;min-height:210px}}
      @media(prefers-reduced-motion:reduce){.np-courier-map-canvas .np-courier-route,.np-courier-map-canvas .np-courier-vehicle,.np-courier-map-canvas .np-courier-vehicle:before{animation:none}}
    `;
    document.head.appendChild(style);
  }

  function validPoints(points) {
    return (Array.isArray(points) ? points : []).map(point => {
      const lat = Number(Array.isArray(point) ? point[0] : point?.latitude ?? point?.latitud);
      const lon = Number(Array.isArray(point) ? point[1] : point?.longitude ?? point?.longitud);
      return Number.isFinite(lat) && lat >= -90 && lat <= 90 && Number.isFinite(lon) && lon >= -180 && lon <= 180
        ? [lat, lon] : null;
    }).filter(Boolean).slice(-120);
  }

  function getBearing(points) {
    if (points.length < 2) return 0;
    const previous = points[points.length - 2];
    const current = points[points.length - 1];
    const y = Math.sin((current[1] - previous[1]) * Math.PI / 180) * Math.cos(current[0] * Math.PI / 180);
    const x = Math.cos(previous[0] * Math.PI / 180) * Math.sin(current[0] * Math.PI / 180) -
      Math.sin(previous[0] * Math.PI / 180) * Math.cos(current[0] * Math.PI / 180) *
      Math.cos((current[1] - previous[1]) * Math.PI / 180);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }

  function vehicleIcon(L, bearing) {
    const html = '<div class="np-courier-vehicle" role="img" aria-label="Mensajero en movimiento" style="--np-bearing:' + (bearing - 90) + 'deg">' +
      '<svg viewBox="0 0 48 48" role="img" aria-hidden="true"><path d="M7 17.5A4.5 4.5 0 0 1 11.5 13h17a4.5 4.5 0 0 1 4.5 4.5V20h5.2a4 4 0 0 1 3.2 1.6l3.1 4.1c.4.5.6 1.1.6 1.8v6A3.5 3.5 0 0 1 41.6 37H7a4 4 0 0 1-4-4V21.5a4 4 0 0 1 4-4Z" fill="#087fbd" stroke="#fff" stroke-width="2"/><path d="M9 17.5A2.5 2.5 0 0 1 11.5 15h16a2.5 2.5 0 0 1 2.5 2.5V20H9Z" fill="#dff4ff"/><path d="M33 23h5.2l3.1 4.1H33Z" fill="#eaf7ff"/><path d="M7 25h25v7H7Z" fill="#075985"/><circle cx="13" cy="36" r="5" fill="#123b58" stroke="#fff" stroke-width="2"/><circle cx="36" cy="36" r="5" fill="#123b58" stroke="#fff" stroke-width="2"/><circle cx="13" cy="36" r="1.7" fill="#dcebf7"/><circle cx="36" cy="36" r="1.7" fill="#dcebf7"/><path d="M5 25h3v5H5z" fill="#fef3c7"/></svg></div>';
    return L.divIcon({ className: 'np-courier-marker-shell', html, iconSize: [48, 48], iconAnchor: [24, 24] });
  }

  async function update(container, rawPoints, options = {}) {
    if (!container) return false;
    const points = validPoints(rawPoints);
    if (!points.length) return false;
    const L = await loadLeaflet();
    addMapStyles();

    let state = instances.get(container);
    if (!state) {
      const map = L.map(container, { zoomControl: true, scrollWheelZoom: false, tap: true, preferCanvas: true });
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>'
      }).addTo(map);
      state = { map, route: null, marker: null, start: null, initialized: false };
      instances.set(container, state);
    }

    if (points.length > 1) {
      if (!state.route) state.route = L.polyline(points, { color: '#0284c7', weight: 6, opacity: .9, lineCap: 'round', lineJoin: 'round', className: 'np-courier-route' }).addTo(state.map);
      else state.route.setLatLngs(points);
    }

    const first = points[0];
    const latest = points[points.length - 1];
    if (!state.start && points.length > 1) {
      state.start = L.circleMarker(first, { radius: 7, color: '#fff', weight: 3, fillColor: '#16a36a', fillOpacity: 1 }).addTo(state.map);
    } else if (state.start) state.start.setLatLng(first);

    const bearing = getBearing(points);
    if (!state.marker) {
      state.marker = L.marker(latest, { icon: vehicleIcon(L, bearing), zIndexOffset: 1000, keyboard: false }).addTo(state.map);
    } else {
      const previous = state.lastPoint || latest;
      state.marker.setIcon(vehicleIcon(L, bearing));
      const startedAt = performance.now();
      const duration = 1400;
      const animate = now => {
        const progress = Math.min(1, (now - startedAt) / duration);
        const eased = 1 - Math.pow(1 - progress, 3);
        state.marker.setLatLng([
          previous[0] + (latest[0] - previous[0]) * eased,
          previous[1] + (latest[1] - previous[1]) * eased
        ]);
        if (progress < 1) window.requestAnimationFrame(animate);
      };
      window.requestAnimationFrame(animate);
    }
    state.lastPoint = latest;

    if (!state.initialized) {
      if (points.length > 1) state.map.fitBounds(state.route.getBounds().pad(.22), { maxZoom: 16 });
      else state.map.setView(latest, 16);
      state.initialized = true;
    } else if (options.follow !== false && !state.map.getBounds().pad(-.2).contains(latest)) {
      state.map.panTo(latest, { animate: true, duration: .7 });
    }
    window.requestAnimationFrame(() => state.map.invalidateSize());
    return true;
  }

  function destroy(container) {
    const state = container && instances.get(container);
    if (!state) return;
    state.map.remove();
    instances.delete(container);
  }

  window.NPCourierMap = Object.freeze({ update, destroy });
})();
