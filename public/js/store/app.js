// ============================================================
// public/js/store/app.js — COMPLETO v3
// ============================================================

window.StoreApp = {
    products: [], categorias: [], currentCategory: 'todos', currentStore: '', productRatings: {},
    storeConfig: null, storeInfo: null, serverOnline: false,
    isBookingMode: false, selectedTime: null, currentProductName: '', selectedFecha: '',
    tiendaPausada: false, pausadaInfo: null, motivoNoDisponible: null, storeListLoadFailed: false, storeReadOnly: false, promotedStores: [],

    // ============================================================
    // INIT
    // ============================================================
    async init() {
        // Evita que un bloqueo de scroll residual de una capa anterior impida
        // desplazarse al entrar; conserva el bloqueo si hay un modal intencionalmente abierto.
        const activeBlockingLayer = document.querySelector('.fullscreen-overlay.active, .product-modal.active, #sideMenu.mostrar, #cartPanel.mostrar');
        if (!activeBlockingLayer) document.body.style.removeProperty('overflow');
        this.currentStore = new URLSearchParams(window.location.search).get('tienda') || '';
        if (this.currentStore) StoreUI.initBookingInstall();
        let lastStore = '';
        try {
            lastStore = localStorage.getItem('tienda-fg_last_store') || '';
            if (lastStore && lastStore !== this.currentStore) {
                localStorage.removeItem(`tienda-fg_products_${lastStore}`);
                localStorage.removeItem(`tienda-fg_cart_${lastStore}`);
            }
            if (this.currentStore) localStorage.setItem('tienda-fg_last_store', this.currentStore);
        } catch (storageError) {
            console.warn('[StoreApp] El almacenamiento local no está disponible; se continuará sin caché.', storageError);
        }

        StoreAPI.init(this.currentStore);
        try { Cart.init(this.currentStore); }
        catch (error) { console.error('[StoreApp] No se pudo inicializar el carrito; la tienda continuará sin bloquear el catálogo.', error); }
        this.setupEventListeners();
        this.updateNotificationBadge();
        const tiendasMenuTask = this.loadTiendasMenu().catch(error => {
            this.storeListLoadFailed = true;
            console.error('[StoreApp] Error secundario al cargar el menú de tiendas:', error);
        });
        if (!this.currentStore) await tiendasMenuTask;

        if (!this.currentStore) { document.documentElement.classList.remove('store-loading'); this.showEmptyProducts(this.storeListLoadFailed ? 'No se pudo cargar la tienda. Comprueba tu conexión e inténtalo nuevamente.' : 'No hay tiendas disponibles'); return; }

        const initialProductsTask = StoreAPI.getProductos(this.currentStore).then(data => ({ data }), error => ({ error }));
        await this.updateUIForStore();
        if (this.tiendaPausada || this.motivoNoDisponible) { document.documentElement.classList.remove('store-loading'); return; }

        // En visitas repetidas, pintar el último catálogo guardado mientras
        // llega la versión actualizada del servidor.
        try {
            if (localStorage.getItem(`tienda-fg_products_${this.currentStore}`)) this.loadCachedProducts();
        } catch (storageError) {
            console.warn('[StoreApp] No se pudo consultar la caché previa del catálogo.', storageError);
        }
        await this.cargarDatosIniciales(initialProductsTask);
        try { StoreUI.updateCartUI(); }
        catch (error) { console.error('[StoreApp] El carrito no pudo actualizarse; se mantiene visible el catálogo.', error); }
        document.getElementById('dynamicContent')?.setAttribute('aria-busy', 'false');
        document.documentElement.classList.remove('store-loading');
    },

    setupEventListeners() {
        document.getElementById('menuToggle')?.addEventListener('click', () => this.toggleMenu());
        document.getElementById('profileToggleBottom')?.addEventListener('click', () => this.abrirMiPerfil());
        document.getElementById('profileToggleDesktop')?.addEventListener('click', () => this.abrirMiPerfil());
        document.getElementById('closeMenu')?.addEventListener('click', () => this.toggleMenu(false));
        document.getElementById('profileToggleBottom')?.setAttribute('aria-label', 'Abrir mi perfil');
        document.getElementById('profileToggleDesktop')?.setAttribute('aria-label', 'Abrir mi perfil');
        document.getElementById('overlay')?.addEventListener('click', () => { this.toggleMenu(false); this.toggleCart(false); });
        document.getElementById('cartBtn')?.addEventListener('click', () => this.toggleCart());
        document.getElementById('cartBtnDesktop')?.addEventListener('click', () => this.toggleCart());
        document.getElementById('closeCart')?.addEventListener('click', () => this.toggleCart(false));
        this.setupCurrencyDropdown();
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') { this.closeProductModal(); this.toggleMenu(false); this.toggleCart(false); }
        });
        document.getElementById('productModal')?.addEventListener('click', (e) => {
            if (e.target.id === 'productModal') this.closeProductModal();
        });
    },

    setupCurrencyDropdown() {
        const btn = document.getElementById('currencyBtn');
        const menu = document.getElementById('currencyMenu');
        const dropdown = document.getElementById('currencyDropdown');
        if (!btn || !menu) return;
        btn.addEventListener('click', (e) => { e.stopPropagation(); const isOpen = !menu.classList.contains('active'); dropdown?.classList.toggle('open', isOpen); menu.classList.toggle('active', isOpen); btn.setAttribute('aria-expanded', String(isOpen)); menu.setAttribute('aria-hidden', String(!isOpen)); if (isOpen) menu.focus(); });
        document.querySelectorAll('.currency-option').forEach(opt => {
            opt.addEventListener('click', () => {
                document.querySelectorAll('.currency-option').forEach(o => o.classList.remove('active'));
                opt.classList.add('active');
                StoreUI.currentCurrency = opt.dataset.currency;
                const txt = document.getElementById('selectedCurrencyText');
                if (txt) txt.textContent = StoreUI.currentCurrency;
                dropdown?.classList.remove('open');
                menu.classList.remove('active');
                btn.setAttribute('aria-expanded', 'false');
                menu.setAttribute('aria-hidden', 'true');
                btn.focus();
                this.renderContent();
                StoreUI.updateCartUI();
            });
        });
        const closeCurrencyModal = () => { dropdown?.classList.remove('open'); menu.classList.remove('active'); btn.setAttribute('aria-expanded', 'false'); menu.setAttribute('aria-hidden', 'true'); };
        document.getElementById('currencyClose')?.addEventListener('click', closeCurrencyModal);
        document.addEventListener('click', (event) => {
            if (!dropdown?.contains(event.target)) closeCurrencyModal();
        });
        document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && menu.classList.contains('active')) { closeCurrencyModal(); btn.focus(); } });
    },

    async cargarDatosIniciales(productsTask = StoreAPI.getProductos(this.currentStore).then(data => ({ data }), error => ({ error }))) {
        // El catálogo es el contenido principal: mostrarlo en cuanto llega, sin
        // bloquearlo por tasas globales o valoraciones secundarias.
        try {
            const productResult = await productsTask;
            if (productResult?.error) throw productResult.error;
            const prods = productResult && Object.prototype.hasOwnProperty.call(productResult, 'data') ? productResult.data : productResult;
            this.products = Array.isArray(prods) ? prods : [];
            try {
                localStorage.setItem(`tienda-fg_products_${this.currentStore}`, JSON.stringify(this.products));
            } catch (storageError) {
                console.warn('[StoreApp] No se pudo guardar la caché de productos; se mostrarán los datos recibidos.', storageError);
            }
            const productosVisibles = this.isBookingMode
                ? this.products.filter(p => p.disponible === true || p.disponible === 'true')
                : this.products;
            this.categorias = [...new Set(productosVisibles.map(p => p.categoria || 'otros'))];
            StoreUI.renderCategorias(this.categorias);
            this.serverOnline = true;
            this.renderContent();
        } catch (error) {
            this.serverOnline = false;
            console.error('[StoreApp] Falló la carga remota del catálogo:', error);
            try { this.loadCachedProducts(); }
            catch (cacheError) {
                console.error('[StoreApp] También falló el renderizado de la caché local:', cacheError);
                this.products = [];
                this.categorias = [];
                this.showEmptyProducts('No se pudo mostrar el catálogo. Recarga la página.');
            }
            return;
        }

        // Estas peticiones no forman parte de la ruta crítica. Se aplican en
        // segundo plano y actualizan precios/estrellas sin ocultar los productos.
        Promise.all([
            StoreAPI.getConfig(),
            StoreAPI.getProductRatings(this.currentStore).catch(() => ({}))
        ]).then(([conf, ratings]) => {
            this.productRatings = ratings && typeof ratings === 'object' && !Array.isArray(ratings) ? ratings : {};
            if (conf?.tasas) {
                const usdRate = Number(conf.tasas.USD);
                const eurRate = Number(conf.tasas.EUR);
                if (Number.isFinite(usdRate) && usdRate > 0) StoreUI.exchangeRates.USD = 1 / usdRate;
                if (Number.isFinite(eurRate) && eurRate > 0) StoreUI.exchangeRates.EUR = 1 / eurRate;
            }
            if (this.storeConfig?.tasas) {
                const usdRate = Number(this.storeConfig.tasas.USD);
                const eurRate = Number(this.storeConfig.tasas.EUR);
                if (Number.isFinite(usdRate) && usdRate > 0) StoreUI.exchangeRates.USD = 1 / usdRate;
                if (Number.isFinite(eurRate) && eurRate > 0) StoreUI.exchangeRates.EUR = 1 / eurRate;
            }
            // Refrescar solo datos variables: reconstruir todas las tarjetas
            // reiniciaba carruseles y provocaba trabajo de layout durante el scroll.
            StoreUI.refreshProductCardData();
            try { StoreUI.updateCartUI(); } catch (error) {}
        }).catch(error => console.warn('[StoreApp] Datos secundarios no disponibles:', error));
    },

    loadCachedProducts() {
        let cached = null;
        try {
            cached = localStorage.getItem(`tienda-fg_products_${this.currentStore}`);
        } catch (storageError) {
            console.warn('[StoreApp] No se pudo leer la caché local de productos.', storageError);
        }
        if (!cached) {
            this.showEmptyProducts();
            return;
        }
        try {
            const parsed = JSON.parse(cached);
            if (!Array.isArray(parsed)) throw new Error('La caché de productos no es una lista válida');
            this.products = parsed;
            const productosVisibles = this.isBookingMode
                ? this.products.filter(p => p.disponible === true || p.disponible === 'true')
                : this.products;
            this.categorias = [...new Set(productosVisibles.map(p => p.categoria || 'otros'))];
            StoreUI.renderCategorias(this.categorias);
            this.renderContent();
        } catch (error) {
            console.warn('[StoreApp] La caché de productos está dañada.', error);
            this.showEmptyProducts();
        }
    },

    renderContent() {
        if (this.tiendaPausada || this.motivoNoDisponible) return;
        StoreUI.renderContent(this.products, this.categorias, this.currentCategory);
        StoreUI.animateProductEntries?.();
    },

    async loadPromotedStores() {
        if (this.promotedStores.length) return this.promotedStores;
        try {
            const response = await fetch('/api/platform-homepage?_promoted=' + Date.now(), { cache: 'no-store', headers: { 'Cache-Control': 'no-cache' } });
            if (!response.ok) throw new Error('No se pudieron consultar las promociones');
            const data = await response.json();
            this.promotedStores = (Array.isArray(data.promotedStores) ? data.promotedStores : []).filter(store => store && store.id && store.id !== this.currentStore);
            return this.promotedStores;
        } catch (error) {
            console.warn('[StoreApp] Promociones no disponibles:', error);
            return [];
        }
    },

    toggleBookingPromotedMenu(force) {
        const button = document.getElementById('bookingPromotedMenuToggle');
        const panel = document.getElementById('bookingPromotedWrap');
        if (!button || !panel || button.hidden) return;
        const open = typeof force === 'boolean' ? force : panel.hidden;
        panel.hidden = !open;
        button.setAttribute('aria-expanded', String(open));
        button.classList.toggle('is-open', open);
    },

    renderPromotedStores(container, stores = this.promotedStores, bookingOnly = false) {
        if (!container) return;
        const list = bookingOnly ? stores.filter(store => /RESERVAS/i.test(String(store.type || ''))) : stores;
        if (!list.length) { container.innerHTML = ''; container.hidden = true; return; }
        container.hidden = false;
        container.innerHTML = '<div class="promoted-menu-heading"><span>SELECCIÓN PROMOCIONADA</span><strong>Descubre otros espacios</strong></div>' + list.map((store, index) => {
            const name = StoreUtils.escapeHtml(store.name || 'Tienda');
            const desc = StoreUtils.escapeHtml(store.tagline || store.description || 'Descubre sus servicios');
            const image = StoreUtils.safeImageUrl(store.image || '', '');
            const url = '/?tienda=' + encodeURIComponent(store.id);
            return '<a class="promoted-store-link" style="--menu-index:' + Math.min(index, 12) + '" href="' + url + '">' + (image ? '<img src="' + StoreUtils.escapeHtml(image) + '" alt="" loading="lazy">' : '<span class="promoted-store-mark"><i class="fas fa-star"></i></span>') + '<span><small>DESTACADO · PROMOCIÓN ACTIVA</small><strong>' + name + '</strong><em>' + desc + '</em></span><i class="fas fa-arrow-right"></i></a>';
        }).join('');
    },

    showEmptyProducts(msg = 'No hay productos disponibles') {
        const c = document.getElementById('dynamicContent');
        const skeleton = document.getElementById('skeletonLoader');
        if (skeleton) skeleton.style.display = 'none';
        if (c) c.innerHTML = `<div class="empty-products" style="grid-column:1/-1; text-align:center; padding:40px;"><i class="fas fa-leaf" style="font-size:3rem;color:#cbd5e1;margin-bottom:15px;"></i><h3>${StoreUtils.escapeHtml(msg)}</h3></div>`;
    },

    // ============================================================
    // BANNER TIENDA PAUSADA / EN REVISIÓN
    // ============================================================
    // El backend puede enviar varios motivos al devolver 403:
    //   - info.inactiva === true  → tienda pendiente de liberación por el admin
    //   - info.pausada === true   → pausa manual (owner o admin)
    //   - info.vencida            → suscripción vencida
    //   - info.cancelada          → tienda cancelada
    // El banner y el icono cambian según el motivo para no confundir al cliente.
    showPausadaBanner(info) {
        this.tiendaPausada = true;
        this.pausadaInfo = info;

        // 🚨 FIX: Elegir copy e icono según el motivo real de indisponibilidad.
        const esRevision = info.inactiva === true && !info.pausada;
        const titulo = esRevision ? 'Tienda en revisión' : 'Tienda pausada';
        const subtituloDefault = esRevision
            ? 'Esta tienda está siendo verificada por el administrador. Pronto estará disponible.'
            : 'Vuelve pronto o contacta directamente con el proveedor.';
        const msg = StoreUtils.escapeHtml(info.pausada_mensaje || (esRevision ? 'Tienda en revisión. Pronto estará disponible.' : 'Volvemos pronto'));
        const iconClass = esRevision ? 'fas fa-hourglass-half' : 'fas fa-pause-circle';
        const colorBg = esRevision ? '#DBEAFE' : '#FEF3C7';
        const colorText = esRevision ? '#1E40AF' : '#B45309';
        const bannerGradient = esRevision
            ? 'linear-gradient(135deg,#3B82F6,#1E40AF)'
            : 'linear-gradient(135deg,#F59E0B,#D97706)';
        const bannerLabel = esRevision ? 'TIENDA EN REVISIÓN' : 'TIENDA PAUSADA';

        const c = document.getElementById('dynamicContent');
        if (c) {
            c.innerHTML = `
                <div style="grid-column:1/-1; text-align:center; padding:60px 24px;">
                    <div style="width:96px;height:96px;margin:0 auto 20px;border-radius:50%;background:${colorBg};color:${colorText};display:flex;align-items:center;justify-content:center;font-size:2.5rem;">
                        <i class="${iconClass}"></i>
                    </div>
                    <h2 style="font-family:var(--font-display);font-weight:800;margin-bottom:10px;color:${colorText};">${titulo}</h2>
                    <p style="color:var(--text-secondary);max-width:520px;margin:0 auto 8px;font-size:1.05rem;font-weight:600;">
                        ${msg}
                    </p>
                    <p style="color:var(--text-muted);max-width:480px;margin:0 auto 24px;font-size:0.9rem;">
                        ${subtituloDefault}
                    </p>
                    ${this._buildContactoPausadaHTML(info, esRevision)}
                </div>
            `;
        }

        // Banner fijo superior
        let banner = document.getElementById('pausadaBanner');
        if (!banner) {
            banner = document.createElement('div');
            banner.id = 'pausadaBanner';
            banner.style.cssText = `position:fixed;top:0;left:0;right:0;background:${bannerGradient};color:#fff;text-align:center;padding:12px 16px;font-weight:700;font-family:var(--font-display);z-index:1050;box-shadow:0 4px 12px rgba(0,0,0,0.15);display:flex;align-items:center;justify-content:center;gap:10px;font-size:0.9rem;`;
            banner.innerHTML = `<i class="${iconClass}"></i> <span>${bannerLabel}</span> — ${msg}`;
            document.body.appendChild(banner);
        }

        const cb = document.getElementById('cartBtn'); if (cb) cb.style.display = 'none';
        const cbd = document.getElementById('cartBtnDesktop'); if (cbd) cbd.style.display = 'none';
        const main = document.querySelector('main'); if (main) main.style.paddingTop = '80px';
    },

    showRevisionNotice() {
        const main = document.querySelector('main');
        if (!main) return;
        let banner = document.getElementById('revisionBanner');
        if (!banner) {
            banner = document.createElement('div');
            banner.id = 'revisionBanner';
            banner.style.cssText = 'margin:16px auto;padding:14px 18px;max-width:1200px;border:1px solid #FDE68A;border-radius:12px;background:#FFFBEB;color:#92400E;font-weight:700;text-align:center;';
            banner.textContent = 'TIENDA EN REVISIÓN · El catálogo y los productos son visibles. Los pedidos y las reservas se habilitarán cuando el administrador apruebe la tienda.';
        }
        const target = document.getElementById('productosSection') || main;
        if (banner.parentElement !== target) target.insertBefore(banner, target.firstChild);
    },

    _buildContactoPausadaHTML(info, esRevision = false) {
        if (!info) return '';
        const tel = info.whatsapp_confirmacion || info.contacto?.telefono || '';
        const numLimpio = String(tel).replace(/\D/g, '');
        const nombre = info.nombre || 'la tienda';
        if (!numLimpio) {
            return `<p style="color:var(--text-muted);font-size:0.9rem;">Contacto no disponible.</p>`;
        }
        const msgTexto = esRevision
            ? `Hola, quiero información sobre la tienda *${nombre}* que está en revisión.`
            : `Hola, quiero información sobre la tienda *${nombre}* que aparece pausada.`;
        const msg = encodeURIComponent(msgTexto);
        return `<a href="https://wa.me/${numLimpio}?text=${msg}" target="_blank" style="display:inline-flex;align-items:center;gap:8px;padding:14px 24px;border-radius:12px;background:#25D366;color:#fff;text-decoration:none;font-weight:800;font-family:var(--font-display);">
            <i class="fab fa-whatsapp" style="font-size:1.2rem;"></i> Contactar con el proveedor
        </a>`;
    },

    // ============================================================
    // TIENDA NO DISPONIBLE (pausa por admin / vencida / cancelada)
    // ============================================================
    showNoDisponible() {
        this.motivoNoDisponible = 'nodisponible';
        const c = document.getElementById('dynamicContent');
        if (c) {
            c.innerHTML = `
                <div style="grid-column:1/-1; text-align:center; padding:60px 24px;">
                    <div style="width:96px;height:96px;margin:0 auto 20px;border-radius:50%;background:#F1F5F9;color:#64748B;display:flex;align-items:center;justify-content:center;font-size:2.5rem;">
                        <i class="fas fa-eye-slash"></i>
                    </div>
                    <h2 style="font-family:var(--font-display);font-weight:800;margin-bottom:10px;color:var(--ink);">Tienda no disponible</h2>
                    <p style="color:var(--text-muted);max-width:480px;margin:0 auto;">
                        Esta tienda no está disponible temporalmente.
                    </p>
                </div>
            `;
        }
        const cb = document.getElementById('cartBtn'); if (cb) cb.style.display = 'none';
        const cbd = document.getElementById('cartBtnDesktop'); if (cbd) cbd.style.display = 'none';
    },

    filterByCategory(cat) {
        if (this.tiendaPausada || this.motivoNoDisponible) return;
        this.currentCategory = cat;
        document.querySelectorAll('.cat-pill, .cat-link, .booking-chip').forEach(l => l.classList.toggle('active', l.dataset.cat === cat || l.dataset.category === cat));
        this.renderContent();
        (this.isBookingMode ? document.getElementById('bookingServices') : document.getElementById('productosSection'))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },

    toggleMenu(force) {
        const menu = document.getElementById('sideMenu');
        const overlay = document.getElementById('overlay');
        if (!menu || !overlay) return;
        const show = typeof force === 'boolean' ? force : !menu.classList.contains('mostrar');
        menu.classList.toggle('mostrar', show);
        menu.setAttribute('aria-hidden', String(!show));
        document.querySelectorAll('[aria-controls="sideMenu"]').forEach(button => button.setAttribute('aria-expanded', String(show)));
        const cartActive = document.getElementById('cartPanel')?.classList.contains('mostrar');
        overlay.classList.toggle('mostrar', show || cartActive);
        document.body.style.overflow = (show || cartActive) ? 'hidden' : '';
    },

    toggleCart(force) {
        if (this.isBookingMode || this.tiendaPausada || this.motivoNoDisponible || this.storeReadOnly) return;
        const cart = document.getElementById('cartPanel');
        const overlay = document.getElementById('overlay');
        if (!cart || !overlay) return;
        const show = typeof force === 'boolean' ? force : !cart.classList.contains('mostrar');
        cart.classList.toggle('mostrar', show);
        const menuActive = document.getElementById('sideMenu')?.classList.contains('mostrar');
        const productModalActive = document.getElementById('productModal')?.classList.contains('active');
        overlay.classList.toggle('mostrar', show || menuActive);
        document.body.style.overflow = (show || menuActive || productModalActive) ? 'hidden' : '';
        if (show) {
            document.getElementById('cartItemsView').style.display = 'flex';
            document.getElementById('checkoutFormView').style.display = 'none';
        }
    },

    // ============================================================
    // MODAL PRODUCTO
    // ============================================================
    openProductModal(id, options = {}) {
        if (this.tiendaPausada || this.motivoNoDisponible) return;
        const p = this.products.find(x => x.id == id);
        if (!p) return;

        this.currentProductName = p.nombre;
        this.selectedTime = null;
        this.selectedFecha = '';

        const available = p.disponible === true || p.disponible === 'true';
        const finalPrice = this.isBookingMode ? Number(p.precio || 0) : Number(p.precio || 0) * (1 - (p.descuento || 0) / 100);
        const img = StoreUtils.safeImageUrl(Array.isArray(p.imagen) ? p.imagen[0] : p.imagen, 'https://via.placeholder.com/500');
        // Nunca insertar una data URI/Base64 dentro de un mensaje o enlace de WhatsApp.
        const imageMessageLine = /^https?:\/\//i.test(img) ? `Imagen del producto: ${img}` : '';
        const galleryImages = [...new Set((Array.isArray(p.imagen) ? p.imagen : [p.imagen])
            .filter(image => typeof image === 'string' && image.trim())
            .map(image => StoreUtils.safeImageUrl(image, ''))
            .filter(Boolean))].slice(0, 8);
        if (!galleryImages.length) galleryImages.push(img);
        const galleryThumbs = galleryImages.length > 1
            ? '<div class="modal-product-thumbnails" aria-label="Otras imágenes del producto">' + galleryImages.map((image, index) =>
                '<button type="button" class="modal-product-thumb' + (index === 0 ? ' active' : '') + '" data-image="' + StoreUtils.escapeHtml(image) + '" aria-label="Ver imagen ' + (index + 1) + '" aria-pressed="' + (index === 0 ? 'true' : 'false') + '" onclick="this.parentElement.querySelectorAll(\'.modal-product-thumb\').forEach(thumb=>{thumb.classList.remove(\'active\');thumb.setAttribute(\'aria-pressed\',\'false\')});this.classList.add(\'active\');this.setAttribute(\'aria-pressed\',\'true\');document.getElementById(\'modalMainProductImage\').src=this.dataset.image"><img src="' + StoreUtils.escapeHtml(image) + '" alt="" loading="lazy" decoding="async"></button>'
            ).join('') + '</div>'
            : '';
        const safeName = StoreUtils.escapeHtml(p.nombre || 'Producto');
        const safeCategory = StoreUtils.escapeHtml(p.categoria || 'General');
        const safeDescription = StoreUtils.escapeHtml(p.descripcion || 'Sin descripción.');
        const productId = Number.isSafeInteger(Number(p.id)) ? Number(p.id) : 0;
        if (this.isBookingMode) this.currentBookingProductId = productId;
        const modalBody = document.getElementById('modalBody');
        if (!modalBody) return;

        const cfg = this.storeConfig || {};

        // Ratings
        const ratings = this.productRatings && typeof this.productRatings === 'object' ? this.productRatings : {};
        const pRating = ratings[p.id] || { sum: 0, count: 0 };
        const avg = pRating.count > 0 ? (pRating.sum / pRating.count).toFixed(1) : '0.0';
        const count = pRating.count;
        let starsHtml = '';
        for (let i = 1; i <= 5; i++) starsHtml += `<i class="fas fa-star" style="color: ${i <= Math.round(avg) ? '#FFB800' : '#E2E8F0'}" onclick="StoreApp.rateProduct(${productId}, ${i})"></i>`;

        // 🚨 Multi-contacto (aplica en TIENDA y RESERVA)
        const multi = cfg.whatsapp_por_producto === true;
        const waProducto = multi && p.whatsapp_proveedor ? String(p.whatsapp_proveedor).trim() : '';
        const waTienda = cfg.datos_bancarios?.whatsapp_confirmacion || cfg.contacto?.telefono || '';
        const telefono = waProducto || waTienda;
        const mostrarWhatsAppDirecto = !(cfg.tipo_negocio === 'optica' && cfg.modulo_optica === true);

        // 🚨 Nombre del contacto (si existe)
        const contactoNombreHtml = p.contacto_nombre
            ? `<div class="modal-feature-row"><i class="fas fa-user-tie"></i> <span><strong>Atendido por:</strong> ${StoreUtils.escapeHtml(p.contacto_nombre)}</span></div>`
            : '';

        let actionHTML = '';

        if (this.storeReadOnly) {
            actionHTML = '<div style="padding:16px;border:1px solid #FDE68A;background:#FFFBEB;border-radius:12px;color:#92400E;font-weight:700;text-align:center;">Catálogo visible. Pedidos y reservas estarán disponibles cuando el administrador apruebe la tienda.</div>';
        } else if (this.isBookingMode) {
            // ===================== RESERVA =====================
            this.currentBookingPrice = finalPrice;
            const imagenesServicio = Array.isArray(p.imagenes_servicio) && p.imagenes_servicio.length > 0 ? p.imagenes_servicio : [img];
            const galeriaHtml = imagenesServicio.length > 1 ? `
                <div class="booking-service-gallery" aria-label="Fotografías del servicio">
                    ${imagenesServicio.map((im, i) => {
                        const safeImage = StoreUtils.escapeHtml(StoreUtils.safeImageUrl(im, img));
                        return `<button type="button" class="booking-gallery-thumb ${i === 0 ? 'active' : ''}" data-image="${safeImage}" aria-label="Ver fotografía ${i + 1}" onclick="const target=document.querySelector('.booking-modal-service img');if(target)target.src=this.dataset.image;this.parentElement.querySelectorAll('button').forEach(x=>x.classList.remove('active'));this.classList.add('active');"><img src="${safeImage}" alt="" loading="lazy"></button>`;
                    }).join('')}
                </div>` : '';

            const timeZone = typeof cfg.horario?.timezone === 'string' && cfg.horario.timezone ? cfg.horario.timezone : 'America/Havana';
            const todayParts = new Intl.DateTimeFormat('en-CA', {
                timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
            }).formatToParts(new Date());
            const todayValues = Object.fromEntries(todayParts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
            const baseDate = new Date(Date.UTC(Number(todayValues.year), Number(todayValues.month) - 1, Number(todayValues.day), 12));
            const diasCfg = Array.isArray(cfg.horario?.dias) ? cfg.horario.dias.map(Number) : [1,2,3,4,5,6];
            const mesesCortos = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];
            const diasSemana = ['Dom','Lun','Mar','Mié','Jue','Vie','Sáb'];
            let diasCalHtml = '';
            for (let i = 0; i < 14; i++) {
                const d = new Date(baseDate.getTime() + i * 86400000);
                const dow = d.getUTCDay();
                const activo = diasCfg.includes(dow);
                const year = d.getUTCFullYear();
                const month = d.getUTCMonth() + 1;
                const day = d.getUTCDate();
                const fechaStr = `${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
                const classes = ['cal-day', i === 0 ? 'is-today' : '', !activo ? 'is-disabled' : ''].filter(Boolean).join(' ');
                diasCalHtml += `
                    <button type="button" class="${classes}" data-fecha="${fechaStr}" ${!activo ? 'disabled' : ''} aria-label="${diasSemana[dow]} ${day} de ${mesesCortos[month - 1]}" onclick="StoreApp.seleccionarFecha('${fechaStr}', this)">
                        <span>${diasSemana[dow]}</span>
                        <strong>${day}</strong>
                        <small>${mesesCortos[month - 1]}</small>
                    </button>`;
            }

            actionHTML = `
                ${galeriaHtml}
                <div class="booking-form-shell">
                    <div class="booking-form-intro">
                        <span class="booking-form-eyebrow">RESERVA PERSONALIZADA</span>
                        <h3>Agenda tu cita</h3>
                        <p>Selecciona el día y la hora que mejor se adapten a ti.</p>
                    </div>
                    <section class="booking-form-section" aria-labelledby="bookingDateLabel">
                        <div class="booking-form-label" id="bookingDateLabel"><span class="booking-form-step">01</span><span><strong>Elige una fecha</strong><small>Selecciona uno de los días disponibles</small></span></div>
                        <div id="calendarioDias" class="booking-date-track">${diasCalHtml}</div>
                    </section>
                    <section class="booking-form-section" aria-labelledby="bookingTimeLabel">
                        <div class="booking-form-label" id="bookingTimeLabel"><span class="booking-form-step">02</span><span><strong>Selecciona un horario</strong><small>Solo se muestran turnos disponibles</small></span></div>
                        <div id="slotsReserva" class="booking-slots-grid" aria-live="polite">
                            <div class="booking-selection-hint"><i class="far fa-calendar"></i> Selecciona primero una fecha.</div>
                        </div>
                    </section>
                    <section class="booking-form-section" aria-labelledby="bookingCustomerLabel">
                        <div class="booking-form-label" id="bookingCustomerLabel"><span class="booking-form-step">03</span><span><strong>Tus datos</strong><small>Los utilizaremos para gestionar tu cita</small></span></div>
                        <div class="booking-customer-fields">
                            <label class="booking-field"><span>Nombre completo</span><input type="text" id="resNombre" maxlength="60" autocomplete="name" placeholder="Escribe tu nombre" oninput="StoreApp.limpiarErrorReserva('resNombre')" required></label>
                            <label class="booking-field"><span>Tu WhatsApp</span><input type="tel" id="resTelefono" maxlength="20" autocomplete="tel" inputmode="tel" placeholder="+ código de país y número" oninput="StoreApp.limpiarErrorReserva('resTelefono')" required></label>
                        </div>
                    </section>
                    <div class="booking-form-summary"><span>Servicio seleccionado</span><strong>${safeName}</strong><span>Duración</span><strong>${Number(p.duracion_minutos) || Number(cfg.horario?.intervalo) || 60} min</strong><span>Precio</span><strong>${StoreUI.formatPrice(finalPrice)}</strong></div>
                    <button id="bookingSubmitBtn" class="booking-submit-btn" type="button" onclick="StoreApp.enviarReserva(${productId})"><i class="far fa-calendar-check"></i> Solicitar mi cita</button>
                    <p class="booking-form-note"><i class="fas fa-lock"></i> Tus datos se utilizan únicamente para gestionar esta reserva. Si corresponde, se abrirá WhatsApp con la solicitud preparada.</p>
                </div>
            `;
        } else {
            // ===================== TIENDA NORMAL =====================
            const garantia = StoreUtils.escapeHtml(cfg.garantia?.disponible ? (cfg.garantia.duracion || '12 meses') : 'Sin garantía');
            const envio = StoreUtils.escapeHtml(cfg.envio?.disponible ? `Sí, envío a domicilio (${cfg.envio.tiempo_estimado || '24-48h'})` : 'Solo retiro en tienda');
            const msgWa = encodeURIComponent(
                [`Hola, estoy interesado en *${p.nombre}*.`, `Precio: ${StoreUI.formatPrice(finalPrice)}`, imageMessageLine].filter(Boolean).join('\n')
            );
            const waLink = telefono ? `https://wa.me/${String(telefono).replace(/\D/g, '')}?text=${msgWa}` : null;

            actionHTML = `
                <div class="modal-features-list">
                    <div class="modal-feature-row"><i class="fas fa-truck"></i> <span><strong>Envío:</strong> ${envio}</span></div>
                    <div class="modal-feature-row"><i class="fas fa-shield-alt"></i> <span><strong>Garantía:</strong> ${garantia}</span></div>
                    ${p.requiere_carnet ? `<div class="modal-feature-row"><i class="fas fa-id-card"></i> <span><strong>Requisito:</strong> Carnet obligatorio</span></div>` : ''}
                    ${contactoNombreHtml}
                </div>
                <div class="modal-product-actions">
                    <div class="modal-qty-control">
                        <button class="modal-qty-btn" onclick="StoreUI.updateModalQty(-1)" ${!available ? 'disabled' : ''}>−</button>
                        <span class="modal-qty-val" id="modalQty">1</span>
                        <button class="modal-qty-btn" onclick="StoreUI.updateModalQty(1)" ${!available ? 'disabled' : ''}>+</button>
                    </div>
                    <button class="modal-btn-add" onclick="StoreApp.addToCartFromModal(${productId})" ${!available ? 'disabled' : ''}>
                        <i class="fas fa-cart-plus"></i> Añadir
                    </button>
                    ${mostrarWhatsAppDirecto && waLink ? `<a href="${waLink}" target="_blank" rel="noopener noreferrer" class="modal-btn-wa"><i class="fab fa-whatsapp"></i></a>` : ''}
                </div>
            `;
        }

        if (this.isBookingMode) {
            modalBody.innerHTML = `
                <div class="booking-promoted-toolbar">
                    <button type="button" id="bookingPromotedMenuToggle" class="booking-promoted-menu-toggle" aria-expanded="false" aria-controls="bookingPromotedWrap" hidden onclick="StoreApp.toggleBookingPromotedMenu()"><i class="fas fa-compass" aria-hidden="true"></i><span>Servicios destacados</span><i class="fas fa-chevron-down booking-promoted-chevron" aria-hidden="true"></i></button>
                </div>
                <section class="booking-promoted-wrap" id="bookingPromotedWrap" hidden aria-label="Servicios de negocios con promoción pagada"><div id="bookingPromotedServices"></div></section>
                <div class="booking-modal-service">
                    <img src="${StoreUtils.escapeHtml(img)}" alt="${safeName}" decoding="async" fetchpriority="high">
                    <div class="booking-modal-service-copy">
                        <span>${safeCategory}</span>
                        <h2>${safeName}</h2>
                        <strong>${StoreUI.formatPrice(finalPrice)}</strong>
                        <p class="booking-modal-description">${safeDescription}</p>
                        <div class="booking-modal-rating">
                            <span class="booking-modal-rating-summary">${avg} · ${count} ${count === 1 ? "valoración" : "valoraciones"}</span>
                            <div class="booking-modal-rating-stars" role="group" aria-label="Valorar este servicio">
                                ${Array.from({ length: 5 }, (_, index) => `<button type="button" aria-label="Valorar con ${index + 1} estrellas" title="Valorar con ${index + 1} estrellas" onclick="StoreApp.rateProduct(${productId}, ${index + 1})">${index + 1 <= Math.round(Number(avg)) ? "★" : "☆"}</button>`).join("")}
                            </div>
                        </div>
                        <button type="button" class="booking-modal-reserve-cta" onclick="document.querySelector('.booking-form-shell')?.scrollIntoView({behavior:'smooth',block:'start'})"><i class="far fa-calendar-check"></i> Reservar este servicio</button>
                    </div>
                </div>
                <div class="booking-modal-content">
                    <div class="booking-modal-title"><span class="booking-modal-grip"></span><strong>CONFIRMA TU CITA</strong><button type="button" onclick="StoreApp.closeProductModal()" aria-label="Cerrar">×</button></div>
                    ${actionHTML}
                </div>`;
        } else {
        modalBody.innerHTML = `
            <div class="modal-product-gallery">
                ${galleryThumbs}
                <div class="modal-product-image"><img id="modalMainProductImage" src="${StoreUtils.escapeHtml(galleryImages[0])}" alt="${safeName}" decoding="async" fetchpriority="high"></div>
            </div>
            <div class="modal-product-info">
                <span class="modal-product-category">${safeCategory}</span>
                <h2 class="modal-product-name">${safeName}</h2>
                <div class="d-flex align-items-center gap-2 mb-3">
                    <div class="modal-rating-stars">${starsHtml}</div>
                    <span class="text-muted small fw-bold">${avg} (${count} votos)</span>
                </div>
                <div class="modal-price-container mb-3">
                    <span class="modal-price-value">${StoreUI.formatPrice(finalPrice)}</span>
                    ${p.descuento ? `<span class="old-price" style="margin-left:10px;text-decoration:line-through;color:var(--muted);">${StoreUI.formatPrice(p.precio)}</span>` : ''}
                </div>
                <p class="modal-product-description">${safeDescription}</p>
                ${actionHTML}
            </div>
        `;
        }
        const productModal = document.getElementById('productModal');
        if (this._productModalCloseTimer) window.clearTimeout(this._productModalCloseTimer);
        productModal?.classList.remove('profile-modal', 'closing');
        productModal?.classList.add('active');
        document.body.style.overflow = 'hidden';
        requestAnimationFrame(() => StoreUI.animateModalContent?.(modalBody));
        StoreUI.animateModalPrice?.(finalPrice, this.isBookingMode);
        if (this.isBookingMode) {
            this.loadPromotedStores().then(stores => {
                const wrap = document.getElementById('bookingPromotedWrap');
                const target = document.getElementById('bookingPromotedServices');
                const button = document.getElementById('bookingPromotedMenuToggle');
                if (wrap && target && button) {
                    this.renderPromotedStores(target, stores, true);
                    wrap.hidden = true;
                    button.hidden = target.hidden;
                    button.setAttribute('aria-expanded', 'false');
                }
            });
        }

        if (this.isBookingMode) {
            setTimeout(() => {
                const primerDia = document.querySelector('.cal-day:not([disabled])');
                if (primerDia) this.seleccionarFecha(primerDia.dataset.fecha, primerDia);
                if (options?.focusBookingForm) {
                    document.querySelector('.booking-form-shell')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }
            }, 100);
        }
    },

    // ============================================================
    // RESERVA
    // ============================================================
    seleccionarFecha(fechaStr, btn) {
        if (!btn || btn.disabled) return;
        document.querySelectorAll('.cal-day').forEach(day => day.classList.remove('is-selected'));
        btn.classList.add('is-selected');
        this.selectedFecha = fechaStr;
        this.selectedTime = null;
        this.limpiarErrorReserva('fecha');
        this.limpiarErrorReserva('hora');
        this.cargarSlotsReserva(fechaStr);
    },

    async cargarSlotsReserva(fecha) {
        const cont = document.getElementById('slotsReserva');
        if (!cont) return;
        if (window.StoreOffline?.isOffline()) {
            this.selectedTime = null;
            cont.innerHTML = '<div class="booking-selection-hint is-error"><i class="fas fa-wifi"></i> Sin conexión. Los horarios solo se consultan en tiempo real; conecta Internet para ver la disponibilidad actualizada.</div>';
            return;
        }
        cont.innerHTML = '<div class="booking-selection-hint"><i class="fas fa-circle-notch fa-spin"></i> Consultando disponibilidad…</div>';
        try {
            const params = new URLSearchParams({ tienda: this.currentStore, fecha, producto_id: String(this.currentBookingProductId || '') });
            const res = await fetch(`/api/reservas/disponibles?${params.toString()}`, { cache: 'no-store' });
            const data = await res.json();
            if (!res.ok || !data.success) throw new Error(data.error || 'No se pudo consultar la disponibilidad.');
            if (!Array.isArray(data.slots) || data.slots.length === 0) {
                cont.innerHTML = '<div class="booking-selection-hint"><i class="far fa-calendar-times"></i> No hay turnos disponibles para este día.</div>';
                return;
            }
            cont.innerHTML = data.slots.map(slot => {
                const disabled = slot.ocupado || slot.pasado;
                const stateClass = slot.ocupado ? 'is-occupied' : slot.pasado ? 'is-past' : '';
                const [hourValue, minuteValue] = slot.hora.split(':').map(Number);
                const labelTime = `${hourValue % 12 || 12}:${String(minuteValue).padStart(2, '0')} ${hourValue < 12 ? 'AM' : 'PM'}`;
                const label = slot.ocupado ? 'Ocupado' : labelTime;
                return `<button type="button" class="slot-btn ${stateClass}" data-hora="${StoreUtils.escapeHtml(slot.hora)}" ${disabled ? 'disabled' : ''} aria-pressed="false" onclick="StoreApp.seleccionarSlot(this,'${slot.hora}')">${label}</button>`;
            }).join('');
        } catch (error) {
            if (error instanceof TypeError) window.StoreOffline?.notifyNetworkFailure();
            cont.innerHTML = '<div class="booking-selection-hint is-error"><i class="fas fa-exclamation-circle"></i> No se pudo cargar la disponibilidad. Inténtalo nuevamente.</div>';
            console.error('[Reservas] Error consultando horarios:', error);
        }
    },

    seleccionarSlot(btn, hora) {
        if (!btn || btn.disabled) return;
        document.querySelectorAll('.slot-btn:not([disabled])').forEach(slot => {
            slot.classList.remove('active');
            slot.setAttribute('aria-pressed', 'false');
        });
        btn.classList.add('active');
        btn.setAttribute('aria-pressed', 'true');
        this.selectedTime = hora;
        this.limpiarErrorReserva('hora');
    },

    limpiarErrorReserva(clave) {
        document.querySelectorAll('[data-booking-error-for]').forEach(node => {
            if (node.dataset.bookingErrorFor === clave) node.remove();
        });
        const input = document.getElementById(clave);
        if (input) {
            input.removeAttribute('aria-invalid');
            input.style.borderColor = '';
        }
    },

    limpiarErroresReserva() {
        document.querySelectorAll('[data-booking-error-for]').forEach(node => node.remove());
        document.querySelectorAll('#resNombre, #resTelefono').forEach(input => {
            input.removeAttribute('aria-invalid');
            input.style.borderColor = '';
        });
    },

    mostrarErrorReserva(clave, mensaje, selector) {
        const target = document.querySelector(selector);
        if (!target) return;
        const error = document.createElement('p');
        error.dataset.bookingErrorFor = clave;
        error.setAttribute('role', 'alert');
        error.style.cssText = 'margin:8px 0 0;color:#B42318;font-size:.88rem;font-weight:600;line-height:1.4;';
        error.textContent = mensaje;
        target.insertAdjacentElement('afterend', error);

        const input = document.getElementById(clave);
        if (input) {
            input.setAttribute('aria-invalid', 'true');
            input.style.borderColor = '#B42318';
        }
    },

    async enviarReserva(productoId) {
        if (window.StoreOffline && !window.StoreOffline.requireConnection('solicitar una reserva')) return;
        if (navigator.onLine === false) return;

        this.limpiarErroresReserva();
        const fecha = this.selectedFecha;
        const hora = this.selectedTime;
        const nombre = document.getElementById('resNombre')?.value?.trim() || '';
        const telefono = document.getElementById('resTelefono')?.value?.trim() || '';
        const errores = [];

        if (!fecha) {
            this.mostrarErrorReserva('fecha', 'Selecciona una fecha para continuar.', '#calendarioDias');
            errores.push({ selector: '#calendarioDias' });
        }
        if (!hora) {
            this.mostrarErrorReserva('hora', 'Selecciona un horario disponible.', '#slotsReserva');
            errores.push({ selector: '#slotsReserva' });
        }
        if (nombre.length < 2) {
            this.mostrarErrorReserva('resNombre', 'Escribe tu nombre completo (mínimo 2 caracteres).', '#resNombre');
            errores.push({ selector: '#resNombre' });
        }
        const telefonoNormalizado = telefono.replace(/\D/g, '');
        const telefonoValido = /^[+0-9().\s-]{7,20}$/.test(telefono) &&
            telefonoNormalizado.length >= 7 &&
            telefonoNormalizado.length <= 15;
        if (!telefonoValido) {
            this.mostrarErrorReserva('resTelefono', 'Introduce un WhatsApp válido con código de país y número.', '#resTelefono');
            errores.push({ selector: '#resTelefono' });
        }

        if (errores.length) {
            const primero = document.querySelector(errores[0].selector);
            primero?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            if (primero?.matches('input')) primero.focus({ preventScroll: true });
            StoreUI.showToast('Revisa los campos marcados para completar tu reserva.', 'error');
            return;
        }

        const mode = ['admin', 'whatsapp', 'ambos'].includes(this.storeConfig?.notificaciones_modo)
            ? this.storeConfig.notificaciones_modo : 'admin';
        const wantsWhatsApp = mode === 'whatsapp' || mode === 'ambos';
        const btn = document.getElementById('bookingSubmitBtn');
        if (!btn || btn.disabled) return;
        const original = btn.innerHTML;
        let whatsappWindow = null;
        if (wantsWhatsApp) {
            // Se abre dentro del gesto del usuario para evitar que el navegador bloquee la pestaña.
            whatsappWindow = window.open('about:blank', '_blank');
        }
        btn.innerHTML = '<i class="fas fa-circle-notch fa-spin"></i> Guardando tu solicitud…';
        btn.disabled = true;

        try {
            const res = await fetch('/api/reservas', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    tienda: this.currentStore,
                    producto_id: productoId,
                    cliente_nombre: nombre,
                    cliente_telefono: telefono,
                    fecha,
                    hora
                })
            });
            const data = await res.json();
            if (!res.ok || !data.success) {
                if (whatsappWindow && !whatsappWindow.closed) whatsappWindow.close();
                throw new Error(data.error || 'No se pudo registrar la reserva.');
            }

            StoreUI.animateBookingReservationArrival();
            this.selectedTime = null;
            this.selectedFecha = '';
            const service = this.products.find(item => String(item.id) === String(productoId)) || {};
            const serviceImageCandidates = [
                ...(Array.isArray(service.imagenes_servicio) ? service.imagenes_servicio : []),
                ...(Array.isArray(service.imagen) ? service.imagen : [service.imagen])
            ];
            const serviceImage = serviceImageCandidates
                .map(value => typeof value === 'string' ? value.trim() : '')
                .find(value => {
                    try { const url = new URL(value); return url.protocol === 'https:' && !/^(data:|blob:)/i.test(value); }
                    catch (_) { return false; }
                }) || '';
            let whatsappOpened = false;
            if (data.whatsapp_destino) {
                const digits = String(data.whatsapp_destino).replace(/\D/g, '');
                const storeName = String(this.storeInfo?.nombre || this.currentStore || 'Negocio');
                const serviceName = String(service.nombre || this.currentProductName || 'Servicio');
                const dateLabel = new Date(fecha + 'T12:00:00').toLocaleDateString('es-ES', {
                    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
                });
                const message = [
                    `🌸✨ *Nueva solicitud de cita · ${storeName}*`,
                    '',
                    `💅 *Servicio:* ${serviceName}`,
                    `💰 *Precio:* ${StoreUI.formatPrice(Number(this.currentBookingPrice ?? service.precio ?? 0))}`,
                    '',
                    '👤 *Datos de la clienta*',
                    `• *Nombre:* ${nombre}`,
                    `• *WhatsApp:* ${telefono}`,
                    '',
                    '🗓️ *Detalles de la cita*',
                    `• *Fecha:* ${dateLabel}`,
                    `• *Hora:* ${(() => { const [h, m] = hora.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; })()}`,
                    `• *Solicitud:* #${data.bookingId || 'pendiente'}`,
                    '',
                    serviceImage ? `🖼️ *Fotografía del servicio:* ${serviceImage}` : '🖼️ *Fotografía:* No se ha añadido una URL pública.',
                    '',
                    '💌 *Mensaje:* Por favor, confirma la disponibilidad de esta cita.',
                    '',
                    '🌷 _Gracias por confiar en nuestro trabajo._'
                ].join('\n');
                const whatsappUrl = `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
                if (whatsappWindow && !whatsappWindow.closed) {
                    whatsappWindow.location.href = whatsappUrl;
                    whatsappOpened = true;
                } else {
                    window.location.assign(whatsappUrl);
                    whatsappOpened = true;
                }
            } else if (whatsappWindow && !whatsappWindow.closed) {
                whatsappWindow.close();
            }

            const pushStatus = data.pushDelivery?.status;
            if ((mode === 'admin' || mode === 'ambos') && pushStatus !== 'sent' && pushStatus !== 'partial') {
                StoreUI.showToast('Reserva guardada. El aviso push no pudo entregarse; el negocio puede consultar la cita en su panel.', 'warning');
            } else if (whatsappOpened) {
                StoreUI.showToast('Solicitud guardada. WhatsApp se abrió con el mensaje preparado; pulsa Enviar para completarlo.', 'success');
            } else {
                StoreUI.showToast('Reserva guardada. El negocio podrá revisarla y confirmarla desde su panel.', 'success');
            }
            setTimeout(() => this.closeProductModal(), 900);
        } catch (error) {
            if (error instanceof TypeError) window.StoreOffline?.notifyNetworkFailure();
            if (whatsappWindow && !whatsappWindow.closed) whatsappWindow.close();
            StoreUI.showToast(error.message || 'No se pudo completar la reserva.', 'error');
            btn.innerHTML = original;
            btn.disabled = false;
        }
    },

    // ============================================================
    // RATING
    // ============================================================
    async rateProduct(id, stars) {
        if (window.StoreOffline && !window.StoreOffline.requireConnection('enviar una valoración')) return;
        if (navigator.onLine === false) return;
        const productId = Number(id);
        const rating = Number(stars);
        if (!Number.isSafeInteger(productId) || productId <= 0 || !Number.isInteger(rating) || rating < 1 || rating > 5) {
            StoreUI.showToast('Valoración inválida', 'error');
            return;
        }

        try {
            const result = await StoreAPI.rateProduct({
                tienda: this.currentStore,
                producto_id: productId,
                rating
            });

            const sharedRating = result?.rating;
            if (!sharedRating || !Number.isFinite(Number(sharedRating.sum)) || !Number.isFinite(Number(sharedRating.count))) {
                throw new Error('No se recibió la valoración actualizada');
            }

            this.productRatings = {
                ...(this.productRatings || {}),
                [productId]: {
                    sum: Number(sharedRating.sum),
                    count: Number(sharedRating.count),
                    average: Number(sharedRating.average || 0)
                }
            };
            StoreUI.showToast(result.updated
                ? 'Tu valoración se actualizó correctamente.'
                : '¡Gracias! Tu valoración ya es visible para todos.');
            this.openProductModal(productId);
            this.renderContent();
        } catch (error) {
            StoreUI.showToast(error.message || 'No se pudo guardar la valoración', 'error');
        }
    },

    closeProductModal() {
        const modal = document.getElementById('productModal');
        if (this._productModalCloseTimer) window.clearTimeout(this._productModalCloseTimer);
        if (modal?.classList.contains('active')) {
            modal.classList.add('closing');
            this._productModalCloseTimer = window.setTimeout(() => {
                modal.classList.remove('active', 'profile-modal', 'closing');
                this._productModalCloseTimer = null;
                const anotherLayerOpen = document.querySelector('.fullscreen-overlay.active, #sideMenu.mostrar, #cartPanel.mostrar');
                if (!anotherLayerOpen) document.body.style.overflow = '';
            }, 360);
        } else {
            modal?.classList.remove('profile-modal', 'closing');
        }
        this.selectedTime = null;
        this.selectedFecha = '';
    },

    // ============================================================
    // NOTIFICACIONES / PEDIDOS LOCALES
    // ============================================================
    updateNotificationBadge() {
        let hasNew = false;
        try { hasNew = localStorage.getItem('fg_new_order') === 'true'; } catch (error) {}
        const mb = document.getElementById('menuBadge');
        const ob = document.getElementById('ordersBadge');
        if (mb) mb.style.display = hasNew ? 'block' : 'none';
        if (ob) ob.style.display = hasNew ? 'block' : 'none';
    },

    abrirMisPedidos() {
        this.toggleMenu(false);
        localStorage.removeItem('fg_new_order');
        this.updateNotificationBadge();
        const savedOrders = StoreUI.readLocalJSON('mis_pedidos_fg', []);
        let saved = Array.isArray(savedOrders) ? savedOrders : [];
        const modalBody = document.getElementById('modalBody');
        const now = Date.now(); const oneDay = 24 * 60 * 60 * 1000;
        saved = saved.filter(o => Number.isFinite(Number(o.date)) && (now - Number(o.date)) < oneDay);
        localStorage.setItem('mis_pedidos_fg', JSON.stringify(saved));
        if (!saved.length) {
            modalBody.innerHTML = `<div style="padding:40px 24px;text-align:center;display:flex;flex-direction:column;align-items:center;height:100%;justify-content:center;"><i class="fas fa-receipt" style="font-size:3rem;color:#cbd5e1;margin-bottom:16px;"></i><h3 style="font-family:var(--font-display);font-weight:800;margin-bottom:8px;">Sin pedidos recientes</h3><p style="color:var(--muted);">Tus compras aparecerán aquí.</p></div>`;
        } else {
            let html = '<div style="padding:24px;"><h2 style="font-family:var(--font-display);font-weight:800;margin-bottom:8px;color:var(--ink);">Mis Pedidos Recientes</h2><p style="color:var(--muted);margin-bottom:20px;">El estado se actualiza al consultarlo y automáticamente cada 3 minutos mientras esta ventana permanezca abierta.</p>';
            saved.slice().reverse().forEach(o => {
                const d = new Date(Number(o.date));
                const h = d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', hour12: true });
                const f = d.toLocaleDateString('es-ES');
                const id = Number.isSafeInteger(Number(o.id)) ? Number(o.id) : 0;
                const code = typeof o.code === 'string' && /^[A-F0-9]{16}$/i.test(o.code) ? o.code.toUpperCase() : '';
                const store = typeof o.store === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(o.store) ? o.store : '';
                html += `<article class="saved-order-card" style="background:#F8FAFC;padding:16px;border-radius:12px;margin-bottom:12px;border:1px solid var(--line-soft);"><div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;"><div><div style="font-weight:700;color:var(--ink);">Pedido #${id || '—'}</div><div style="font-size:0.85rem;color:var(--muted);">${f} a las ${h}</div></div><div style="background:var(--brand-tint);color:var(--brand);padding:8px 12px;border-radius:8px;font-weight:800;font-family:monospace;font-size:1rem;letter-spacing:1px;">${code || 'Código anterior'}</div></div><div class="saved-order-status" role="status" aria-live="polite" style="margin-top:12px;color:var(--muted);font-size:0.9rem;">${code && store ? 'Pulsa para consultar el estado.' : 'Este pedido es anterior al seguimiento seguro. Conserva el código original si lo tienes.'}</div><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;"><button type="button" class="btn btn-sm btn-primary" ${code && store && id ? `data-code="${code}" data-store="${store}" data-order-id="${id}" onclick="window.StoreApp.consultarEstadoPedido(this)"` : 'disabled'}>Consultar estado</button><button type="button" class="btn btn-sm btn-outline-primary" ${code && store && id ? `data-code="${code}" data-store="${store}" data-order-id="${id}" onclick="window.StoreApp.activarAvisosPedido(this)"` : 'disabled'}>Activar avisos</button></div></article>`;
            });
            html += '</div>';
            modalBody.innerHTML = html;
        }
        const ordersModal = document.getElementById('productModal');
        if (this._productModalCloseTimer) window.clearTimeout(this._productModalCloseTimer);
        ordersModal?.classList.remove('profile-modal', 'closing');
        ordersModal?.classList.add('active');
        document.body.style.overflow = 'hidden';
        requestAnimationFrame(() => StoreUI.animateModalContent?.(modalBody));
        if (this._orderTrackingTimer) clearInterval(this._orderTrackingTimer);
        this._orderTrackingTimer = setInterval(() => {
            if (!ordersModal?.classList.contains('active') || !modalBody?.querySelector('.saved-order-card')) {
                clearInterval(this._orderTrackingTimer);
                this._orderTrackingTimer = null;
                return;
            }
            modalBody.querySelectorAll('.saved-order-card button[data-code]').forEach(button => {
                if (!button.disabled) void this.consultarEstadoPedido(button);
            });
        }, 3 * 60 * 1000);
    },

    async consultarEstadoPedido(button) {
        if (!button || button.disabled) return;
        const code = button.dataset.code || '';
        const store = button.dataset.store || '';
        if (!/^[A-F0-9]{16}$/.test(code) || !/^[a-zA-Z0-9_-]{1,80}$/.test(store)) return;
        const card = button.closest('.saved-order-card');
        const status = card?.querySelector('.saved-order-status');
        const previousText = button.textContent;
        button.disabled = true;
        button.textContent = 'Consultando…';
        try {
            const params = new URLSearchParams({ codigo: code, tienda: store });
            const response = await fetch('/api/seguimiento-pedido?' + params.toString(), { cache: 'no-store' });
            const result = await response.json().catch(() => ({}));
            if (!response.ok || result.success !== true || !result.pedido) {
                throw new Error(result.error || 'No se pudo consultar el pedido.');
            }
            const order = result.pedido;
            const states = { pendiente: 'Pendiente', confirmado: 'Confirmado', listo_para_recoger: 'Preparando entrega', enviado: 'En camino', entregado: 'Entregado' };
            const label = states[order.estado] || 'En proceso';
            const updated = order.actualizado ? new Date(order.actualizado).toLocaleString('es-ES', { hour12: true }) : 'No disponible';
            if (status) {
                let statusLine = status.querySelector('.saved-order-status-line');
                if (!statusLine) {
                    statusLine = document.createElement('div');
                    statusLine.className = 'saved-order-status-line';
                    status.replaceChildren(statusLine);
                }
                statusLine.textContent = 'Estado: ' + label + ' · Última actualización: ' + updated;

                const validPoints = Array.isArray(order.recorrido) ? order.recorrido.filter(point =>
                    Number.isFinite(Number(point?.latitud)) && Number.isFinite(Number(point?.longitud)) &&
                    Number(point.latitud) >= -90 && Number(point.latitud) <= 90 &&
                    Number(point.longitud) >= -180 && Number(point.longitud) <= 180
                ).slice(-120) : [];
                if (order.ubicacion &&
                    Number.isFinite(Number(order.ubicacion.latitud)) &&
                    Number.isFinite(Number(order.ubicacion.longitud)) &&
                    order.estado !== 'entregado') {
                    if (!validPoints.length) validPoints.push(order.ubicacion);
                    let mapWrap = status.querySelector('.np-courier-map-wrap');
                    if (!mapWrap) {
                        mapWrap = document.createElement('section');
                        mapWrap.className = 'np-courier-map-wrap';
                        mapWrap.style.cssText = 'margin-top:12px;padding:12px;border:1px solid #dcebf7;border-radius:15px;background:linear-gradient(145deg,#fff,#f2f8fc);box-shadow:0 8px 22px rgba(12,45,72,.07);';
                        const heading = document.createElement('div');
                        heading.textContent = 'Mensajero en camino';
                        heading.style.cssText = 'font-weight:800;color:#0c2d48;margin-bottom:3px;';
                        const caption = document.createElement('div');
                        caption.className = 'np-courier-map-caption';
                        caption.style.cssText = 'font-size:.78rem;color:#64788b;margin-bottom:10px;';
                        const mapCanvas = document.createElement('div');
                        mapCanvas.className = 'np-courier-map-canvas';
                        mapCanvas.setAttribute('aria-label', 'Mapa en directo con la ubicación del mensajero y su recorrido');
                        const mapLink = document.createElement('a');
                        mapLink.className = 'np-courier-map-link';
                        mapLink.target = '_blank';
                        mapLink.rel = 'noopener noreferrer';
                        mapLink.textContent = 'Abrir mapa completo';
                        mapLink.style.cssText = 'display:inline-block;margin-top:9px;font-size:.82rem;font-weight:700;color:#0284c7;';
                        mapWrap.append(heading, caption, mapCanvas, mapLink);
                        status.append(mapWrap);
                    }
                    const latest = validPoints[validPoints.length - 1];
                    const mapCaption = mapWrap.querySelector('.np-courier-map-caption');
                    const mapLink = mapWrap.querySelector('.np-courier-map-link');
                    mapCaption.textContent = 'Ubicación actualizada: ' + new Date(latest.registrada || Date.now()).toLocaleTimeString('es-ES', { hour12: true }) + ' · El marcador sigue las posiciones GPS recibidas.';
                    mapLink.href = 'https://www.openstreetmap.org/?mlat=' + encodeURIComponent(latest.latitud) + '&mlon=' + encodeURIComponent(latest.longitud) + '#map=17/' + encodeURIComponent(latest.latitud) + '/' + encodeURIComponent(latest.longitud);
                    const mapCanvas = mapWrap.querySelector('.np-courier-map-canvas');
                    if (window.NPCourierMap) {
                        window.NPCourierMap.update(mapCanvas, validPoints.map(point => [Number(point.latitud), Number(point.longitud)]))
                            .catch(error => { mapCaption.textContent = error.message || 'No se pudo cargar el mapa.'; });
                    } else {
                        mapCaption.textContent = 'El mapa todavía no está disponible. Comprueba tu conexión.';
                    }
                } else {
                    const oldMap = status.querySelector('.np-courier-map-wrap');
                    if (oldMap) {
                        window.NPCourierMap?.destroy(oldMap.querySelector('.np-courier-map-canvas'));
                        oldMap.remove();
                    }
                }
            }
        } catch (error) {
            if (status) {
                const oldMap = status.querySelector('.np-courier-map-wrap');
                if (oldMap) {
                    window.NPCourierMap?.destroy(oldMap.querySelector('.np-courier-map-canvas'));
                    oldMap.remove();
                }
                status.textContent = error.message || 'No se pudo consultar el pedido.';
            }
        } finally {
            button.disabled = false;
            button.textContent = previousText;
        }
    },

    async activarAvisosPedido(button) {
        if (!button || button.disabled) return;
        const orderId = Number(button.dataset.orderId);
        const code = button.dataset.code || '';
        const store = button.dataset.store || '';
        const card = button.closest('.saved-order-card');
        const status = card?.querySelector('.saved-order-status');
        const originalText = button.textContent;
        if (!Number.isSafeInteger(orderId) || orderId <= 0 || !/^[A-F0-9]{16}$/.test(code) || !/^[a-zA-Z0-9_-]{1,80}$/.test(store)) return;
        if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
            if (status) status.textContent = 'Este navegador no admite notificaciones push.';
            return;
        }
        if (!window.isSecureContext) {
            if (status) status.textContent = 'Las notificaciones requieren una conexión segura HTTPS.';
            return;
        }
        if (Notification.permission === 'denied') {
            if (status) status.textContent = 'Las notificaciones están bloqueadas. Actívalas en los permisos del navegador.';
            return;
        }
        button.disabled = true;
        button.textContent = 'Activando…';
        try {
            const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
            if (permission !== 'granted') throw new Error('No se concedió permiso para mostrar notificaciones.');

            let registration = await navigator.serviceWorker.getRegistration('/');
            if (!registration || new URL(registration.scope).pathname !== '/') {
                registration = await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' });
            }
            await registration.update();
            if (!registration.active) {
                const worker = registration.installing || registration.waiting;
                if (!worker) throw new Error('No se pudo iniciar el servicio de notificaciones. Recarga la tienda e inténtalo de nuevo.');
                await new Promise((resolve, reject) => {
                    const onChange = () => {
                        if (worker.state === 'activated') { worker.removeEventListener('statechange', onChange); resolve(); }
                        else if (worker.state === 'redundant') { worker.removeEventListener('statechange', onChange); reject(new Error('No se pudo activar el servicio de notificaciones.')); }
                    };
                    worker.addEventListener('statechange', onChange);
                    onChange();
                });
            }

            let subscription = await registration.pushManager.getSubscription();
            if (!subscription) {
                const keyResponse = await fetch('/api/push/public-key', { cache: 'no-store' });
                const keyData = await keyResponse.json().catch(() => ({}));
                if (!keyResponse.ok || typeof keyData.publicKey !== 'string' || !keyData.publicKey) {
                    throw new Error('No se pudo obtener la clave pública de notificaciones.');
                }
                const padding = '='.repeat((4 - keyData.publicKey.length % 4) % 4);
                const raw = atob(keyData.publicKey.replace(/-/g, '+').replace(/_/g, '/') + padding);
                const applicationServerKey = Uint8Array.from(raw, char => char.charCodeAt(0));
                subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
            }

            const params = new URLSearchParams({ codigo: code, tienda: store });
            const response = await fetch(`/api/pedidos/${orderId}/push-subscription?${params.toString()}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'same-origin',
                cache: 'no-store',
                body: JSON.stringify({ subscription: subscription.toJSON() })
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok || result.success !== true) throw new Error(result.error || 'No se pudieron guardar los avisos.');
            if (status) status.textContent = 'Avisos activados. Recibirás una notificación cuando cambie el estado de este pedido.';
            button.textContent = 'Avisos activados';
        } catch (error) {
            if (status) status.textContent = error.message || 'No se pudieron activar los avisos.';
            button.textContent = originalText;
            button.disabled = false;
        }
    },

    async abrirMiPerfil() {
        if (this._profileOpening) return;
        this._profileOpening = true;
        this.toggleMenu(false);
        this.toggleCart(false);
        const modal = document.getElementById('productModal');
        const modalBody = document.getElementById('modalBody');
        if (!modal || !modalBody) { this._profileOpening = false; return; }
        if (this._productModalCloseTimer) window.clearTimeout(this._productModalCloseTimer);
        modal.classList.remove('closing');

        modal.classList.add('profile-modal');
        modalBody.innerHTML = '<section class="profile-loading" role="status" aria-live="polite"><span></span><p>Comprobando tu cuenta…</p></section>';
        modal.classList.add('active');
        document.body.style.overflow = 'hidden';

        try {
            if (!window.supabaseClient?.auth) {
                if (typeof window.initSupabase !== 'function') {
                    throw new Error('La configuración de autenticación no está disponible.');
                }
                await window.initSupabase();
            }
            if (!window.supabaseClient?.auth) {
                throw new Error('No se pudo iniciar la conexión segura.');
            }

            const { data: { session }, error: sessionError } = await window.supabaseClient.auth.getSession();
            if (sessionError) throw sessionError;
            let user = null;
            if (session?.access_token) {
                const { data, error } = await window.supabaseClient.auth.getUser(session.access_token);
                if (error) throw error;
                user = data?.user || null;
            }
            try { currentUser = user || null; } catch (_) {}

            let accountStores = [];
            let centralToken = '';
            let hasCentralSession = false;
            try {
                centralToken = localStorage.getItem('superadminToken') || '';
                const centralExpiry = Number(localStorage.getItem('superadminExpiry') || 0);
                hasCentralSession = Boolean(centralToken && Number.isFinite(centralExpiry) && centralExpiry > Date.now());
            } catch (_) {}

            if (user || hasCentralSession) {
                const accessToken = hasCentralSession ? centralToken : session?.access_token;
                if (!accessToken) throw new Error('Tu sesión ha caducado. Vuelve a iniciar sesión.');
                const response = await fetch('/api/mis-tiendas', {
                    cache: 'no-store',
                    headers: { Authorization: `Bearer ${accessToken}` }
                });
                if (!response.ok) {
                    const errorData = await response.json().catch(() => ({}));
                    throw new Error(errorData.error || 'No se pudieron consultar tus negocios.');
                }
                const storesData = await response.json();
                if (storesData.success && Array.isArray(storesData.stores)) {
                    accountStores = storesData.stores.filter(store =>
                        store && typeof store.id === 'string' &&
                        /^[a-zA-Z0-9_-]{1,80}$/.test(store.id)
                    );
                }
            }

            const escape = value => StoreUtils.escapeHtml(String(value ?? ''));
            const accountName = user
                ? (user.user_metadata?.full_name || user.user_metadata?.name || user.email || 'Usuario registrado')
                : (hasCentralSession ? 'Administración Central' : 'Invitado');
            const accountEmail = user?.email || '';
            const avatarRaw = user?.user_metadata?.avatar_url || user?.user_metadata?.picture || '';
            const avatarUrl = avatarRaw ? StoreUtils.safeImageUrl(avatarRaw, '') : '';
            const avatarHtml = avatarUrl
                ? `<img class="profile-user-avatar" src="${escape(avatarUrl)}" alt="Foto de perfil" referrerpolicy="no-referrer">`
                : '<span class="profile-user-avatar profile-user-avatar-fallback"><i class="fas fa-user"></i></span>';

            if (accountStores.length) {
                const storeButtons = accountStores.map((store, index) => {
                    const storeId = String(store.id || '');
                    const storeName = escape(store.nombre || storeId);
                    const storeType = store.configuracion?.tipo === 'reserva' ? 'Reservas' : 'Tienda comercial';
                    const buttonLabel = accountStores.length === 1 ? 'Entrar a mi panel' : 'Administrar esta tienda';
                    const storeAccess = store.admin_managed === true ? 'Administración central' : 'Cuenta propietaria';
                    return `
                        <button type="button" class="profile-open-dashboard profile-store-dashboard" data-store-id="${escape(storeId)}">
                            <span><strong>${storeName}</strong><small>${storeType} · ${storeAccess}</small></span>
                            <span>${buttonLabel} <i class="fas fa-arrow-right"></i></span>
                        </button>`;
                }).join('');
                modalBody.innerHTML = `
                    <section class="profile-entry profile-entry-authenticated">
                        <button type="button" class="profile-close" onclick="StoreApp.closeProductModal()" aria-label="Cerrar perfil"><i class="fas fa-times"></i></button>
                        <div class="profile-user-heading">${avatarHtml}<div><span class="profile-entry-kicker">MI CUENTA</span><h2>${escape(accountName)}</h2><p>${escape(accountEmail)}</p></div></div>
                        <div class="profile-store-list">
                            <span class="profile-entry-kicker">${accountStores.length > 1 ? 'MIS NEGOCIOS' : 'MI NEGOCIO'}</span>
                            ${storeButtons}
                        </div>
                    </section>`;
                modalBody.querySelectorAll('[data-store-id]').forEach(button => {
                    button.addEventListener('click', () => {
                        const storeId = String(button.dataset.storeId || '');
                        if (!/^[a-zA-Z0-9_-]{1,80}$/.test(storeId)) {
                            StoreUI.showToast('No se pudo validar el negocio vinculado.', 'error');
                            return;
                        }
                        window.location.assign(`/admin-cliente?tienda=${encodeURIComponent(storeId)}`);
                    });
                });
                return;
            }

            const accountLine = user
                ? `<p class="profile-account-line"><i class="fas fa-circle-check"></i> Sesión iniciada como ${escape(accountEmail || 'usuario registrado')}</p>`
                : (hasCentralSession
                    ? '<p class="profile-account-line"><i class="fas fa-shield-halved"></i> Sesión de Administración Central verificada.</p>'
                    : '<p class="profile-account-line profile-account-guest"><i class="fas fa-user-lock"></i> Puedes registrarte como miembro con Google.</p>');

            if (user) {
                modalBody.innerHTML = `
                    <section class="profile-entry profile-entry-member" role="dialog" aria-labelledby="profileMemberTitle">
                        <button type="button" class="profile-close" onclick="StoreApp.closeProductModal()" aria-label="Cerrar perfil"><i class="fas fa-times"></i></button>
                        <div class="profile-user-heading">${avatarHtml}<div><span class="profile-entry-kicker">CUENTA DE MIEMBRO</span><h2>${escape(accountName)}</h2><p>${escape(accountEmail)}</p></div></div>
                        <div class="profile-entry-mark"><i class="fas fa-star"></i></div>
                        <span class="profile-entry-kicker">MIEMBRO ACTIVO</span>
                        <h2 id="profileMemberTitle">Tu espacio de cliente</h2>
                        <p class="profile-entry-description">Ya puedes explorar las tiendas, solicitar reservas y valorar los servicios con cinco estrellas después de iniciar sesión.</p>
                        ${accountLine}
                        <div class="profile-entry-options profile-entry-confirmation">
                            <button type="button" class="profile-plan-option profile-plan-paid" id="profileCreateBusiness">
                                <span class="profile-plan-icon"><i class="fas fa-store"></i></span>
                                <span class="profile-plan-copy"><strong>Crear mi propio negocio</strong><small>Consultar planes y abrir una tienda</small></span>
                                <i class="fas fa-arrow-right profile-plan-arrow"></i>
                            </button>
                            <button type="button" class="profile-plan-option profile-plan-free" id="profileLeave">
                                <span class="profile-plan-icon"><i class="fas fa-arrow-left"></i></span>
                                <span class="profile-plan-copy"><strong>Volver a la tienda</strong><small>Continuar como miembro</small></span>
                                <i class="fas fa-chevron-right profile-plan-arrow"></i>
                            </button>
                        </div>
                        <p class="profile-entry-footnote"><i class="fas fa-shield-halved"></i> Ser miembro no concede acceso de administrador ni permisos sobre tiendas ajenas.</p>
                    </section>`;
            } else {
                modalBody.innerHTML = `
                    <section class="profile-entry profile-entry-restricted" role="dialog" aria-labelledby="profileRestrictedTitle" aria-describedby="profileRestrictedDescription">
                        <button type="button" class="profile-close" onclick="StoreApp.closeProductModal()" aria-label="Cerrar perfil"><i class="fas fa-times"></i></button>
                        <div class="profile-user-heading">${avatarHtml}<div><span class="profile-entry-kicker">ACCESO AL PERFIL</span><h2>${escape(accountName)}</h2><p>${escape(accountEmail || 'Cuenta sin iniciar sesión')}</p></div></div>
                        <div class="profile-entry-mark"><i class="fas fa-user"></i></div>
                        <span class="profile-entry-kicker">CUENTA DE CLIENTE</span>
                        <h2 id="profileRestrictedTitle">Únete como miembro</h2>
                        <p class="profile-entry-description" id="profileRestrictedDescription">Regístrate con Google para reservar servicios y valorar tus experiencias con cinco estrellas. No necesitas crear un negocio.</p>
                        ${accountLine}
                        <div class="profile-entry-options profile-entry-confirmation">
                            <button type="button" class="profile-plan-option profile-plan-paid" id="profileMemberLogin">
                                <span class="profile-plan-icon"><i class="fab fa-google"></i></span>
                                <span class="profile-plan-copy"><strong>Registrarme como miembro</strong><small>Continuar con Google</small></span>
                                <i class="fas fa-arrow-right profile-plan-arrow"></i>
                            </button>
                            <button type="button" class="profile-plan-option profile-plan-free" id="profileCreateBusiness">
                                <span class="profile-plan-icon"><i class="fas fa-store"></i></span>
                                <span class="profile-plan-copy"><strong>Crear un negocio</strong><small>Ver los planes disponibles</small></span>
                                <i class="fas fa-chevron-right profile-plan-arrow"></i>
                            </button>
                        </div>
                        <p class="profile-entry-footnote"><i class="fas fa-shield-halved"></i> La cuenta de miembro no obtiene permisos de propietario ni de administración.</p>
                    </section>`;
            }
            document.getElementById('profileCreateBusiness')?.addEventListener('click', () => {
                this.closeProductModal();
                openOverlay('plans');
            });
            document.getElementById('profileMemberLogin')?.addEventListener('click', () => window.loginConGoogleMember?.());
            document.getElementById('profileLeave')?.addEventListener('click', () => this.closeProductModal());
        } catch (error) {
            modalBody.innerHTML = `<div class="profile-error"><button type="button" class="profile-close" onclick="StoreApp.closeProductModal()" aria-label="Cerrar perfil"><i class="fas fa-times"></i></button><i class="fas fa-triangle-exclamation"></i><h2>No pudimos abrir tu perfil</h2><p>${StoreUtils.escapeHtml(error.message || 'Inténtalo nuevamente.')}</p><button type="button" onclick="StoreApp.abrirMiPerfil()">Reintentar</button></div>`;
        } finally {
            this._profileOpening = false;
            requestAnimationFrame(() => StoreUI.animateModalContent?.(modalBody));
        }
    },

    // ============================================================
    // CARRITO
    // ============================================================
    addToCartFromModal(id) {
        if (this.isBookingMode || this.storeReadOnly) return;
        const qty = Math.max(1, parseInt(document.getElementById('modalQty')?.innerText || 1, 10) || 1);
        const sourceImage = document.querySelector('#modalBody .modal-product-image img');
        const addButton = document.querySelector('#modalBody .modal-btn-add');
        const modalCartIcon = addButton?.querySelector('i');
        if (!this.addToCart(id, qty, sourceImage, modalCartIcon)) return;
        if (addButton) addButton.disabled = true;
        // Mantiene el modal visible mientras el producto llega al icono Añadir.
        window.setTimeout(() => this.closeProductModal(), 820);
    },

    addToCartFromCard(id, btn) {
        if (this.isBookingMode || this.storeReadOnly) return;
        const sourceImage = btn.closest('.producto-card')?.querySelector('.card-img-wrapper img');
        this.addToCart(id, 1, sourceImage);
        const orig = btn.innerHTML;
        btn.innerHTML = '<i class="fas fa-check"></i><span>Añadido</span>';
        btn.style.background = 'var(--success)'; btn.style.color = 'white';
        setTimeout(() => { btn.innerHTML = orig; btn.style.background = ''; btn.style.color = ''; }, 1200);
    },

    animateProductIntoCart(product, sourceImage, targetElement = null) {
        const cartButton = targetElement ? targetElement.closest('.modal-btn-add') : document.getElementById(window.matchMedia('(min-width:700px)').matches ? 'cartBtnDesktop' : 'cartBtn');
        const target = targetElement || cartButton?.querySelector('i');
        if (!cartButton || !target || !sourceImage?.getBoundingClientRect || !window.Element.prototype.animate) return false;
        const from = sourceImage.getBoundingClientRect();
        const to = target.getBoundingClientRect();
        if (!from.width || !from.height || !to.width || !to.height) return false;

        const flyer = document.createElement('img');
        const imageScale = Math.min(1, 140 / Math.max(from.width, from.height));
        const flyerWidth = from.width * imageScale;
        const flyerHeight = from.height * imageScale;
        flyer.className = 'cart-product-flight';
        flyer.src = sourceImage.currentSrc || sourceImage.src;
        flyer.alt = '';
        flyer.setAttribute('aria-hidden', 'true');
        Object.assign(flyer.style, {
            position: 'fixed', left: `${from.left + (from.width - flyerWidth) / 2}px`, top: `${from.top + (from.height - flyerHeight) / 2}px`,
            width: `${flyerWidth}px`, height: `${flyerHeight}px`,
            objectFit: 'contain', borderRadius: '12px', zIndex: '10001', pointerEvents: 'none',
            margin: '0', padding: '0', boxShadow: '0 12px 30px rgba(4,25,45,.28)',
            transformOrigin: 'center center'
        });
        document.body.appendChild(flyer);
        const animationClass = targetElement ? 'modal-cart-animating' : 'cart-animating';
        cartButton.classList.remove(animationClass);
        void cartButton.offsetWidth;
        cartButton.classList.add(animationClass);
        const startX = from.left + from.width / 2;
        const startY = from.top + from.height / 2;
        const endX = to.left + to.width / 2;
        const endY = to.top + to.height / 2;
        const dx = endX - startX;
        const dy = endY - startY;
        const scale = Math.max(.12, Math.min(.24, 28 / Math.max(from.width, from.height)));
        const animation = flyer.animate([
            { transform: 'translate(0,0) scale(1) rotate(0deg)', opacity: 1, borderRadius: '12px' },
            { transform: `translate(${dx * .42}px,${dy * .28 - 70}px) scale(.72) rotate(-9deg)`, opacity: 1, offset: .48 },
            { transform: `translate(${dx}px,${dy}px) scale(${scale}) rotate(12deg)`, opacity: .15, borderRadius: '50%'}
        ], { duration: 680, easing: 'cubic-bezier(.22,.75,.25,1)', fill: 'forwards' });
        animation.finished.catch(() => {}).finally(() => flyer.remove());
        window.setTimeout(() => cartButton.classList.remove(animationClass), 760);
        return true;
    },

    addToCart(id, qty, sourceImage = null, targetElement = null) {
        if (this.isBookingMode || this.storeReadOnly) return false;
        const p = this.products.find(x => x.id == id);
        if (!p) return false;
        const r = Cart.add(p, qty);
        if (r.success) {
            StoreUI.updateCartUI();
            this.toggleCart(false);
            this.animateProductIntoCart(p, sourceImage, targetElement);
            StoreUI.showToast(`${StoreUtils.escapeHtml(p.nombre)} agregado`);
            return true;
        }
        StoreUI.showToast(r.message, 'error');
        return false;
    },

    modifyCartQty(idx, delta) {
        if (this.isBookingMode) return;
        const r = Cart.modifyQty(idx, delta);
        if (r.success) StoreUI.updateCartUI();
        else StoreUI.showToast(r.message, 'error');
    },

    removeFromCart(idx) {
        if (this.isBookingMode) return;
        Cart.remove(idx);
        StoreUI.updateCartUI();
        StoreUI.showToast('Eliminado');
    },

    // ============================================================
    // CHECKOUT
    // ============================================================
    async showCheckoutForm() {
        if (this.isBookingMode || this.storeReadOnly) return;
        if (window.StoreOffline && !window.StoreOffline.requireConnection('continuar con la compra')) return;
        if (navigator.onLine === false) return;
        if (!Cart.items.length) { StoreUI.showToast('Agrega productos', 'error'); return; }

        const checkoutView = document.getElementById('checkoutFormView');
        const authGate = document.getElementById('checkoutAuthGate');
        const checkoutFields = document.getElementById('checkoutFields');
        const cartItemsView = document.getElementById('cartItemsView');
        if (!checkoutView || !authGate || !checkoutFields || !cartItemsView) {
            StoreUI.showToast('No se pudo abrir el formulario de pedido. Recarga la tienda e inténtalo nuevamente.', 'error');
            return;
        }

        cartItemsView.style.display = 'none';
        checkoutView.style.display = 'block';
        document.getElementById('orderSharePanel')?.remove();

        let session = null;
        try {
            // No consultar getSession() hasta que el cliente de Supabase esté listo.
            if (!window.supabaseClient?.auth) {
                if (typeof window.initSupabase !== 'function') {
                    throw new Error('La autenticación todavía no está disponible.');
                }
                await window.initSupabase();
            }
            const { data, error } = await window.supabaseClient.auth.getSession();
            if (error) throw error;
            session = data?.session || null;
        } catch (error) {
            if (error instanceof TypeError) window.StoreOffline?.notifyNetworkFailure();
            if (authGate) authGate.style.display = 'block';
            if (checkoutFields) checkoutFields.style.display = 'none';
            let status = document.getElementById('checkoutAuthError');
            if (!status) {
                status = document.createElement('p');
                status.id = 'checkoutAuthError';
                status.setAttribute('role', 'alert');
                status.style.cssText = 'margin:0 0 14px;color:#B42318;font-size:.85rem;';
                authGate.insertBefore(status, authGate.firstChild);
            }
            status.textContent = 'No pudimos verificar tu sesión. Comprueba tu conexión y vuelve a intentarlo.';
            console.error('[Checkout] No se pudo verificar la sesión del cliente:', error?.message || 'AUTH_ERROR');
            return;
        }

        const authError = document.getElementById('checkoutAuthError');
        authError?.remove();
        if (!session?.access_token) {
            authGate.style.display = 'block';
            checkoutFields.style.display = 'none';
            return;
        }
        if (authGate) authGate.style.display = 'none';
        if (checkoutFields) checkoutFields.style.display = 'block';
        const req = Cart.items.some(item => {
            const p = this.products.find(x => String(x.id) === String(item.id));
            return p && (p.requiere_carnet === true || p.requiere_carnet === 'true');
        });
        const cg = document.getElementById('cliCarnetGroup');
        if (cg) cg.style.display = req ? 'block' : 'none';
        if (!req) { const el = document.getElementById('cliCarnet'); if (el) el.value = ''; }
        const opticalEnabled = this.storeConfig?.tipo_negocio === 'optica' && this.storeConfig?.modulo_optica === true;
        const opticalNote = document.getElementById('opticalWhatsAppRecipeNote');
        if (opticalNote) opticalNote.style.display = opticalEnabled ? 'block' : 'none';
        const metodosRaw = this.storeConfig?.metodos_pago;
        const metodos = Array.isArray(metodosRaw)
            ? [...new Set(metodosRaw.map(m => String(m).trim()).filter(m => m && m.length <= 40))]
            : ['Efectivo'];
        const container = document.getElementById('paymentMethodsContainer');
        if (container) {
            container.innerHTML = metodos.map(m => {
                const safeMethod = StoreUtils.escapeHtml(m);
                return `<label class="payment-option" style="display:flex;align-items:center;gap:6px;margin-bottom:8px;"><input type="radio" name="paymentMethod" value="${safeMethod}" ${m === 'Efectivo' ? 'checked' : ''}> ${safeMethod}</label>`;
            }).join('');
            container.querySelectorAll('input[name="paymentMethod"]').forEach(input => {
                input.addEventListener('change', () => this.updatePaymentDetails(input.value));
            });
            const def = metodos.includes('Efectivo') ? 'Efectivo' : metodos[0];
            if (def) this.updatePaymentDetails(def);
        }
    },

    updatePaymentDetails(metodo) {
        const box = document.getElementById('paymentDetailsBox');
        const ti = document.getElementById('transferInfo');
        const ci = document.getElementById('cardQrInfo');
        if (!box) return;
        if (ti) ti.style.display = 'none';
        if (ci) ci.style.display = 'none';
        if (metodo === 'Transferencia') {
            box.style.display = 'block';
            if (ti) ti.style.display = 'block';
            const el = document.getElementById('transferCardNumber');
            if (el) el.innerText = this.storeConfig?.datos_bancarios?.numero_tarjeta || 'No configurado';
        } else if (metodo === 'Tarjeta') {
            box.style.display = 'block';
            if (ci) ci.style.display = 'block';
            const el = document.getElementById('qrImage');
            if (el) el.src = StoreUtils.safeImageUrl(this.storeConfig?.datos_bancarios?.qr_tarjeta, 'https://via.placeholder.com/150');
        } else { box.style.display = 'none'; }
    },

    cancelarCheckout() {
        document.getElementById('cartItemsView').style.display = 'flex';
        document.getElementById('checkoutFormView').style.display = 'none';
        ['cliName', 'cliPhone', 'cliCarnet', 'cliAddress'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
    },

    async enviarPedido() {
        if (this.isBookingMode || this.storeReadOnly) return;
        if (window.StoreOffline && !window.StoreOffline.requireConnection('confirmar una compra')) return;
        if (navigator.onLine === false) return;
        const nombre = document.getElementById('cliName')?.value?.trim() || '';
        const telefono = document.getElementById('cliPhone')?.value?.trim() || '';
        const direccion = document.getElementById('cliAddress')?.value?.trim() || '';
        const req = Cart.items.some(item => {
            const p = this.products.find(x => String(x.id) === String(item.id));
            return p && (p.requiere_carnet === true || p.requiere_carnet === 'true');
        });
        const carnet = req ? (document.getElementById('cliCarnet')?.value?.trim() || '') : '';
        if (!nombre || !telefono || !direccion) { StoreUI.showToast('Todos obligatorios', 'error'); return; }
        if (req && !carnet) { StoreUI.showToast('Carnet obligatorio', 'error'); return; }
        const metodoPago = document.querySelector('input[name="paymentMethod"]:checked')?.value || 'Efectivo';
        const btn = document.getElementById('btnConfirmarPedido');
        const orig = btn.innerHTML;
        const modo = this.storeConfig?.notificaciones_modo || 'admin';
        const opticalEnabled = this.storeConfig?.tipo_negocio === 'optica' && this.storeConfig?.modulo_optica === true;
        // iOS Safari puede bloquear una pestaña abierta después de operaciones async.
        // Reservamos la pestaña durante el gesto original del usuario.
        let whatsappWindow = null;
        if (modo === 'whatsapp' || modo === 'ambos' || opticalEnabled) {
            whatsappWindow = window.open('about:blank', '_blank');
        }
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Procesando...';
        btn.disabled = true;
        try {
            const total = Cart.getTotal();
            // La receta se adjunta manualmente en WhatsApp; el pedido no depende de una carga.
            const payload = {
                tienda: this.currentStore, nombre, telefono, carnet: carnet || null, direccion,
                // El servidor recupera imagen y precio desde Supabase; no enviar imágenes al endpoint.
                items: Cart.items.map(i => ({ id: i.id, qty: i.qty })),
                total: parseFloat(total.toFixed(2)), moneda: StoreUI.currentCurrency, metodoPago
            };

            // La misma cesta/datos reutilizan la clave si la respuesta se pierde.
            // Un cambio real en el pedido genera una clave nueva.
            const fingerprint = JSON.stringify({
                tienda: payload.tienda, nombre: payload.nombre, telefono: payload.telefono,
                carnet: payload.carnet, direccion: payload.direccion, items: payload.items,
                moneda: payload.moneda, metodoPago: payload.metodoPago
            });
            // Persistir solo un hash SHA-256 del contenido, nunca nombre, teléfono,
            // dirección o carnet del cliente en sessionStorage.
            if (!window.crypto?.subtle || !window.crypto?.getRandomValues) {
                throw new Error('No se puede proteger la solicitud en este navegador. Actualiza el navegador e inténtalo nuevamente.');
            }
            const fingerprintBytes = new TextEncoder().encode(fingerprint);
            const fingerprintDigest = await window.crypto.subtle.digest('SHA-256', fingerprintBytes);
            const fingerprintHash = Array.from(new Uint8Array(fingerprintDigest), b => b.toString(16).padStart(2, '0')).join('');
            const storageKey = 'fg_pending_order_' + this.currentStore;
            let pending = null;
            try { pending = JSON.parse(sessionStorage.getItem(storageKey) || 'null'); } catch (_) {}
            if (!pending || pending.fingerprintHash !== fingerprintHash || !/^[A-F0-9]{16}$/.test(pending.code || '')) {
                pending = this._pendingOrderAttempt;
            }
            if (!pending || pending.fingerprintHash !== fingerprintHash || !/^[A-F0-9]{16}$/.test(pending.code || '')) {
                const bytes = new Uint8Array(8);
                window.crypto.getRandomValues(bytes);
                const code = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
                pending = { fingerprintHash, code };
            }
            // La memoria cubre navegadores que bloquean sessionStorage durante la sesión actual.
            this._pendingOrderAttempt = pending;
            try { sessionStorage.setItem(storageKey, JSON.stringify(pending)); } catch (_) {}
            payload.codigoCliente = pending.code;

            const data = await StoreAPI.crearPedido(payload);
            if (data.success) {
                try { sessionStorage.removeItem('fg_pending_order_' + this.currentStore); } catch (_) {}
                this._pendingOrderAttempt = null;
                const totalConfirmado = Number.isFinite(Number(data.totalDisplay)) ? Number(data.totalDisplay) : total;
                const trackingCode = typeof data.codigoCliente === 'string' && /^[A-F0-9]{16}$/i.test(data.codigoCliente)
                    ? data.codigoCliente.toUpperCase() : '';
                const savedOrders = StoreUI.readLocalJSON('mis_pedidos_fg', []);
                let saved = Array.isArray(savedOrders) ? savedOrders : [];
                if (trackingCode) saved.push({ id: data.orderId, code: trackingCode, store: this.currentStore, date: Date.now() });
                localStorage.setItem('mis_pedidos_fg', JSON.stringify(saved));
                localStorage.setItem('fg_new_order', 'true');
                this.updateNotificationBadge();
                StoreUI.showToast(`¡Pedido #${data.orderId}!`);
                alert(`✅ ¡Compra exitosa!\n\nCódigo de seguimiento: ${trackingCode || 'No disponible'}\n\nGuárdalo para consultar tu pedido.`);
                this.cancelarCheckout();
                this.toggleCart(false);

                // El pedido ya está guardado. La entrega a WhatsApp es un paso independiente:
                // Web Share requiere un gesto reciente del usuario y no debe invalidar el pedido.
                let whatsappUrl = '';
                let whatsappMessage = '';
                let waPhone = '';
                if ((modo === 'whatsapp' || modo === 'ambos' || opticalEnabled) && data.whatsapp_destino) {
                    const orderItems = Array.isArray(data.items) ? data.items : payload.items;
                    const waDigits = String(data.whatsapp_destino).replace(/\D/g, '');
                    waPhone = waDigits.length === 8 ? `53${waDigits}` : waDigits;
                    if (waPhone.length >= 7 && waPhone.length <= 15) {
                        const imageLinks = [];
                        orderItems.forEach(item => {
                            const image = typeof item.imagen === 'string' ? item.imagen.trim() : '';
                            if (/^https?:\/\//i.test(image)) {
                                try {
                                    const parsedImage = new URL(image);
                                    if (parsedImage.protocol === 'https:' && !parsedImage.username && !parsedImage.password) {
                                        imageLinks.push(`Imagen de ${String(item.nombre || 'producto').slice(0, 100)}: ${parsedImage.href}`);
                                    }
                                } catch (_) {}
                            }
                        });
                        const itemsText = orderItems.map(item =>
                            `• ${String(item.nombre || 'Producto').slice(0, 100)} x${Number(item.qty)} — ${(Number(item.precio) * Number(item.qty)).toFixed(2)} ${data.moneda || StoreUI.currentCurrency}`
                        ).join('\n');
                        whatsappMessage = [
                            `Hola, deseo confirmar el pedido *#${data.orderId}* de *${String(this.storeInfo?.nombre || this.currentStore).slice(0, 100)}*.`,
                            `Cliente: ${nombre}`,
                            `Teléfono: ${telefono}`,
                            `Dirección: ${direccion}`,
                            `Pedido:\n${itemsText}`,
                            ...imageLinks,
                            opticalEnabled ? 'Enviaré la foto de mi receta por este chat para validar la graduación.' : '',
                            `Total: ${totalConfirmado.toFixed(2)} ${data.moneda || StoreUI.currentCurrency}`,
                            `WhatsApp de la tienda: +${waPhone}`,
                            data.contacto_nombre ? `Atención: ${String(data.contacto_nombre).slice(0, 80)}` : ''
                        ].filter(Boolean).join('\n\n');
                        whatsappUrl = `https://wa.me/${waPhone}?text=${encodeURIComponent(whatsappMessage)}`;
                    }
                }

                Cart.clear(); Cart.items = [];
                localStorage.removeItem(`tienda-fg_cart_${this.currentStore}`);
                StoreUI.updateCartUI();
                if (whatsappUrl) {
                    if (whatsappWindow && !whatsappWindow.closed) {
                        whatsappWindow.location.href = whatsappUrl;
                    } else {
                        // Respaldo para navegadores que bloqueen la pestaña emergente.
                        window.location.assign(whatsappUrl);
                    }
                } else {
                    if (whatsappWindow && !whatsappWindow.closed) whatsappWindow.close();
                    StoreUI.showToast('Pedido guardado en el panel. No hay un WhatsApp válido configurado para esta tienda.', 'warning');
                    btn.style.display = 'flex';
                    btn.innerHTML = 'Pedido guardado';
                    btn.disabled = true;
                }
                ['cliName', 'cliPhone', 'cliCarnet', 'cliAddress'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
            } else throw new Error(data.error || 'Error');
        } catch (e) {
            if (whatsappWindow && !whatsappWindow.closed) whatsappWindow.close();
            if (e instanceof TypeError) window.StoreOffline?.notifyNetworkFailure();
            StoreUI.showToast(e.message || 'Error', 'error');
            btn.style.display = 'flex'; btn.disabled = false; btn.innerHTML = orig;
        }
    },

    // ============================================================
    // CARGA DE TIENDAS Y UI
    // ============================================================
    async loadTiendasMenu() {
        this.storeListLoadFailed = false;
        try {
            const tiendas = await StoreAPI.getTiendasInfo();
            const container = document.getElementById('tiendasList');
            const availableStores = Array.isArray(tiendas) ? tiendas : [];
            if (!availableStores.length) {
                if (container) container.innerHTML = '<p style="text-align:center;">No hay tiendas disponibles</p>';
            }
            // Resolver la tienda predeterminada aunque el contenedor visual del menú no exista.
            if (!this.currentStore && availableStores.length) {
                this.currentStore = availableStores[0].id;
                StoreAPI.init(this.currentStore);
                Cart.init(this.currentStore);
                const url = new URL(window.location);
                url.searchParams.set('tienda', this.currentStore);
                window.history.replaceState({}, '', url);
            }
            if (container && availableStores.length) container.innerHTML = availableStores.map((t, index) => {
                const id = String(t.id || '');
                const name = StoreUtils.escapeHtml(t.nombre || 'Tienda');
                const description = StoreUtils.escapeHtml(t.descripcion || 'Bienvenido a ' + (t.nombre || 'Tienda'));
                const icon = StoreUtils.escapeHtml(t.icono || '🛍️');
                const isCurrent = id === this.currentStore;
                const reviewLabel = t.en_revision ? '<span class="tienda-link-status review">En revisión</span>' : '<span class="tienda-link-status">Disponible</span>';
                return `<a href="/?tienda=${encodeURIComponent(id)}" class="tienda-link ${isCurrent ? 'active' : ''}" style="--menu-index:${Math.min(index, 12)}" ${isCurrent ? 'aria-current="page"' : ''}>
                    <span class="tienda-link-icon" aria-hidden="true">${icon}</span>
                    <span class="tienda-link-copy"><strong>${name}</strong><small>${description}</small><span class="tienda-link-meta">${reviewLabel}${isCurrent ? '<span class="tienda-link-current">Tienda actual</span>' : ''}</span></span>
                    <span class="tienda-link-arrow" aria-hidden="true"><i class="fas fa-arrow-right"></i></span>
                </a>`;
            }).join('');
            const promotedSection = document.getElementById('promotedStoresMenu');
            const promoted = await this.loadPromotedStores();
            this.renderPromotedStores(promotedSection, promoted, false);
        } catch (e) {
            this.storeListLoadFailed = true;
            console.error('[StoreApp] No se pudo cargar el catálogo de tiendas:', e);
            const container = document.getElementById('tiendasList');
            if (container) container.innerHTML = '<p style="text-align:center;">No se pudo conectar con el catálogo. Inténtalo nuevamente.</p>';
        }
    },

    async updateUIForStore() {
        if (!this.currentStore) return;
        try {
            // Pedir tienda: manejar 403/404
            let tiendaResp = null;
            try {
                // 🚨 FIX CRÍTICO: cache: 'no-store' para que el index SIEMPRE reciba la versión
                // más reciente de la tienda (incluido el cambio de tipo venta ↔ reserva).
                // Antes el navegador podía servir una versión cacheada y el cambio de tipo
                // no se reflejaba aunque el admin ya lo hubiera guardado en la BD.
                const r = await fetch(`/api/tiendas/${encodeURIComponent(this.currentStore)}?_t=${Date.now()}`, {
                    cache: 'no-store',
                    headers: { 'Cache-Control': 'no-cache, no-store, must-revalidate' }
                });

                if (r.status === 403) {
                    // 🚨 Pausada por owner → banner con mensaje y contacto
                    const info = await r.json();
                    this.storeInfo = { nombre: info.nombre || this.currentStore, icono: info.icono || '🛒' };
                    this.storeConfig = null;
                    this.showPausadaBanner(info);
                    return;
                }

                if (r.status === 404) {
                    // 🚨 Pausada por admin / vencida / cancelada → no disponible
                    this.showNoDisponible();
                    return;
                }

                if (!r.ok) throw new Error('Error cargando tienda');
                tiendaResp = await r.json();
            } catch (e) { throw e; }

            this.storeInfo = tiendaResp;
            // Compartir está disponible siempre; instalar solo se habilita cuando el navegador emite beforeinstallprompt.
            document.querySelectorAll('[data-store-share]').forEach(button => { button.hidden = false; });
            const brandingImages = tiendaResp.configuracion?.branding || {};
            const shareImage = brandingImages.booking_hero_image
                || brandingImages.booking_banner_image
                || brandingImages.owner_image_url
                || brandingImages.logo_url
                || (typeof tiendaResp.icono === 'string' && /^https:\/\//i.test(tiendaResp.icono) ? tiendaResp.icono : '');
            if (shareImage) {
                document.querySelector('meta[property="og:image"]')?.setAttribute('content', shareImage);
            }
            const seoName = String(tiendaResp.nombre || 'Tienda-FG').trim();
            const seoDescription = String(tiendaResp.descripcion || `Descubre los productos y servicios de ${seoName}.`).trim().slice(0, 160);
            document.title = `${seoName} | Tienda-FG`;
            const descriptionMeta = document.getElementById('metaDescription');
            if (descriptionMeta) descriptionMeta.setAttribute('content', seoDescription);
            document.querySelector('meta[property="og:title"]')?.setAttribute('content', `${seoName} | Tienda-FG`);
            document.querySelector('meta[property="og:description"]')?.setAttribute('content', seoDescription);
            document.querySelector('meta[property="og:url"]')?.setAttribute('content', `${window.location.origin}/?tienda=${encodeURIComponent(this.currentStore)}`);
            let canonical = document.querySelector('link[rel="canonical"]');
            if (!canonical) { canonical = document.createElement('link'); canonical.rel = 'canonical'; document.head.appendChild(canonical); }
            canonical.href = `${window.location.origin}/?tienda=${encodeURIComponent(this.currentStore)}`;
            this.storeReadOnly = tiendaResp.en_revision === true || tiendaResp.publicada === false;
            StoreUI.storeReadOnly = this.storeReadOnly;
            const oldReviewBanner = document.getElementById('revisionBanner');
            if (this.storeReadOnly) this.showRevisionNotice();
            else oldReviewBanner?.remove();
            const cartButton = document.getElementById('cartBtn');
            const desktopCartButton = document.getElementById('cartBtnDesktop');
            if (cartButton) cartButton.style.display = this.storeReadOnly ? 'none' : '';
            if (desktopCartButton) desktopCartButton.style.display = this.storeReadOnly ? 'none' : '';
            // 🚨 FIX CRÍTICO: Usar la configuración que YA viene en la respuesta de /api/tiendas/:id
            // (tiendaResp.configuracion) en vez de hacer una segunda llamada a StoreAPI.getStoreConfig
            // que podía devolver datos stale o no actualizados tras un cambio de tipo.
            // tiendaResp es la fuente de verdad porque acaba de llegarnos del servidor sin caché.
            this.storeConfig = tiendaResp.configuracion || await StoreAPI.getStoreConfig(this.currentStore) || {};
            this.isBookingMode = this.storeConfig?.tipo === 'reserva';
            StoreUI.isBookingMode = this.isBookingMode;
            document.body.classList.toggle('store-sales-template', !this.isBookingMode);
            document.getElementById('bookingInitialShell')?.remove();
            if (this.isBookingMode) {
                StoreUI.renderBookingStorefront([], [], 'todos');
            } else {
                document.getElementById('bookingStorefront')?.remove();
            }
            const storeBackground = ['ivory', 'white', 'black'].includes(this.storeConfig?.appearance?.store_background)
                ? this.storeConfig.appearance.store_background
                : 'ivory';
            document.body.classList.remove('store-theme-ivory', 'store-theme-white', 'store-theme-black');
            if (!this.isBookingMode) document.body.classList.add('store-theme-' + storeBackground);
            // 🚨 FIX CRÍTICO: Usar toggle() en vez de add() para que el body class refleje
            // el estado ACTUAL. Antes solo se agregaba 'modo-reserva' y nunca se quitaba,
            // por lo que al cambiar de reserva → venta el index seguía en modo reserva.
            document.body.classList.toggle('modo-reserva', this.isBookingMode);
            const bottomPlansButton = document.getElementById('bottomPlansBtn');
            if (bottomPlansButton) bottomPlansButton.hidden = false;

            const hn = document.getElementById('headerStoreName');
            const hd = document.getElementById('heroDescription');
            if (hn) hn.innerText = this.storeInfo.nombre || 'Tienda-fg';
            if (hd) hd.innerText = this.storeInfo.descripcion || 'Descubre productos seleccionados para ti.';
            const eyebrowText = document.getElementById('heroEyebrowText');
            if (eyebrowText) eyebrowText.textContent = this.storeInfo.nombre || 'Tienda';
            const branding = this.storeConfig?.branding || {};
            const editorialSection = document.getElementById('storeEditorialSection');
            if (editorialSection) editorialSection.hidden = this.isBookingMode;
            if (!this.isBookingMode && typeof window.setStoreEditorialSlides === 'function') {
                const editorialSlides = Array.isArray(branding.editorial_slides)
                    ? branding.editorial_slides.slice(0, 3).map(slide => ({
                        title: String(slide?.title || '').trim().slice(0, 70),
                        subtitle: String(slide?.subtitle || '').trim().slice(0, 120),
                        image: StoreUtils.safeImageUrl(slide?.image, '')
                    })).filter(slide => slide.title && slide.subtitle && slide.image)
                    : [];
                window.setStoreEditorialSlides(editorialSlides);
            }
            const headerTagline = document.getElementById('headerStoreTagline');
            if (headerTagline) headerTagline.textContent = branding.tagline || 'Calidad y confianza';
            const headerLogo = document.getElementById('headerStoreLogo');
            const footerLogo = document.getElementById('footerStoreLogo');
            const logo = branding.logo_url ? StoreUtils.safeImageUrl(branding.logo_url, '') : '';
            if (headerLogo) { headerLogo.hidden = !logo; if (logo) headerLogo.src = logo; }
            if (footerLogo) { footerLogo.hidden = !logo; if (logo) footerLogo.src = logo; }
            const ownerImage = branding.owner_image_url ? StoreUtils.safeImageUrl(branding.owner_image_url, '') : '';
            const ownerImagePositionX = Math.min(140, Math.max(100, Number(branding.owner_image_position_x ?? 100) || 100));
            const salesHero = document.querySelector('.hero');
            if (salesHero) {
                if (ownerImage) {
                    salesHero.style.setProperty('--store-owner-image', `url("${ownerImage}")`);
                    salesHero.style.setProperty('--store-owner-image-position', `${ownerImagePositionX}%`);
                } else {
                    salesHero.style.removeProperty('--store-owner-image');
                    salesHero.style.removeProperty('--store-owner-image-position');
                }
            }
            const fn = document.getElementById('footerStoreName');
            const fu = document.getElementById('footerUbicacion');
            const ft = document.getElementById('footerTelefono');
            const fe = document.getElementById('footerEmail');
            if (fn) fn.innerText = this.storeInfo.nombre || 'Tienda-fg';
            if (this.storeConfig?.contacto) {
                if (fu) fu.innerText = this.storeConfig.contacto.ubicacion || 'La Habana, Cuba';
                if (ft) ft.innerText = this.storeConfig.contacto.telefono || '+53 5 000 0000';
                if (fe) fe.innerText = this.storeConfig.contacto.email || 'contacto@tienda-fg.com';
            }
        } catch (e) {
            console.error('Error UI:', e);
            document.documentElement.classList.remove('store-loading');
            this.showEmptyProducts('No se pudo cargar la tienda');
        }
    }
};

window.showToast = (msg, type) => StoreUI.showToast(msg, type);
const iniciarEscaparate = () => {
    if (window.__storefrontInitialized) return;
    window.__storefrontInitialized = true;
    window.__storefrontReady = StoreApp.init().catch(error => {
        console.error('[StoreApp] Error crítico al iniciar el escaparate:', error);
        document.documentElement.classList.remove('store-loading');
        StoreApp.showEmptyProducts('No se pudo iniciar la tienda. Recarga la página e inténtalo nuevamente.');
    });
    return window.__storefrontReady;
};
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', iniciarEscaparate, { once: true });
} else {
    iniciarEscaparate();
}
