// ============================================================
// public/js/store/app.js — COMPLETO v3
// ============================================================

window.StoreApp = {
    products: [], categorias: [], currentCategory: 'todos', currentStore: '', productRatings: {},
    storeConfig: null, storeInfo: null, serverOnline: false,
    isBookingMode: false, selectedTime: null, currentProductName: '', selectedFecha: '',
    tiendaPausada: false, pausadaInfo: null, motivoNoDisponible: null, storeListLoadFailed: false, storeReadOnly: false,

    // ============================================================
    // INIT
    // ============================================================
    async init() {
        this.currentStore = new URLSearchParams(window.location.search).get('tienda') || '';
        document.body.classList.toggle('store-optica-rodny', this.currentStore === 'optica-rodny');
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
            this.renderContent();
            this.serverOnline = true;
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
            this.renderContent();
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
        const title = document.querySelector('#categoryTitle span');
        if (title) title.textContent = cat === 'todos' ? 'Todos los Productos' : cat.charAt(0).toUpperCase() + cat.slice(1);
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
        const cartActive = document.getElementById('cartPanel')?.classList.contains('active');
        overlay.classList.toggle('mostrar', show || cartActive);
        document.body.style.overflow = (show || cartActive) ? 'hidden' : '';
    },

    toggleCart(force) {
        if (this.isBookingMode || this.tiendaPausada || this.motivoNoDisponible || this.storeReadOnly) return;
        const cart = document.getElementById('cartPanel');
        const overlay = document.getElementById('overlay');
        if (!cart || !overlay) return;
        const show = typeof force === 'boolean' ? force : !cart.classList.contains('active');
        cart.classList.toggle('mostrar', show);
        const menuActive = document.getElementById('sideMenu')?.classList.contains('mostrar');
        overlay.classList.toggle('mostrar', show || menuActive);
        document.body.style.overflow = (show || menuActive) ? 'hidden' : '';
        if (show) {
            document.getElementById('cartItemsView').style.display = 'flex';
            document.getElementById('checkoutFormView').style.display = 'none';
        }
    },

    // ============================================================
    // MODAL PRODUCTO
    // ============================================================
    openProductModal(id) {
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
            const imagenesServicio = Array.isArray(p.imagenes_servicio) && p.imagenes_servicio.length > 0 ? p.imagenes_servicio : [img];
            const galeriaHtml = imagenesServicio.length > 1 ? `
                <div style="display:flex;gap:8px;overflow-x:auto;margin-bottom:20px;padding:4px 0;">
                    ${imagenesServicio.map((im, i) => {
                        const safeImage = StoreUtils.escapeHtml(StoreUtils.safeImageUrl(im, img));
                        return `<img src="${safeImage}" data-image="${safeImage}" style="width:70px;height:70px;object-fit:cover;border-radius:10px;cursor:pointer;border:2px solid ${i === 0 ? '#1E64FF' : 'transparent'};flex-shrink:0;" onclick="document.querySelector('.booking-modal-service img, .modal-product-image img').src=this.dataset.image; this.parentElement.querySelectorAll('img').forEach(x=>x.style.border='2px solid transparent'); this.style.border='2px solid #1E64FF';">`;
                    }).join('')}
                </div>` : '';

            const hoy = new Date();
            const diasCfg = cfg.horario?.dias || [1,2,3,4,5,6];
            const mesesCortos = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];
            const diasSemana = ['Dom','Lun','Mar','Mié','Jue','Vie','Sáb'];
            let diasCalHtml = '';
            for (let i = 0; i < 14; i++) {
                const d = new Date(hoy); d.setDate(hoy.getDate() + i);
                const dow = d.getDay();
                const activo = diasCfg.includes(dow);
                const fechaStr = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
                const isToday = i === 0;
                const borderColor = isToday ? 'transparent' : (activo ? '#E2E8F0' : '#F1F5F9');
                const bg = isToday ? 'linear-gradient(135deg,#1E64FF,#1248C7)' : (activo ? '#fff' : '#F8FAFC');
                const colorDow = isToday ? 'rgba(255,255,255,0.9)' : (activo ? '#94A3B8' : '#CBD5E1');
                const colorNum = isToday ? '#fff' : (activo ? '#1A2B4C' : '#CBD5E1');
                const colorMes = isToday ? 'rgba(255,255,255,0.7)' : (activo ? '#94A3B8' : '#CBD5E1');
                diasCalHtml += `
                    <button type="button" class="cal-day" data-fecha="${fechaStr}" ${!activo ? 'disabled' : ''} onclick="StoreApp.seleccionarFecha('${fechaStr}', this)" style="
                        min-width:66px;padding:12px 8px;border-radius:14px;border:1.5px solid ${borderColor};
                        background:${bg};display:flex;flex-direction:column;align-items:center;gap:2px;
                        cursor:${activo?'pointer':'not-allowed'};flex-shrink:0;transition:all 0.2s;
                        ${isToday ? 'box-shadow:0 6px 16px rgba(30,100,255,0.35);' : ''}
                        ${activo && !isToday ? 'box-shadow:0 1px 3px rgba(15,23,42,0.04);' : ''}
                        opacity:${activo?1:0.6};
                    ">
                        <span style="font-size:0.65rem;font-weight:800;color:${colorDow};text-transform:uppercase;letter-spacing:0.05em;">${diasSemana[dow]}</span>
                        <span style="font-size:1.15rem;font-weight:800;color:${colorNum};">${d.getDate()}</span>
                        <span style="font-size:0.65rem;font-weight:600;color:${colorMes};">${mesesCortos[d.getMonth()]}</span>
                    </button>
                `;
            }

            const reservaWhatsApp = [`Hola, quiero reservar *${p.nombre}*.`, `Precio: ${StoreUI.formatPrice(finalPrice)}`, imageMessageLine, `Tienda: ${window.location.href.split('#')[0]}`].filter(Boolean).join('\n');
            const waLink = mostrarWhatsAppDirecto && telefono ? `https://wa.me/${String(telefono).replace(/\D/g,'')}?text=${encodeURIComponent(reservaWhatsApp)}` : null;

            actionHTML = `
                ${galeriaHtml}
                <div style="background:#F8FAFC;padding:20px;border-radius:16px;border:1.5px solid #E2E8F0;">
                    <div style="margin-bottom:16px;">
                        <div style="font-size:0.8rem;font-weight:700;color:var(--ink);margin-bottom:10px;">
                            <i class="fas fa-calendar-day" style="color:var(--brand);margin-right:4px;"></i> Selecciona el día
                        </div>
                        <div id="calendarioDias" style="display:flex;gap:8px;overflow-x:auto;padding-bottom:6px;scrollbar-width:thin;">
                            ${diasCalHtml}
                        </div>
                    </div>
                    <div style="margin-bottom:16px;">
                        <div style="font-size:0.8rem;font-weight:700;color:var(--ink);margin-bottom:10px;">
                            <i class="fas fa-clock" style="color:var(--brand);margin-right:4px;"></i> Horarios disponibles
                        </div>
                        <div id="slotsReserva" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(82px,1fr));gap:8px;background:#fff;padding:12px;border-radius:12px;border:1.5px solid #E2E8F0;min-height:70px;">
                            <div style="grid-column:1/-1;text-align:center;padding:16px;color:#94A3B8;font-size:0.85rem;">
                                <i class="fas fa-hand-pointer"></i> Selecciona un día primero
                            </div>
                        </div>
                    </div>
                    <div style="margin-bottom:14px;">
                        <div style="font-size:0.8rem;font-weight:700;color:var(--ink);margin-bottom:8px;">
                            <i class="fas fa-user" style="color:var(--brand);margin-right:4px;"></i> Tus datos
                        </div>
                        <input type="text" id="resNombre" placeholder="Tu nombre completo" style="width:100%;padding:11px 14px;border:1.5px solid #E2E8F0;border-radius:10px;font-size:0.9rem;margin-bottom:8px;background:#fff;">
                        <input type="tel" id="resTelefono" placeholder="Tu WhatsApp" style="width:100%;padding:11px 14px;border:1.5px solid #E2E8F0;border-radius:10px;font-size:0.9rem;background:#fff;">
                    </div>
                    <button class="modal-btn-add" onclick="StoreApp.enviarReserva(${productId})" style="width:100%;height:50px;background:linear-gradient(135deg,#1E64FF,#1248C7);font-size:0.95rem;border-radius:12px;">
                        <i class="fas fa-check-circle"></i> Confirmar Reserva
                    </button>
                    ${contactoNombreHtml ? `<div class="modal-features-list" style="margin-top:14px;">${contactoNombreHtml}</div>` : ''}
                    ${mostrarWhatsAppDirecto && waLink ? `<a href="${waLink}" target="_blank" rel="noopener noreferrer" style="display:flex;align-items:center;justify-content:center;gap:8px;margin-top:10px;padding:10px;border-radius:10px;background:#25D366;color:#fff;font-weight:700;font-size:0.85rem;text-decoration:none;"><i class="fab fa-whatsapp"></i> Preguntar por WhatsApp</a>` : ''}
                    <p style="text-align:center;margin-top:10px;font-size:0.75rem;color:#94A3B8;">
                        <i class="fas fa-info-circle"></i> El proveedor recibirá tu reserva en su panel.
                    </p>
                </div>
            `;
        } else {
            // ===================== TIENDA NORMAL =====================
            const garantia = StoreUtils.escapeHtml(cfg.garantia?.disponible ? (cfg.garantia.duracion || '12 meses') : 'Sin garantía');
            const envio = StoreUtils.escapeHtml(cfg.envio?.disponible ? `Sí, envío a domicilio (${cfg.envio.tiempo_estimado || '24-48h'})` : 'Solo retiro en tienda');
            const msgWa = encodeURIComponent(
                [`Hola, estoy interesado en *${p.nombre}*.`, `Precio: ${StoreUI.formatPrice(finalPrice)}`, imageMessageLine, `Tienda: ${window.location.href.split('#')[0]}`].filter(Boolean).join('\n')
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
                <div class="booking-modal-service">
                    <img src="${StoreUtils.escapeHtml(img)}" alt="${safeName}" decoding="async" fetchpriority="high">
                    <div><span>${safeCategory}</span><h2>${safeName}</h2><strong>${StoreUI.formatPrice(finalPrice)}</strong></div>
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
        productModal?.classList.remove('profile-modal');
        productModal?.classList.add('active');
        document.body.style.overflow = 'hidden';

        if (this.isBookingMode) {
            setTimeout(() => {
                const primerDia = document.querySelector('.cal-day:not([disabled])');
                if (primerDia) this.seleccionarFecha(primerDia.dataset.fecha, primerDia);
            }, 100);
        }
    },

    // ============================================================
    // RESERVA
    // ============================================================
    seleccionarFecha(fechaStr, btn) {
        document.querySelectorAll('.cal-day').forEach(b => {
            const hoy = new Date();
            const hoyStr = `${hoy.getFullYear()}-${String(hoy.getMonth()+1).padStart(2,'0')}-${String(hoy.getDate()).padStart(2,'0')}`;
            const esHoy = b.dataset.fecha === hoyStr;
            const activo = !b.disabled;
            if (esHoy) {
                b.style.background = 'linear-gradient(135deg,#1E64FF,#1248C7)';
                b.style.boxShadow = '0 6px 16px rgba(30,100,255,0.35)';
                const sp = b.querySelectorAll('span');
                if (sp[0]) sp[0].style.color = 'rgba(255,255,255,0.9)';
                if (sp[1]) sp[1].style.color = '#fff';
                if (sp[2]) sp[2].style.color = 'rgba(255,255,255,0.7)';
            } else if (activo) {
                b.style.background = '#fff';
                b.style.boxShadow = '0 1px 3px rgba(15,23,42,0.04)';
                const sp = b.querySelectorAll('span');
                if (sp[0]) sp[0].style.color = '#94A3B8';
                if (sp[1]) sp[1].style.color = '#1A2B4C';
                if (sp[2]) sp[2].style.color = '#94A3B8';
            }
        });
        btn.style.background = 'linear-gradient(135deg,#1E64FF,#1248C7)';
        btn.style.boxShadow = '0 6px 16px rgba(30,100,255,0.35)';
        const sp = btn.querySelectorAll('span');
        if (sp[0]) sp[0].style.color = 'rgba(255,255,255,0.9)';
        if (sp[1]) sp[1].style.color = '#fff';
        if (sp[2]) sp[2].style.color = 'rgba(255,255,255,0.7)';
        this.selectedFecha = fechaStr;
        this.selectedTime = null;
        this.cargarSlotsReserva(fechaStr);
    },

    async cargarSlotsReserva(fecha) {
        const cont = document.getElementById('slotsReserva');
        if (!cont) return;
        cont.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:16px;color:#94A3B8;font-size:0.85rem;"><i class="fas fa-spinner fa-spin"></i> Cargando...</div>';
        try {
            const res = await fetch(`/api/reservas/disponibles?tienda=${this.currentStore}&fecha=${fecha}`);
            const data = await res.json();
            if (!data.success || !data.slots || data.slots.length === 0) {
                cont.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:16px;color:#94A3B8;font-size:0.85rem;"><i class="fas fa-info-circle"></i> Sin turnos este día.</div>';
                return;
            }
            cont.innerHTML = data.slots.map(slot => {
                const disabled = slot.ocupado || slot.pasado;
                let bg = '#E8F0FE', color = '#1E64FF', border = '1.5px solid #C7DBFF', label = slot.hora, cursor = 'pointer';
                if (slot.ocupado) { bg = '#FEE2E2'; color = '#B91C1C'; border = '1.5px solid #FECACA'; label = 'No disp.'; cursor = 'not-allowed'; }
                else if (slot.pasado) { bg = '#F1F5F9'; color = '#94A3B8'; border = '1.5px solid #E2E8F0'; cursor = 'not-allowed'; }
                return `<button type="button" ${disabled ? 'disabled' : ''} class="slot-btn" data-hora="${slot.hora}" onclick="StoreApp.seleccionarSlot(this,'${slot.hora}')" style="padding:10px 6px;border-radius:10px;background:${bg};color:${color};border:${border};font-weight:700;font-size:0.82rem;cursor:${cursor};transition:all 0.15s;">${label}</button>`;
            }).join('');
        } catch (e) {
            cont.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:16px;color:#B91C1C;font-size:0.85rem;"><i class="fas fa-exclamation-triangle"></i> Error</div>';
        }
    },

    seleccionarSlot(btn, hora) {
        document.querySelectorAll('.slot-btn').forEach(b => {
            if (b.disabled) return;
            b.style.background = '#E8F0FE'; b.style.color = '#1E64FF'; b.style.border = '1.5px solid #C7DBFF';
        });
        btn.style.background = '#1E64FF'; btn.style.color = '#FFFFFF'; btn.style.border = '1.5px solid #1248C7';
        btn.style.boxShadow = '0 4px 10px rgba(30,100,255,0.3)';
        this.selectedTime = hora;
    },

    async enviarReserva(productoId) {
        const fecha = this.selectedFecha;
        const hora = this.selectedTime;
        const nombre = document.getElementById('resNombre')?.value?.trim();
        const telefono = document.getElementById('resTelefono')?.value?.trim();
        if (!fecha) return StoreUI.showToast('Selecciona una fecha', 'error');
        if (!hora) return StoreUI.showToast('Selecciona un horario', 'error');
        if (!nombre) return StoreUI.showToast('Ingresa tu nombre', 'error');
        if (!telefono) return StoreUI.showToast('Ingresa tu WhatsApp', 'error');

        const btn = document.querySelector('.modal-btn-add');
        const orig = btn.innerHTML;
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Guardando...';
        btn.disabled = true;

        try {
            const authHeaders = await StoreAPI.getCustomerAuthHeaders();
            const res = await fetch('/api/reservas', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...authHeaders },
                body: JSON.stringify({ tienda: this.currentStore, producto_id: productoId, cliente_nombre: nombre, cliente_telefono: telefono, fecha, hora })
            });
            const data = await res.json();
            if (data.success) {
                StoreUI.showToast('✅ Reserva guardada. El proveedor te confirmará pronto.');
                this.selectedTime = null;
                this.selectedFecha = '';
                setTimeout(() => this.closeProductModal(), 1200);
            } else {
                StoreUI.showToast(data.error || 'Error al reservar', 'error');
                btn.innerHTML = orig; btn.disabled = false;
            }
        } catch (e) {
            StoreUI.showToast('Error de conexión', 'error');
            btn.innerHTML = orig; btn.disabled = false;
        }
    },

    // ============================================================
    // RATING
    // ============================================================
    async rateProduct(id, stars) {
        const productId = Number(id);
        const rating = Number(stars);
        if (!Number.isSafeInteger(productId) || productId <= 0 || !Number.isInteger(rating) || rating < 1 || rating > 5) {
            StoreUI.showToast('Valoración inválida', 'error');
            return;
        }

        const votedKey = `tienda-fg_rating_voted_${this.currentStore}_${productId}`;
        try {
            if (localStorage.getItem(votedKey) === 'true') {
                StoreUI.showToast('Ya calificaste este producto', 'warning');
                return;
            }
        } catch (error) {}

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
            try { localStorage.setItem(votedKey, 'true'); } catch (error) {}
            StoreUI.showToast('¡Gracias! Tu valoración ya es visible para todos.');
            this.openProductModal(productId);
            this.renderContent();
        } catch (error) {
            if (/ya calificaste|duplicate/i.test(String(error.message || ''))) {
                try { localStorage.setItem(votedKey, 'true'); } catch (storageError) {}
                try {
                    this.productRatings = await StoreAPI.getProductRatings(this.currentStore);
                } catch (refreshError) {}
                StoreUI.showToast('Ya calificaste este producto', 'warning');
                this.openProductModal(productId);
                this.renderContent();
                return;
            }
            StoreUI.showToast(error.message || 'No se pudo guardar la valoración', 'error');
        }
    },

    closeProductModal() {
        document.getElementById('productModal')?.classList.remove('active', 'profile-modal');
        document.body.style.overflow = '';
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
        saved = saved.filter(o => (now - o.date) < oneDay);
        localStorage.setItem('mis_pedidos_fg', JSON.stringify(saved));
        if (saved.length === 0) {
            modalBody.innerHTML = `<div style="padding:40px 24px;text-align:center;display:flex;flex-direction:column;align-items:center;height:100%;justify-content:center;"><i class="fas fa-receipt" style="font-size:3rem;color:#cbd5e1;margin-bottom:16px;"></i><h3 style="font-family:var(--font-display);font-weight:800;margin-bottom:8px;">Sin pedidos recientes</h3><p style="color:var(--muted);">Tus compras aparecerán aquí.</p></div>`;
        } else {
            let html = '<div style="padding:24px;"><h2 style="font-family:var(--font-display);font-weight:800;margin-bottom:20px;color:var(--ink);">Mis Pedidos Recientes</h2>';
            saved.reverse().forEach(o => {
                const d = new Date(o.date);
                const h = d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', hour12: false });
                const f = d.toLocaleDateString();
                html += `<div style="background:#F8FAFC;padding:16px;border-radius:12px;margin-bottom:12px;border:1px solid var(--line-soft);display:flex;justify-content:space-between;align-items:center;"><div><div style="font-weight:700;color:var(--ink);">Pedido #${o.id}</div><div style="font-size:0.85rem;color:var(--muted);">${f} a las ${h}</div></div><div style="background:var(--brand-tint);color:var(--brand);padding:8px 16px;border-radius:8px;font-weight:800;font-family:monospace;font-size:1.2rem;letter-spacing:1px;">${o.code}</div></div>`;
            });
            html += '</div>';
            modalBody.innerHTML = html;
        }
        const ordersModal = document.getElementById('productModal');
        ordersModal?.classList.remove('profile-modal');
        ordersModal?.classList.add('active');
        document.body.style.overflow = 'hidden';
    },

    async abrirMiPerfil() {
        if (this._profileOpening) return;
        this._profileOpening = true;
        this.toggleMenu(false);
        this.toggleCart(false);
        const modal = document.getElementById('productModal');
        const modalBody = document.getElementById('modalBody');
        if (!modal || !modalBody) { this._profileOpening = false; return; }

        modal.classList.add('profile-modal');
        modalBody.innerHTML = '<section class="profile-loading" role="status" aria-live="polite"><span></span><p>Comprobando tu cuenta…</p></section>';
        modal.classList.add('active');
        document.body.style.overflow = 'hidden';

        try {
            if (!window.supabaseClient) {
                const response = await fetch('/api/public-config', { cache: 'no-store' });
                if (!response.ok) throw new Error('No se pudo iniciar la conexión segura.');
                const config = await response.json();
                if (!config?.supabaseUrl || !config?.supabaseAnonKey || !window.supabase?.createClient) {
                    throw new Error('La configuración de autenticación no está disponible.');
                }
                window.supabaseClient = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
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
                    : '<p class="profile-account-line profile-account-guest"><i class="fas fa-user-lock"></i> No has iniciado sesión. La creación del negocio requiere autenticación.</p>');
            modalBody.innerHTML = `
                <section class="profile-entry profile-entry-restricted" role="dialog" aria-labelledby="profileRestrictedTitle" aria-describedby="profileRestrictedDescription">
                    <button type="button" class="profile-close" onclick="StoreApp.closeProductModal()" aria-label="Cerrar perfil"><i class="fas fa-times"></i></button>
                    <div class="profile-user-heading">${avatarHtml}<div><span class="profile-entry-kicker">ACCESO AL PERFIL</span><h2>${escape(accountName)}</h2><p>${escape(accountEmail || 'Cuenta sin iniciar sesión')}</p></div></div>
                    <div class="profile-entry-mark"><i class="fas fa-store"></i></div>
                    <span class="profile-entry-kicker">ACCESO RESTRINGIDO</span>
                    <h2 id="profileRestrictedTitle">Tu negocio es necesario para continuar</h2>
                    <p class="profile-entry-description" id="profileRestrictedDescription">Este sitio está totalmente restringido exclusivamente a usuarios que tengan su negocio registrado. ¿Deseas crear tu negocio?</p>
                    ${accountLine}
                    <div class="profile-entry-options profile-entry-confirmation">
                        <button type="button" class="profile-plan-option profile-plan-paid" id="profileCreateBusiness">
                            <span class="profile-plan-icon"><i class="fas fa-check"></i></span>
                            <span class="profile-plan-copy"><strong>Sí, deseo crear mi negocio</strong><small>Ver los planes disponibles</small></span>
                            <i class="fas fa-arrow-right profile-plan-arrow"></i>
                        </button>
                        <button type="button" class="profile-plan-option profile-plan-free" id="profileLeave">
                            <span class="profile-plan-icon"><i class="fas fa-arrow-left"></i></span>
                            <span class="profile-plan-copy"><strong>No, salir del perfil</strong><small>Volver a la tienda</small></span>
                            <i class="fas fa-chevron-right profile-plan-arrow"></i>
                        </button>
                    </div>
                    <p class="profile-entry-footnote"><i class="fas fa-shield-halved"></i> El acceso al panel del negocio se comprueba nuevamente en el servidor.</p>
                </section>`;
            document.getElementById('profileCreateBusiness')?.addEventListener('click', () => {
                this.closeProductModal();
                openOverlay('plans');
            });
            document.getElementById('profileLeave')?.addEventListener('click', () => this.closeProductModal());
        } catch (error) {
            modalBody.innerHTML = `<div class="profile-error"><button type="button" class="profile-close" onclick="StoreApp.closeProductModal()" aria-label="Cerrar perfil"><i class="fas fa-times"></i></button><i class="fas fa-triangle-exclamation"></i><h2>No pudimos abrir tu perfil</h2><p>${StoreUtils.escapeHtml(error.message || 'Inténtalo nuevamente.')}</p><button type="button" onclick="StoreApp.abrirMiPerfil()">Reintentar</button></div>`;
        } finally {
            this._profileOpening = false;
        }
    },

    // ============================================================
    // CARRITO
    // ============================================================
    addToCartFromModal(id) {
        if (this.isBookingMode || this.storeReadOnly) return;
        const qty = parseInt(document.getElementById('modalQty')?.innerText || 1);
        this.addToCart(id, qty);
        this.closeProductModal();
    },

    addToCartFromCard(id, btn) {
        if (this.isBookingMode || this.storeReadOnly) return;
        const card = btn.closest('.producto-card');
        const qty = parseInt(card.querySelector('.qty-val')?.innerText || 1);
        this.addToCart(id, qty);
        const qv = card.querySelector('.qty-val'); if (qv) qv.innerText = '1';
        const orig = btn.innerHTML;
        btn.innerHTML = '<i class="fas fa-check"></i><span>Añadido</span>';
        btn.style.background = 'var(--success)'; btn.style.color = 'white';
        setTimeout(() => { btn.innerHTML = orig; btn.style.background = ''; btn.style.color = ''; }, 1200);
    },

    addToCart(id, qty) {
        if (this.isBookingMode || this.storeReadOnly) return;
        const p = this.products.find(x => x.id == id);
        if (!p) return;
        const r = Cart.add(p, qty);
        if (r.success) { StoreUI.updateCartUI(); StoreUI.showToast(`${StoreUtils.escapeHtml(p.nombre)} agregado`); }
        else StoreUI.showToast(r.message, 'error');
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
        const recipeGroup = document.getElementById('opticalRecipeGroup');
        if (recipeGroup) recipeGroup.style.display = opticalEnabled ? 'block' : 'none';
        const recipeInput = document.getElementById('opticalRecipeFile');
        if (recipeInput && !opticalEnabled) recipeInput.value = '';
        if (recipeInput && !recipeInput.dataset.previewBound) {
            recipeInput.dataset.previewBound = 'true';
            recipeInput.addEventListener('change', () => {
                const file = recipeInput.files?.[0];
                const preview = document.getElementById('opticalRecipePreview');
                const status = document.getElementById('opticalRecipeStatus');
                if (preview) { if (preview.dataset.objectUrl) URL.revokeObjectURL(preview.dataset.objectUrl); preview.removeAttribute('src'); preview.style.display = 'none'; }
                if (!file) { if (status) status.textContent = 'La receta se compartirá con el dueño mediante un enlace temporal de 24 horas.'; return; }
                if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024) { recipeInput.value = ''; if (status) status.textContent = 'Formato no válido o imagen superior a 5 MB.'; StoreUI.showToast('Selecciona JPG, PNG o WEBP de hasta 5 MB.', 'error'); return; }
                if (preview) { const url = URL.createObjectURL(file); preview.src = url; preview.dataset.objectUrl = url; preview.style.display = 'block'; }
                if (status) status.textContent = 'Receta seleccionada. El dueño recibirá un enlace temporal.';
            });
        }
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
        ['cliName', 'cliPhone', 'cliCarnet', 'cliAddress', 'opticalRecipeFile'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
        const preview = document.getElementById('opticalRecipePreview');
        if (preview?.dataset.objectUrl) URL.revokeObjectURL(preview.dataset.objectUrl);
        if (preview) { preview.removeAttribute('src'); preview.style.display = 'none'; delete preview.dataset.objectUrl; }
    },

    async enviarPedido() {
        if (this.isBookingMode || this.storeReadOnly) return;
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
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Procesando...';
        btn.disabled = true;
        try {
            const total = Cart.getTotal();
            const opticalEnabled = this.storeConfig?.tipo_negocio === 'optica' && this.storeConfig?.modulo_optica === true;
            let recetaUrl = null;
            let recipeFile = null;
            if (opticalEnabled) {
                recipeFile = document.getElementById('opticalRecipeFile')?.files?.[0];
                if (!recipeFile) throw new Error('Adjunta la foto de la receta óptica para continuar.');
                const recipeStatus = document.getElementById('opticalRecipeStatus');
                if (recipeStatus) recipeStatus.textContent = 'Subiendo receta de forma privada…';
                const uploadedRecipe = await StoreAPI.subirReceta(this.currentStore, recipeFile);
                recetaUrl = uploadedRecipe.receta_url;
                if (recipeStatus) recipeStatus.textContent = 'Receta preparada. Enlace temporal válido por 24 horas.';
            }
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
            const storageKey = 'fg_pending_order_' + this.currentStore;
            let pending = null;
            try { pending = JSON.parse(sessionStorage.getItem(storageKey) || 'null'); } catch (_) {}
            if (!pending || pending.fingerprint !== fingerprint || !/^[A-F0-9]{16}$/.test(pending.code || '')) {
                const bytes = new Uint8Array(8);
                window.crypto.getRandomValues(bytes);
                const code = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
                pending = { fingerprint, code };
                try { sessionStorage.setItem(storageKey, JSON.stringify(pending)); } catch (_) {}
            }
            payload.codigoCliente = pending.code;

            const data = await StoreAPI.crearPedido(payload);
            if (data.success) {
                try { sessionStorage.removeItem('fg_pending_order_' + this.currentStore); } catch (_) {}
                const totalConfirmado = Number.isFinite(Number(data.totalDisplay)) ? Number(data.totalDisplay) : total;
                const code5 = (data.codigoCliente || 'PEDIDO').toString().substring(0, 5).toUpperCase();
                const savedOrders = StoreUI.readLocalJSON('mis_pedidos_fg', []);
                let saved = Array.isArray(savedOrders) ? savedOrders : [];
                saved.push({ id: data.orderId, code: code5, date: Date.now() });
                localStorage.setItem('mis_pedidos_fg', JSON.stringify(saved));
                localStorage.setItem('fg_new_order', 'true');
                this.updateNotificationBadge();
                StoreUI.showToast(`¡Pedido #${data.orderId}!`);
                alert(`✅ ¡Compra exitosa!\n\nCódigo: ${code5}\n\nGuárdalo para consultar tu pedido.`);

                // El pedido ya está guardado. La entrega a WhatsApp es un paso independiente:
                // Web Share requiere un gesto reciente del usuario y no debe invalidar el pedido.
                const modo = this.storeConfig?.notificaciones_modo || 'admin';
                let whatsappUrl = '';
                let whatsappMessage = '';
                let waPhone = '';
                if ((modo === 'whatsapp' || modo === 'ambos') && data.whatsapp_destino) {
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
                            `Total: ${totalConfirmado.toFixed(2)} ${data.moneda || StoreUI.currentCurrency}`,
                            recetaUrl ? `Foto de la receta (enlace privado válido 24 horas): ${recetaUrl}` : '',
                            `WhatsApp de la tienda: +${waPhone}`,
                            data.contacto_nombre ? `Atención: ${String(data.contacto_nombre).slice(0, 80)}` : ''
                        ].filter(Boolean).join('\n\n');
                        whatsappUrl = `https://wa.me/${waPhone}?text=${encodeURIComponent(whatsappMessage)}`;
                    }
                }

                Cart.clear(); Cart.items = [];
                localStorage.removeItem(`tienda-fg_cart_${this.currentStore}`);
                StoreUI.updateCartUI();
                if (whatsappUrl && opticalEnabled && recipeFile) {
                    const checkoutView = document.getElementById('checkoutFormView');
                    const status = document.getElementById('opticalRecipeStatus');
                    if (status) status.textContent = 'Pedido guardado. Pulsa el botón para compartir la receta con WhatsApp.';
                    const panel = document.createElement('section');
                    panel.id = 'orderSharePanel';
                    panel.setAttribute('role', 'status');
                    panel.style.cssText = 'margin:16px 0;padding:18px;border:1px solid #B6D7F5;border-radius:14px;background:#F4F9FD;';
                    const title = document.createElement('h3');
                    title.textContent = 'Pedido guardado correctamente';
                    title.style.cssText = 'margin:0 0 8px;color:#0C2D48;font-weight:800;';
                    const description = document.createElement('p');
                    description.textContent = 'Para adjuntar la foto, pulsa Compartir receta. En el menú del teléfono selecciona WhatsApp y el chat del dueño. Si tu navegador no admite adjuntos, usa el enlace privado de respaldo.';
                    description.style.cssText = 'margin:0 0 14px;color:#334155;font-size:0.9rem;';
                    const shareButton = document.createElement('button');
                    shareButton.type = 'button';
                    shareButton.textContent = 'Compartir receta y pedido';
                    shareButton.style.cssText = 'width:100%;padding:13px;border:0;border-radius:10px;background:#0C2D48;color:#fff;font-weight:800;';
                    shareButton.addEventListener('click', async () => {
                        shareButton.disabled = true;
                        try {
                            const recipeExtension = recipeFile.type === 'image/png' ? 'png' : recipeFile.type === 'image/webp' ? 'webp' : 'jpg';
                            const safeRecipeFile = new File([recipeFile], `receta-optica.${recipeExtension}`, { type: recipeFile.type });
                            const shareData = { files: [safeRecipeFile], title: `Pedido #${data.orderId}`, text: whatsappMessage };
                            if (typeof navigator.share === 'function' && typeof navigator.canShare === 'function' && navigator.canShare({ files: shareData.files })) {
                                await navigator.share(shareData);
                                StoreUI.showToast('Se abrió el menú para compartir la receta.');
                            } else {
                                window.location.assign(whatsappUrl);
                            }
                        } catch (shareError) {
                            if (shareError?.name === 'AbortError') {
                                StoreUI.showToast('Compartir se canceló. Puedes usar el enlace privado de respaldo.', 'warning');
                            } else {
                                StoreUI.showToast('No se pudo adjuntar el archivo. Usa el enlace privado de respaldo.', 'warning');
                            }
                        } finally {
                            shareButton.disabled = false;
                        }
                    });
                    const fallback = document.createElement('a');
                    fallback.href = whatsappUrl;
                    fallback.target = '_blank';
                    fallback.rel = 'noopener noreferrer';
                    fallback.textContent = 'Abrir WhatsApp con enlace privado de la receta';
                    fallback.style.cssText = 'display:block;margin-top:10px;text-align:center;color:#075985;font-weight:700;text-decoration:underline;';
                    const closeButton = document.createElement('button');
                    closeButton.type = 'button';
                    closeButton.textContent = 'Volver a la tienda';
                    closeButton.style.cssText = 'width:100%;margin-top:12px;padding:11px;border:1px solid #CBD5E1;border-radius:10px;background:#fff;color:#334155;font-weight:700;';
                    closeButton.addEventListener('click', () => { this.cancelarCheckout(); this.toggleCart(false); });
                    panel.append(title, description, shareButton, fallback, closeButton);
                    checkoutView?.appendChild(panel);
                    btn.style.display = 'none';
                } else {
                    if (whatsappUrl) {
                        window.location.assign(whatsappUrl);
                    } else {
                        StoreUI.showToast('Pedido guardado en el panel. No hay un WhatsApp válido configurado para esta tienda.', 'warning');
                        btn.style.display = 'flex';
                        btn.innerHTML = 'Pedido guardado';
                        btn.disabled = true;
                    }
                    ['cliName', 'cliPhone', 'cliCarnet', 'cliAddress', 'opticalRecipeFile'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
                }
            } else throw new Error(data.error || 'Error');
        } catch (e) {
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
            if (!Array.isArray(tiendas) || tiendas.length === 0) {
                if (container) container.innerHTML = '<p style="text-align:center;">No hay tiendas disponibles</p>';
                return;
            }
            // Resolver la tienda predeterminada aunque el contenedor visual del menú no exista.
            if (!this.currentStore) {
                this.currentStore = tiendas[0].id;
                StoreAPI.init(this.currentStore);
                Cart.init(this.currentStore);
                const url = new URL(window.location);
                url.searchParams.set('tienda', this.currentStore);
                window.history.replaceState({}, '', url);
            }
            if (!container) return;
            container.innerHTML = tiendas.map(t => {
                const id = String(t.id || '');
                const name = StoreUtils.escapeHtml(t.nombre || 'Tienda');
                const description = StoreUtils.escapeHtml(t.descripcion || 'Bienvenido a ' + (t.nombre || 'Tienda'));
                const reviewLabel = t.en_revision ? '<small style="display:block;color:#B45309;font-weight:700;">En revisión · Catálogo visible</small>' : '';
                return `<a href="/?tienda=${encodeURIComponent(id)}" class="tienda-link ${id === this.currentStore ? 'active' : ''}"><i class="fas fa-store"></i><div><strong>${name}</strong><small>${description}</small>${reviewLabel}</div></a>`;
            }).join('');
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
            // 🚨 FIX CRÍTICO: Usar toggle() en vez de add() para que el body class refleje
            // el estado ACTUAL. Antes solo se agregaba 'modo-reserva' y nunca se quitaba,
            // por lo que al cambiar de reserva → venta el index seguía en modo reserva.
            document.body.classList.toggle('modo-reserva', this.isBookingMode);

            const hn = document.getElementById('headerStoreName');
            const ht = document.getElementById('heroTitle');
            const hd = document.getElementById('heroDescription');
            if (hn) hn.innerText = this.storeInfo.nombre || 'Tienda-fg';
            const esOpticaRodny = this.currentStore === 'optica-rodny';
            if (ht) ht.innerText = esOpticaRodny ? 'Rodny' : (this.storeInfo.nombre || 'Tienda-fg');
            if (hd) hd.innerText = esOpticaRodny
                ? 'Descubre nuestra colección de lentes y cuida tu mirada con lo mejor.'
                : (this.storeInfo.descripcion || 'Encuentra los mejores productos.');
            document.body.classList.toggle('store-optica-rodny', esOpticaRodny);
            if (esOpticaRodny) {
                const hero = document.querySelector('.hero');
                const eyebrow = hero?.querySelector('.hero-eyebrow');
                const heading = hero?.querySelector('h1');
                const action = hero?.querySelector('.btn-hero');
                const categoryHeading = document.getElementById('featuredCategoriesTitle');
                const productsHeading = document.getElementById('categoryTitle');
                if (eyebrow) eyebrow.innerHTML = '<i class="fas fa-sparkles" aria-hidden="true"></i> Óptica Rodny';
                if (action) action.innerHTML = '<i class="fas fa-shopping-cart" aria-hidden="true"></i> Comprar ahora <i class="fas fa-arrow-right" aria-hidden="true"></i>';
                if (categoryHeading) categoryHeading.textContent = 'Categorías destacadas';
                if (productsHeading) productsHeading.textContent = 'Nuestros Productos';
            }
            const branding = this.storeConfig?.branding || {};
            const headerTagline = document.getElementById('headerStoreTagline');
            if (headerTagline) headerTagline.textContent = esOpticaRodny ? 'Ver bien, vivir mejor' : (branding.tagline || 'Calidad y confianza');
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
        StoreApp.showEmptyProducts('No se pudo iniciar la tienda. Recarga la página e inténtalo nuevamente.');
    });
    return window.__storefrontReady;
};
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', iniciarEscaparate, { once: true });
} else {
    iniciarEscaparate();
}
