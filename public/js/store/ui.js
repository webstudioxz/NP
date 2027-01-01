window.StoreUI = {
    exchangeRates: { CUP: 1, USD: 25, EUR: 27 },
    currentCurrency: 'CUP',
    storeConfig: null,
    carouselIntervals: {},
    carouselStates: {},
    carouselVisibilityObserver: null,
    isBookingMode: false,
    storeReadOnly: false,
    deferredInstallPrompt: null,

    async shareStore(trigger = null) {
        const slug = StoreApp.currentStore;
        if (!slug) return this.showToast('No se pudo identificar esta tienda.', 'warning');
        const name = String(StoreApp.storeInfo?.nombre || 'Nuestro negocio');
        const url = new URL('/?tienda=' + encodeURIComponent(slug), location.origin).href;
        const anchor = trigger || document.querySelector('.booking-header-actions [data-store-share], .header-right [data-store-share]');
        if (!anchor) return;
        const existing = document.querySelector('.store-share-menu');
        if (existing) {
            existing.remove();
            anchor.setAttribute('aria-expanded', 'false');
            return;
        }
        const menu = document.createElement('div');
        menu.className = 'store-share-menu';
        menu.setAttribute('role', 'group');
        menu.setAttribute('aria-label', 'Opciones para compartir la tienda');
        const wa = 'https://wa.me/?text=' + encodeURIComponent(name + ': ' + url);
        const fb = 'https://www.facebook.com/sharer/sharer.php?u=' + encodeURIComponent(url);
        menu.innerHTML = '<a href="' + wa + '" target="_blank" rel="noopener noreferrer"><i class="fab fa-whatsapp"></i><span>WhatsApp</span></a>' +
            '<a href="' + fb + '" target="_blank" rel="noopener noreferrer"><i class="fab fa-facebook-f"></i><span>Facebook</span></a>' +
            '<button type="button" data-share-native><i class="fab fa-instagram"></i><span>Instagram y otras aplicaciones</span></button>' +
            '<button type="button" data-share-copy><i class="fas fa-link"></i><span>Copiar enlace</span></button>';
        document.body.appendChild(menu);
        const rect = anchor.getBoundingClientRect();
        const margin = 12;
        const width = Math.min(280, window.innerWidth - margin * 2);
        menu.style.width = width + 'px';
        menu.style.left = Math.max(margin, Math.min(rect.right - width, window.innerWidth - width - margin)) + 'px';
        const estimatedHeight = Math.min(menu.scrollHeight, Math.max(150, window.innerHeight - margin * 2));
        const below = window.innerHeight - rect.bottom - margin;
        const top = below >= Math.min(estimatedHeight, 220) ? rect.bottom + 8 : Math.max(margin, rect.top - estimatedHeight - 8);
        menu.style.top = top + 'px';
        menu.style.maxHeight = Math.max(120, window.innerHeight - top - margin) + 'px';
        anchor.setAttribute('aria-expanded', 'true');
        const close = () => {
            menu.remove();
            anchor.setAttribute('aria-expanded', 'false');
            document.removeEventListener('pointerdown', outside);
            document.removeEventListener('keydown', escape);
            window.removeEventListener('scroll', close, true);
            window.removeEventListener('resize', close);
        };
        const outside = event => { if (!menu.contains(event.target) && !anchor.contains(event.target)) close(); };
        const escape = event => { if (event.key === 'Escape') { close(); anchor.focus(); } };
        menu.querySelector('[data-share-native]').addEventListener('click', async () => {
            if (navigator.share) {
                try { await navigator.share({ title: name, text: 'Conoce nuestro negocio', url }); }
                catch (error) { if (error?.name !== 'AbortError') this.showToast('No se pudo abrir el menú para compartir.', 'warning'); }
            } else { await this.copyBookingShareUrl(url); }
            close();
        });
        menu.querySelector('[data-share-copy]').addEventListener('click', async () => { await this.copyBookingShareUrl(url); close(); });
        document.addEventListener('pointerdown', outside);
        document.addEventListener('keydown', escape);
        window.addEventListener('scroll', close, true);
        window.addEventListener('resize', close);
    },

    shareBookingStore() { return this.shareStore(); },

    async copyBookingShareUrl(url) {
        try {
            await navigator.clipboard.writeText(url);
            this.showToast('Enlace de la tienda copiado.');
        } catch (_) {
            window.prompt('Copia el enlace de la tienda:', url);
        }
    },

    async installStore() {
        const promptEvent = this.deferredInstallPrompt;
        if (!promptEvent) {
            const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream;
            const isChrome = /Chrome\//i.test(navigator.userAgent) && !/Edg\//i.test(navigator.userAgent);
            this.showToast(isIOS
                ? 'Para instalar esta tienda en iPhone: abre Safari, pulsa Compartir y selecciona “Añadir a pantalla de inicio”.'
                : isChrome
                    ? 'Chrome aún no habilitó la instalación automática. Abre el menú ⋮ y comprueba si aparece “Instalar aplicación”. Si solo aparece “Añadir a pantalla de inicio”, la instalación nativa todavía no está disponible.'
                    : 'Abre esta tienda en Google Chrome para comprobar la opción de instalación.', 'warning');
            return;
        }

        this.deferredInstallPrompt = null;
        let installed = false;
        const onInstalled = () => { installed = true; };
        window.addEventListener('appinstalled', onInstalled, { once: true });

        try {
            // prompt() se ejecuta directamente dentro del gesto del usuario.
            await promptEvent.prompt();
            const choice = await promptEvent.userChoice;

            if (choice?.outcome !== 'accepted') {
                window.removeEventListener('appinstalled', onInstalled);
                this.showToast('La instalación fue cancelada en el navegador.', 'warning');
                return;
            }

            // "accepted" no demuestra que la PWA ya esté instalada.
            await new Promise(resolve => {
                if (installed) return resolve();
                const timer = window.setTimeout(resolve, 10000);
                window.addEventListener('appinstalled', () => {
                    window.clearTimeout(timer);
                    installed = true;
                    resolve();
                }, { once: true });
            });

            if (installed) {
                this.showToast('Tienda instalada correctamente.');
            } else {
                this.showToast('Chrome aceptó la solicitud, pero no confirmó la instalación. Revisa el menú de Chrome antes de volver a intentarlo.', 'warning');
            }
        } catch (error) {
            console.error('[Store PWA] Error durante la instalación:', error);
            this.showToast('Chrome no pudo completar la instalación. Inténtalo nuevamente.', 'warning');
        } finally {
            window.removeEventListener('appinstalled', onInstalled);
        }
    },

    installBookingStore() { return this.installStore(); },

    initBookingInstall() {
        const setInstallControlsVisible = visible => {
            document.querySelectorAll(
                '[data-store-install], .booking-header-actions button[aria-label="Instalar tienda"]'
            ).forEach(button => {
                button.hidden = !visible;
            });
        };

        const isStandalone = window.matchMedia('(display-mode: standalone)').matches ||
            window.navigator.standalone === true;
        if (isStandalone) {
            setInstallControlsVisible(false);
            return;
        }

        // El botón permanece disponible aunque Chrome todavía no haya emitido
        // beforeinstallprompt; el clic explicará cómo continuar sin crear accesos directos.
        setInstallControlsVisible(true);

        // La invitación puede llegar antes o después de iniciar la tienda.
        // Mantener el mismo estado para ventas y reservas, incluso si el
        // encabezado de reservas se crea dinámicamente después del inicio.
        this.deferredInstallPrompt = window.__storeInstallPrompt || this.deferredInstallPrompt || null;
        // No ocultar el control si Chrome aún no ha emitido beforeinstallprompt:
        // el usuario podrá consultar las opciones de instalación del navegador.

        if (this._storeInstallEventsBound) return;
        this._storeInstallEventsBound = true;
        window.__storeInstallPrompt = null;

        window.addEventListener('storeinstallprompt', event => {
            this.deferredInstallPrompt = event.detail || window.__storeInstallPrompt || null;
            setInstallControlsVisible(true);
        });

        window.addEventListener('appinstalled', () => {
            this.deferredInstallPrompt = null;
            window.__storeInstallPrompt = null;
            setInstallControlsVisible(false);
            this.showToast('Aplicación de la tienda instalada correctamente.');
        });
    },

    readLocalJSON(key, fallback = {}) {
        try {
            const raw = localStorage.getItem(key);
            return raw ? JSON.parse(raw) : fallback;
        } catch (error) {
            console.warn(`[StoreUI] Datos locales inválidos en ${key}; se usa un valor seguro.`, error);
            return fallback;
        }
    },

    readLikes() {
        const value = this.readLocalJSON('tienda-fg_likes', {});
        return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    },

    animateProductEntries() {
        const cards = document.querySelectorAll('#dynamicContent .producto-card, #bookingStorefront .booking-service-card');
        const sections = document.querySelectorAll('#dynamicContent .category-section, #bookingStorefront .booking-section, .style-finder, .editorial-lookbook, .exclusive-capsule, .editorial-campaign');
        const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (reduceMotion || typeof IntersectionObserver !== 'function') {
            cards.forEach(card => card.classList.add('product-entered'));
            sections.forEach(section => section.classList.add('scroll-section-entered'));
            return;
        }
        if (this.productEntryObserver) this.productEntryObserver.disconnect();
        this.productEntryObserver = new IntersectionObserver((entries, observer) => {
            entries.forEach(entry => {
                if (!entry.isIntersecting) return;
                entry.target.classList.add(entry.target.matches('.producto-card, .booking-service-card') ? 'product-entered' : 'scroll-section-entered');
                observer.unobserve(entry.target);
            });
        }, { threshold: 0.1, rootMargin: '0px 0px -28px 0px' });
        cards.forEach(card => { card.classList.remove('product-entered'); this.productEntryObserver.observe(card); });
        sections.forEach(section => { section.classList.add('scroll-section-reveal'); section.classList.remove('scroll-section-entered'); this.productEntryObserver.observe(section); });
    },

    animateModalContent(container) {
        if (!container) return;
        const selector = [
            '.modal-product-gallery', '.modal-product-info > *', '.booking-modal-service > *',
            '.booking-modal-content > *', '.booking-form-section', '.booking-form-summary',
            '.booking-submit-btn', '.booking-modal-content .booking-form-note',
            '.saved-order-card', '.profile-entry > *', '.profile-error > *'
        ].join(',');
        const items = Array.from(container.querySelectorAll(selector));
        if (!items.length) return;
        const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        items.forEach((item, index) => {
            item.classList.add('modal-reveal-item');
            item.style.setProperty('--modal-reveal-index', String(Math.min(index, 12)));
        });
        if (reduceMotion || typeof IntersectionObserver !== 'function') {
            items.forEach(item => item.classList.add('is-visible'));
            return;
        }
        const candidates = [container.querySelector('.modal-product-info'), container].filter(Boolean);
        const scrollRoot = candidates.find(node => node.scrollHeight > node.clientHeight + 8) || container;
        if (this.modalContentObserver) this.modalContentObserver.disconnect();
        this.modalContentObserver = new IntersectionObserver((entries, observer) => {
            entries.forEach(entry => {
                if (!entry.isIntersecting) return;
                entry.target.classList.add('is-visible');
                observer.unobserve(entry.target);
            });
        }, { root: container, threshold: 0.08, rootMargin: '0px 0px -28px 0px' });
        items.forEach(item => this.modalContentObserver.observe(item));
        const updateProgress = () => {
            const max = Math.max(1, scrollRoot.scrollHeight - scrollRoot.clientHeight);
            const progress = Math.max(0, Math.min(1, scrollRoot.scrollTop / max));
            container.style.setProperty('--modal-scroll-progress', String(progress));
        };
        if (this.modalScrollRoot && this.modalScrollHandler) this.modalScrollRoot.removeEventListener('scroll', this.modalScrollHandler);
        this.modalScrollRoot = scrollRoot;
        this.modalScrollHandler = updateProgress;
        scrollRoot.addEventListener('scroll', updateProgress, { passive: true });
        updateProgress();
    },

    animateModalPrice(targetPrice, bookingMode = false) {
        const element = document.querySelector(bookingMode ? '.booking-modal-service-copy > strong' : '.modal-price-value');
        if (!element) return;
        const target = Math.max(0, Number(targetPrice) || 0);
        const step = target > 0 ? Math.min(100, target) : 1;
        const duration = Math.min(1500, Math.max(450, Math.ceil(target / 100) * 35));
        const start = performance.now();
        if (this.modalPriceFrame) cancelAnimationFrame(this.modalPriceFrame);
        const render = now => {
            const progress = Math.min(1, (now - start) / duration);
            const eased = 1 - Math.pow(1 - progress, 3);
            const value = progress >= 1 ? target : Math.floor((target * eased) / step) * step;
            element.textContent = this.formatPrice(value);
            if (progress < 1) this.modalPriceFrame = requestAnimationFrame(render);
            else element.textContent = this.formatPrice(target);
        };
        element.textContent = this.formatPrice(0);
        this.modalPriceFrame = requestAnimationFrame(render);
    },

    formatPrice(priceCUP) {
        if (this.currentCurrency === 'CUP') return `$${Number(priceCUP).toFixed(0)}`;
        const v = priceCUP / this.exchangeRates[this.currentCurrency];
        return `${this.currentCurrency} ${v.toFixed(2)}`;
    },

    animateBookingReservationArrival() {
        const button = document.querySelector('[data-booking-reservations-nav]');
        if (!button) return;
        button.classList.remove('booking-reservation-arrival');
        void button.offsetWidth;
        button.classList.add('booking-reservation-arrival');
        button.setAttribute('aria-label', 'Reservas. Nueva solicitud recibida');
        clearTimeout(this.bookingArrivalTimer);
        this.bookingArrivalTimer = setTimeout(() => {
            button.classList.remove('booking-reservation-arrival');
            button.setAttribute('aria-label', 'Reservas');
        }, 4200);
    },

    showToast(message, type = 'success') {
        const toast = document.getElementById('toast');
        const icon = toast?.querySelector('i');
        const msg = document.getElementById('toastMsg');
        if (!toast || !icon || !msg) return;

        const normalizedType = ['success', 'warning', 'error'].includes(type) ? type : 'success';
        const icons = {
            success: 'fas fa-check',
            warning: 'fas fa-exclamation',
            error: 'fas fa-times'
        };
        toast.classList.remove('toast--success', 'toast--warning', 'toast--error');
        toast.classList.add(`toast--${normalizedType}`);
        toast.dataset.type = normalizedType;
        icon.className = icons[normalizedType];
        msg.textContent = String(message || '');

        toast.classList.add('mostrar');
        clearTimeout(toast._timeout);
        toast._timeout = setTimeout(() => toast.classList.remove('mostrar'), 3000);
    },

    renderCategorias(categorias) {
        const nav = document.getElementById('categoryNav');
        if (!nav) return;
        
        let html = `<a class="cat-link active" data-cat="todos"><i class="fas fa-th-large"></i> Todos</a>`;
        categorias.forEach(c => {
            const category = String(c || '').trim().slice(0, 40);
            if (!category) return;
            const safeCategory = StoreUtils.escapeHtml(category);
            html += `<a class="cat-link" data-cat="${safeCategory}"><i class="fas fa-tag"></i> ${safeCategory.charAt(0).toUpperCase() + safeCategory.slice(1)}</a>`;
        });
        nav.innerHTML = html;
        nav.querySelectorAll('[data-cat]').forEach(link => {
            link.addEventListener('click', () => StoreApp.filterByCategory(link.dataset.cat));
        });
    },

    toggleBookingFavorite(button, productId) {
        const likes = this.readLikes();
        const key = String(productId);
        likes[key] = !likes[key];
        try {
            localStorage.setItem('tienda-fg_likes', JSON.stringify(likes));
        } catch (error) {
            console.warn('[StoreUI] No se pudo guardar el favorito.', error);
            this.showToast('No se pudo guardar el favorito en este dispositivo.', 'warning');
            return;
        }
        button.classList.toggle('active', Boolean(likes[key]));
        button.setAttribute('aria-pressed', String(Boolean(likes[key])));
        button.innerHTML = '<i class="' + (likes[key] ? 'fas' : 'far') + ' fa-heart"></i>';
    },

    renderBookingStorefront(products, categorias, currentCategory = 'todos') {
        this.initBookingInstall();
        document.getElementById('bookingStorefront')?.remove();

        const allProducts = Array.isArray(products)
            ? products.filter(product => product.disponible === true || product.disponible === 'true')
            : [];
        const list = currentCategory === 'todos'
            ? allProducts
            : allProducts.filter(product => (product.categoria || 'otros') === currentCategory);
        const escape = value => StoreUtils.escapeHtml(String(value ?? ''));
        const imageOf = product => StoreUtils.escapeHtml(StoreUtils.safeImageUrl(
            Array.isArray(product.imagen) ? product.imagen[0] : product.imagen, ''
        ));
        const priceOf = product => this.formatPrice(Number(product.precio || 0));
        const likes = this.readLikes();
        const storeName = escape(StoreApp.storeInfo?.nombre || 'Atelier');
        const storeMark = escape((StoreApp.storeInfo?.nombre || 'Atelier').trim().charAt(0).toUpperCase() || 'A');
        const logoUrl = StoreApp.storeConfig?.branding?.logo_url
            ? escape(StoreUtils.safeImageUrl(StoreApp.storeConfig.branding.logo_url, ''))
            : '';
        const brandMarkHtml = logoUrl
            ? '<img class="booking-brand-logo" src="' + logoUrl + '" alt="' + storeName + '" loading="eager">'
            : '<span class="booking-brand-mark">' + storeMark + '</span>';
        const specialty = String(StoreApp.storeConfig?.branding?.booking_specialty || 'Servicios').trim().slice(0, 60) || 'Servicios';
        const specialtyLabel = escape(specialty);
        const tagline = escape(StoreApp.storeConfig?.branding?.tagline || specialty.toUpperCase());
        const heroTitle = escape(StoreApp.storeConfig?.branding?.booking_title || ('Descubre nuestros servicios de ' + specialty.toLowerCase()));
        const description = escape(StoreApp.storeConfig?.branding?.booking_description || ('Explora nuestros servicios de ' + specialty.toLowerCase() + ', elige tu favorito y reserva tu cita.'));
        const configuredHero = StoreApp.storeConfig?.branding?.booking_hero_image;
        const ownerImage = StoreApp.storeConfig?.branding?.owner_image_url;
        const heroProduct = allProducts.find(product => imageOf(product));
        const heroImage = ownerImage
            ? escape(StoreUtils.safeImageUrl(ownerImage, ''))
            : (configuredHero
                ? escape(StoreUtils.safeImageUrl(configuredHero, ''))
                : (heroProduct ? imageOf(heroProduct) : ''));
        const ownerImagePositionX = Math.min(140, Math.max(100, Number(StoreApp.storeConfig?.branding?.owner_image_position_x ?? 100) || 100));
        const categoryNames = Array.isArray(categorias) ? categorias.filter(Boolean).slice(0, 10) : [];
        const categoryImage = category => {
            const product = allProducts.find(item => (item.categoria || 'otros') === category && imageOf(item));
            return product ? imageOf(product) : (heroProduct ? imageOf(heroProduct) : '');
        };
        const categoryButtons = categoryNames.map(category => {
            const image = categoryImage(category);
            const active = currentCategory === category;
            return '<button class="booking-tone-option" type="button" data-category="' + escape(category) + '" aria-pressed="' + String(active) + '">' +
                (image ? '<img src="' + image + '" alt="" loading="lazy" decoding="async">' : '<span class="booking-tone-fallback"><i class="fas fa-sparkles"></i></span>') +
                '<span>' + escape(category.charAt(0).toUpperCase() + category.slice(1)) + '</span></button>';
        }).join('');
        const allImage = heroProduct ? imageOf(heroProduct) : '';
        const allButton = '<button class="booking-tone-option ' + (currentCategory === 'todos' ? 'active' : '') + '" type="button" data-category="todos" aria-pressed="' + String(currentCategory === 'todos') + '">' +
            (allImage ? '<img src="' + allImage + '" alt="" loading="lazy" decoding="async">' : '<span class="booking-tone-fallback"><i class="fas fa-th-large"></i></span>') +
            '<span>Todos</span></button>';

        const featuredProducts = allProducts.slice(0, 6);
        const featuredCarousel = featuredProducts.length ? '<section class="booking-section booking-featured-section" aria-label="Servicios destacados"><div class="booking-section-heading"><h2>Destacados de ' + specialtyLabel + '</h2><div class="booking-featured-controls"><button type="button" data-booking-featured-direction="prev" aria-label="Servicio anterior"><i class="fas fa-chevron-left"></i></button><button type="button" data-booking-featured-direction="next" aria-label="Servicio siguiente"><i class="fas fa-chevron-right"></i></button></div></div><div class="booking-featured-track" id="bookingFeaturedTrack" tabindex="0" aria-label="Desliza para explorar servicios destacados">' + featuredProducts.map((product, index) => { const id = Number(product.id); const name = escape(product.nombre || ('Servicio de ' + specialty.toLowerCase())); const image = imageOf(product); const duration = escape(product.duracion || product.duration || '60 min'); return '<button class="booking-featured-card" type="button" data-product-id="' + id + '" onclick="StoreApp.openProductModal(' + id + ')" aria-label="Ver ' + name + '">' + (image ? '<img src="' + image + '" alt="" loading="' + (index < 2 ? 'eager' : 'lazy') + '" decoding="async">' : '<span class="booking-featured-fallback"><i class="fas fa-spa"></i></span>') + '<span class="booking-featured-copy"><small>DESTACADO · ' + duration + '</small><strong>' + name + '</strong><span>Ver servicio <i class="fas fa-arrow-right"></i></span></span></button>'; }).join('') + '</div></section>' : '';

        const serviceHTML = list.map((product, index) => {
            const id = Number(product.id);
            const name = escape(product.nombre || ('Servicio de ' + specialty.toLowerCase()));
            const image = imageOf(product);
            const duration = escape(product.duracion || product.duration || '60 min');
            const category = escape(product.categoria || 'Diseño');
            const favorite = Boolean(likes[String(product.id)]);
            const rating = StoreApp.productRatings?.[product.id] || { sum: 0, count: 0 };
            const ratingCount = Number(rating.count) || 0;
            const ratingAverage = ratingCount > 0 ? ((Number(rating.sum) || 0) / ratingCount).toFixed(1) : '0.0';
            const roundedRating = ratingCount > 0 ? Math.max(1, Math.min(5, Math.round(Number(ratingAverage)))) : 0;
            const ratingLabel = ratingCount ? 'Valoración ' + ratingAverage + ' de 5, ' + ratingCount + ' votos' : 'Servicio sin valoraciones';
            const ratingHtml = '<div class="booking-service-rating" aria-label="' + ratingLabel + '"><span class="booking-rating-stars" aria-hidden="true">' + '★'.repeat(roundedRating) + '☆'.repeat(5 - roundedRating) + '</span><span class="booking-rating-value">' + (ratingCount ? ratingAverage : 'Nuevo') + '</span><span class="booking-rating-count">(' + ratingCount + ')</span></div>';
            const tag = index === 0 ? 'TENDENCIA' : (index === 1 ? 'MINIMAL' : 'DESTACADO');
            return '<article class="booking-service-card" data-product-id="' + id + '">' +
                '<div class="booking-service-media" role="button" tabindex="0" aria-label="Ver detalles de ' + name + '" onclick="if(!event.target.closest(\'button\')) StoreApp.openProductModal(' + id + ')" onkeydown="if(event.target===this&&(event.key===\'Enter\'||event.key===\' \')){event.preventDefault();StoreApp.openProductModal(' + id + ')}">' +
                    '<img src="' + image + '" alt="' + name + '" loading="' + (index < 2 ? 'eager' : 'lazy') + '" decoding="async">' +
                    '<span class="booking-service-tag">' + tag + '</span>' +
                    '<button class="booking-favorite ' + (favorite ? 'active' : '') + '" type="button" aria-label="Añadir ' + name + ' a favoritos" aria-pressed="' + String(favorite) + '" onclick="StoreUI.toggleBookingFavorite(this,' + id + ')"><i class="' + (favorite ? 'fas' : 'far') + ' fa-heart"></i></button>' +
                '</div>' +
                '<div class="booking-service-info"><h3>' + name + '</h3>' + ratingHtml +
                    '<p>' + duration + ' · ' + category + '</p>' +
                    '<div class="booking-service-bottom"><strong>' + priceOf(product) + '</strong>' +
                    '<button type="button" onclick="StoreApp.openProductModal(' + id + ')"><i class="far fa-calendar"></i> Reservar</button></div>' +
                '</div></article>';
        }).join('');

        const shell = document.createElement('div');
        shell.id = 'bookingStorefront';
        shell.innerHTML = `
          <header class="booking-header">
            <a class="booking-brand" href="#bookingHome" aria-label="${storeName}, inicio">
              ${brandMarkHtml}<span><strong>${storeName}</strong><small>${tagline}</small></span>
            </a>
            <div class="booking-header-actions">
              <button type="button" id="bookingPromotedMenuToggle" aria-label="Explorar servicios destacados" title="Explorar servicios destacados" aria-expanded="false" aria-controls="bookingPromotedWrap" hidden onclick="StoreApp.toggleBookingPromotedMenu()"><i class="fas fa-bars" aria-hidden="true"></i></button>
              <button type="button" aria-label="Compartir tienda" title="Compartir tienda" data-store-share aria-expanded="false" onclick="StoreUI.shareStore(this)"><i class="fas fa-share-alt"></i></button>
              <button type="button" aria-label="Abrir perfil" onclick="StoreApp.abrirMiPerfil()"><i class="fas fa-user"></i></button>
              <section class="booking-promoted-wrap booking-promoted-header-panel" id="bookingPromotedWrap" hidden aria-label="Servicios de negocios con promoción pagada"><div id="bookingPromotedServices"></div></section>
            </div>
          </header>
          <main id="bookingHome" class="booking-main">
            <section class="booking-hero" style="${heroImage ? "--booking-hero-image:url('" + heroImage + "');" : ''}--booking-owner-image-position:${ownerImagePositionX}%">
              <div class="booking-hero-copy"><h1>${heroTitle}</h1><p>${description}</p>
                <button type="button" onclick="document.getElementById('bookingServices').scrollIntoView({behavior:'smooth'})">Explorar Colección <i class="fas fa-arrow-right"></i></button>
              </div>
            </section>
            ${featuredCarousel}
            <section class="booking-section booking-tones" aria-labelledby="bookingTonesTitle">
              <h2 id="bookingTonesTitle"><span aria-hidden="true">✦</span> Explora ${specialtyLabel}</h2>
              <div class="booking-tone-track">${allButton}${categoryButtons || '<p class="booking-empty">Próximamente habrá más estilos.</p>'}</div>
            </section>
            <section id="bookingServices" class="booking-section booking-services">
              <div class="booking-section-heading"><h2>Todos los servicios</h2><span>Ver colección <i class="fas fa-arrow-right"></i></span></div>
              <div class="booking-service-grid">${serviceHTML || (StoreApp.serverOnline ? '<p class="booking-empty">No hay diseños disponibles en este momento.</p>' : '<div class="booking-loading-card" aria-hidden="true"></div><div class="booking-loading-card" aria-hidden="true"></div>')}</div>
            </section>
            <section class="booking-cta"><button type="button" onclick="document.getElementById('bookingServices').scrollIntoView({behavior:'smooth'})">Continuar con tu Reserva <i class="fas fa-arrow-right"></i></button></section>
          </main>
          <nav class="booking-bottom-nav" aria-label="Navegación principal">
            <button type="button" aria-label="Ver planes disponibles" onclick="openOverlay(\'plans\')"><i class="fas fa-tags"></i><span>Planes</span></button>
            <button type="button" onclick="document.getElementById('bookingServices').scrollIntoView({behavior:'smooth'})"><i class="fas fa-swatchbook"></i><span>Catálogo</span></button>
            <button type="button" data-booking-reservations-nav aria-label="Reservas" onclick="document.getElementById('bookingServices').scrollIntoView({behavior:'smooth'})"><i class="far fa-calendar"></i><span>Reservas</span></button>
            <button type="button" onclick="StoreApp.abrirMiPerfil()"><i class="far fa-user"></i><span>Perfil</span></button>
          </nav>`;
        document.body.appendChild(shell);
        StoreApp.loadPromotedStores().then(stores => {
            const wrap = shell.querySelector('#bookingPromotedWrap');
            const target = shell.querySelector('#bookingPromotedServices');
            const button = shell.querySelector('#bookingPromotedMenuToggle');
            if (!wrap || !target || !button) return;
            StoreApp.renderPromotedStores(target, stores);
            wrap.hidden = true;
            button.hidden = target.hidden;
        });
        shell.querySelectorAll('.booking-tone-option[data-category]').forEach(button => {
            button.addEventListener('click', () => StoreApp.filterByCategory(button.dataset.category));
        });
        const featuredTrack = shell.querySelector('#bookingFeaturedTrack');
        if (featuredTrack) shell.querySelectorAll('[data-booking-featured-direction]').forEach(button => button.addEventListener('click', () => {
            const card = featuredTrack.querySelector('.booking-featured-card');
            const step = card ? card.getBoundingClientRect().width + 14 : featuredTrack.clientWidth * 0.85;
            featuredTrack.scrollBy({ left: step * (button.dataset.bookingFeaturedDirection === 'next' ? 1 : -1), behavior: 'smooth' });
        }));
        if (!list.length) shell.querySelector('.booking-services')?.classList.add('is-empty');
    },

    renderEditorialLookbook(products) {
        const track = document.getElementById('storeLookbookTrack');
        if (!track) return;
        const items = (Array.isArray(products) ? products : []).filter(product => {
            const image = Array.isArray(product.imagen) ? product.imagen[0] : product.imagen;
            return image && !String(image).includes('placeholder');
        }).slice(0, 6);
        if (!items.length) {
            track.innerHTML = '<p class="editorial-lookbook-empty">Próximamente encontrarás aquí nuestra selección destacada.</p>';
            return;
        }
        track.innerHTML = items.map((product, index) => {
            const image = StoreUtils.escapeHtml(StoreUtils.safeImageUrl(Array.isArray(product.imagen) ? product.imagen[0] : product.imagen, ''));
            const name = StoreUtils.escapeHtml(product.nombre || 'Producto destacado');
            const price = this.formatPrice(Number(product.precio || 0) * (1 - Number(product.descuento || 0) / 100));
            const id = StoreUtils.escapeHtml(product.id);
            const available = product.disponible === true || product.disponible === 'true';
            return '<button class="editorial-lookbook-card" type="button" data-product-id="' + id + '" onclick="StoreApp.openProductModal(this.dataset.productId)" aria-label="Ver ' + name + '">' +
                '<img src="' + image + '" alt="' + name + '" loading="' + (index < 2 ? 'eager' : 'lazy') + '" decoding="async">' +
                '<span class="editorial-lookbook-badge">' + (available ? (index === 0 ? 'Selección destacada' : 'Tendencia') : 'Agotado') + '</span>' +
                '<span class="editorial-lookbook-copy"><strong>' + name + '</strong><small>' + StoreUtils.escapeHtml(product.categoria || 'Colección') + '</small><b>' + price + '</b></span></button>';
        }).join('');
        this.initEditorialLookbook(track);
    },

    initEditorialLookbook(track) {
        if (track._lookbookTimer) window.clearInterval(track._lookbookTimer);
        const section = track.closest('.editorial-lookbook');
        if (!section || track.children.length < 2) return;
        const move = direction => {
            const card = track.querySelector('.editorial-lookbook-card');
            const step = card ? card.getBoundingClientRect().width + 14 : track.clientWidth * .85;
            const max = track.scrollWidth - track.clientWidth;
            if (direction > 0 && track.scrollLeft >= max - 8) track.scrollTo({left: 0, behavior: 'smooth'});
            else if (direction < 0 && track.scrollLeft <= 8) track.scrollTo({left: max, behavior: 'smooth'});
            else track.scrollBy({left: step * direction, behavior: 'smooth'});
        };
        section.querySelectorAll('[data-lookbook-direction]').forEach(button => {
            button.onclick = () => move(button.dataset.lookbookDirection === 'next' ? 1 : -1);
        });
        const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        if (track._lookbookPauseHandler) {
            ['pointerdown', 'touchstart', 'wheel', 'focusin'].forEach(eventName => track.removeEventListener(eventName, track._lookbookPauseHandler));
        }
        let interactionUntil = 0;
        track._lookbookPauseHandler = () => { interactionUntil = Date.now() + 6500; };
        ['pointerdown', 'touchstart', 'wheel', 'focusin'].forEach(eventName => track.addEventListener(eventName, track._lookbookPauseHandler, { passive: true }));
        if (!reducedMotion) {
            track._lookbookTimer = window.setInterval(() => {
                if (!section.matches(':hover') && !track.contains(document.activeElement) && Date.now() > interactionUntil) move(1);
            }, 4200);
        }
    },

    renderExclusiveCapsule(products) {
        const section = document.getElementById('storeExclusiveSection');
        const imageElement = document.getElementById('storeExclusiveImage');
        const titleElement = document.getElementById('storeExclusiveTitle');
        const descriptionElement = document.getElementById('storeExclusiveDescription');
        const priceElement = document.getElementById('storeExclusivePrice');
        const action = document.getElementById('storeExclusiveAction');
        if (!section || !imageElement || !titleElement || !descriptionElement || !priceElement || !action) return;
        const availableProducts = Array.isArray(products) ? products : [];
        const product = availableProducts.find(item => /exclusiv|premium|destacad/i.test(String(item.categoria || ''))) || availableProducts.find(item => Array.isArray(item.imagen) ? item.imagen.length > 0 : Boolean(item.imagen));
        if (!product) {
            section.hidden = true;
            action.onclick = null;
            return;
        }
        const image = StoreUtils.safeImageUrl(Array.isArray(product.imagen) ? product.imagen[0] : product.imagen, '');
        if (!image) { section.hidden = true; return; }
        imageElement.src = image;
        imageElement.alt = String(product.nombre || 'Producto exclusivo');
        titleElement.textContent = String(product.nombre || 'Selección especial');
        descriptionElement.textContent = String(product.descripcion || 'Una pieza seleccionada de nuestra colección.').slice(0, 130);
        priceElement.textContent = this.formatPrice(Number(product.precio || 0) * (1 - Number(product.descuento || 0) / 100));
        action.onclick = () => StoreApp.openProductModal(product.id);
        section.hidden = false;
    },

    renderContent(products, categorias, currentCategory) {
        // Cada modalidad renderiza una única experiencia. El escaparate de reservas
        // no debe heredar el catálogo, carruseles ni controles de compra.
        if (StoreApp.isBookingMode) {
            this.renderBookingStorefront(products, categorias, currentCategory);
            return;
        }
        document.getElementById('bookingStorefront')?.remove();
        this.renderEditorialLookbook(products);
        this.renderExclusiveCapsule(products);
        this.destroyCategoryCarousels();
        const container = document.getElementById('dynamicContent');
        const skeleton = document.getElementById('skeletonLoader');
        if (!container) return;
        if (skeleton) skeleton.style.display = 'none';

        if (!products || products.length === 0) {
            container.innerHTML = '<div style="grid-column:1/-1; text-align:center; padding:40px;"><i class="fas fa-box-open" style="font-size:3rem;color:#cbd5e1;margin-bottom:15px;"></i><h3>No hay productos disponibles</h3></div>';
            return;
        }

        let html = '';
        const likes = this.readLikes();
        const catsToRender = currentCategory === 'todos' ? categorias : [currentCategory];

        catsToRender.forEach(cat => {
            let prodsCat = products.filter(p => (p.categoria || 'otros') === cat);
            if (prodsCat.length === 0) return;

            prodsCat.sort((a, b) => (likes[b.id] ? 1 : 0) - (likes[a.id] ? 1 : 0));


            const carouselProds = prodsCat.filter(p => {
                const image = Array.isArray(p.imagen) ? p.imagen[0] : p.imagen;
                return image && !image.includes('placeholder');
            }).slice(0, 5);
            const carouselId = 'category-carousel-' + catsToRender.indexOf(cat);
            const escapeHtml = value => String(value ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

            html += '<div class="category-section mt-4 mb-4" style="grid-column: 1 / -1;">' +
                '<h3><i class="fas fa-layer-group"></i> ' + escapeHtml(cat.charAt(0).toUpperCase() + cat.slice(1)) + '</h3>';

            if (carouselProds.length > 0) {
                const slidesHtml = carouselProds.map((p, index) => {
                    const rawImage = Array.isArray(p.imagen) ? p.imagen[0] : p.imagen;
                    const image = StoreUtils.escapeHtml(StoreUtils.safeImageUrl(rawImage));
                    const prioritizeImage = catsToRender.indexOf(cat) === 0 && index === 0;
                    const imageLoading = prioritizeImage ? 'eager' : 'lazy';
                    const name = escapeHtml(p.nombre || 'Producto destacado');
                    const productId = escapeHtml(p.id);
                    const price = Number(p.precio || 0) * (1 - Number(p.descuento || 0) / 100);
                    const discount = Number(p.descuento || 0);
                    return '<article class="category-carousel-slide" data-product-id="' + productId + '" role="button" tabindex="0" onclick="StoreApp.openProductModal(this.dataset.productId)" onkeydown="if(event.keyCode===13||event.keyCode===32){event.preventDefault();StoreApp.openProductModal(this.dataset.productId)}" aria-label="Ver detalles de ' + name + '" aria-hidden="' + (index !== 0) + '">' +
                        '<div class="category-carousel-media"><img src="' + image + '" alt="' + name + '" loading="' + imageLoading + '"' + (prioritizeImage ? ' fetchpriority="high"' : '') + ' data-fallback="https://images.unsplash.com/photo-1560393464-5c69a73c5770?q=80&w=500&auto=format&fit=crop" data-fallback-alt="Imagen no disponible" onerror="this.onerror=null;this.src=this.dataset.fallback;this.alt=this.dataset.fallbackAlt" decoding="async" draggable="false"></div>' +
                        '<div class="category-carousel-copy">' +
                        '<span class="category-carousel-kicker">SELECCIÓN DESTACADA</span>' +
                        '<h4>' + name + '</h4>' +
                        '<p>Una elección pensada para acompañarte cada día.</p>' +
                        '<div class="category-carousel-price-row"><strong>' + this.formatPrice(price) + '</strong>' +
                        (discount > 0 ? '<span class="category-carousel-discount">-' + discount + '%</span>' : '') + '</div>' +
                        '<span class="category-carousel-count">' + String(index + 1).padStart(2, '0') + ' <i>/</i> ' +
                        String(carouselProds.length).padStart(2, '0') + '</span></div></article>';
                }).join('');

                const dotsHtml = carouselProds.map((p, index) =>
                    '<button class="category-carousel-dot' + (index === 0 ? ' active' : '') +
                    '" type="button" aria-label="Ir al producto ' + (index + 1) +
                    '" aria-current="' + (index === 0 ? 'true' : 'false') +
                    '" onclick="StoreUI.goToCategorySlide(\'' + carouselId + '\', ' + index + ')"></button>'
                ).join('');

                html += '<section class="category-carousel-container" id="' + carouselId +
                    '" aria-roledescription="carrusel" aria-label="Productos destacados de ' + escapeHtml(cat) + '">' +
                    '<div class="category-carousel-viewport" id="' + carouselId +
                    '-viewport" tabindex="0" role="region" aria-label="Desliza para explorar productos">' +
                    '<div class="category-carousel-slides" id="' + carouselId + '-slides">' + slidesHtml + '</div></div>' +
                    '<div class="category-carousel-footer"><div class="category-carousel-pagination" aria-label="Paginación del carrusel">' +
                    dotsHtml + '</div><div class="category-carousel-navigation">' +
                    '<button type="button" class="category-carousel-arrow" aria-label="Producto anterior" onclick="StoreUI.moveCategoryCarousel(\'' +
                    carouselId + '\', -1)"><i class="fas fa-arrow-left"></i></button>' +
                    '<button type="button" class="category-carousel-arrow" aria-label="Producto siguiente" onclick="StoreUI.moveCategoryCarousel(\'' +
                    carouselId + '\', 1)"><i class="fas fa-arrow-right"></i></button></div></div>' +
                    '<div class="category-carousel-progress" aria-hidden="true"><span></span></div></section>';
            }
            html += `<div class="grid-productos">`;
            prodsCat.forEach(p => {
                html += this.renderProductCard(p, likes);
            });
            html += `</div></div>`;
        });

        container.innerHTML = html;

        catsToRender.forEach((cat, index) => {
            const carouselId = 'category-carousel-' + index;
            if (document.getElementById(carouselId + '-slides')) this.initCategoryCarousel(carouselId);
        });
    },

    destroyCategoryCarousels() {
        Object.values(this.carouselIntervals).forEach(timer => clearInterval(timer));
        this.carouselIntervals = {};
        if (this.carouselVisibilityObserver) {
            this.carouselVisibilityObserver.disconnect();
            this.carouselVisibilityObserver = null;
        }
        this.carouselStates = {};
    },

    initCategoryCarousel(carouselId) {
        const container = document.getElementById(carouselId);
        const viewport = document.getElementById(carouselId + '-viewport');
        const slides = document.getElementById(carouselId + '-slides');
        if (!container || !viewport || !slides) return;
        const total = slides.children.length;
        if (total <= 1) return;

        const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
        this.carouselStates[carouselId] = { index: 0, total, paused: reducedMotion, visible: false, reducedMotion, startX: 0, pointerDown: false, suppressClick: false };
        const state = this.carouselStates[carouselId];

        if (!reducedMotion) {
            if (typeof IntersectionObserver === 'function') {
                if (!this.carouselVisibilityObserver) {
                    this.carouselVisibilityObserver = new IntersectionObserver(entries => {
                        entries.forEach(entry => {
                            const carouselState = this.carouselStates[entry.target.id];
                            if (!carouselState) return;
                            carouselState.visible = entry.isIntersecting && entry.intersectionRatio >= 0.25;
                            if (carouselState.visible) this.scheduleCategoryCarousel(entry.target.id);
                            else {
                                clearInterval(this.carouselIntervals[entry.target.id]);
                                this.carouselIntervals[entry.target.id] = null;
                            }
                        });
                    }, { threshold: [0, 0.25, 0.5] });
                }
                this.carouselVisibilityObserver.observe(container);
            } else {
                state.visible = true;
                this.scheduleCategoryCarousel(carouselId);
            }
        }

        viewport.addEventListener('pointerdown', event => {
            if (event.pointerType === 'mouse' && event.button !== 0) return;
            if (event.isPrimary === false) return;
            state.startX = event.clientX;
            state.pointerId = event.pointerId;
            state.pointerDown = true;
            if (event.pointerType !== 'mouse') this.pauseCategoryCarousel(carouselId, true);
            try { viewport.setPointerCapture(event.pointerId); } catch (e) {}
        });
        viewport.addEventListener('pointerup', event => {
            if (!state.pointerDown || (state.pointerId !== undefined && event.pointerId !== state.pointerId)) return;
            const delta = event.clientX - state.startX;
            state.pointerDown = false;
            state.pointerId = undefined;
            if (event.pointerType !== 'mouse') this.pauseCategoryCarousel(carouselId, false);
            if (Math.abs(delta) > 45) {
                state.suppressClick = true;
                this.moveCategoryCarousel(carouselId, delta < 0 ? 1 : -1);
                setTimeout(() => { state.suppressClick = false; }, 450);
            }
        });
        viewport.addEventListener('click', event => {
            if (!state.suppressClick) return;
            event.preventDefault();
            event.stopPropagation();
        }, true);
        viewport.addEventListener('pointercancel', () => { state.pointerDown = false; state.pointerId = undefined; this.pauseCategoryCarousel(carouselId, false); });
        viewport.addEventListener('keydown', event => {
            if (event.key === 'ArrowRight') {
                event.preventDefault();
                this.moveCategoryCarousel(carouselId, 1);
            } else if (event.key === 'ArrowLeft') {
                event.preventDefault();
                this.moveCategoryCarousel(carouselId, -1);
            }
        });
        container.addEventListener('mouseenter', () => this.pauseCategoryCarousel(carouselId, true));
        container.addEventListener('mouseleave', () => this.pauseCategoryCarousel(carouselId, false));
        container.addEventListener('focusin', () => this.pauseCategoryCarousel(carouselId, true));
        container.addEventListener('focusout', event => {
            if (!container.contains(event.relatedTarget)) this.pauseCategoryCarousel(carouselId, false);
        });

        this.goToCategorySlide(carouselId, 0, true);
        // Navegación manual: la diapositiva visible no cambia automáticamente.
    },

    scheduleCategoryCarousel(carouselId) {
        const state = this.carouselStates[carouselId];
        if (!state || state.paused || state.reducedMotion || !state.visible || state.total <= 1) return;
        clearInterval(this.carouselIntervals[carouselId]);
        this.carouselIntervals[carouselId] = setInterval(() => {
            this.goToCategorySlide(carouselId, (state.index + 1) % state.total);
        }, 3600);
    },

    pauseCategoryCarousel(carouselId, paused) {
        const state = this.carouselStates[carouselId];
        if (!state) return;
        state.paused = paused;
        const container = document.getElementById(carouselId);
        const progress = container?.querySelector('.category-carousel-progress span');
        if (progress) progress.style.animationPlayState = paused ? 'paused' : 'running';
        if (paused) {
            clearInterval(this.carouselIntervals[carouselId]);
            this.carouselIntervals[carouselId] = null;
        } else {
            this.scheduleCategoryCarousel(carouselId);
        }
    },

    moveCategoryCarousel(carouselId, direction) {
        const state = this.carouselStates[carouselId];
        if (!state) return;
        this.goToCategorySlide(carouselId, (state.index + direction + state.total) % state.total);
    },

    goToCategorySlide(carouselId, index, instant = false) {
        const state = this.carouselStates[carouselId];
        const slides = document.getElementById(carouselId + '-slides');
        const container = document.getElementById(carouselId);
        if (!state || !slides || !container) return;

        state.index = (index + state.total) % state.total;
        slides.style.transition = instant ? 'none' : '';
        slides.style.transform = 'translate3d(-' + (state.index * 100) + '%, 0, 0)';
        if (instant) requestAnimationFrame(() => { slides.style.transition = ''; });

        Array.from(slides.children).forEach((slide, slideIndex) => {
            const active = slideIndex === state.index;
            slide.setAttribute('aria-hidden', String(!active));
            slide.setAttribute('tabindex', active ? '0' : '-1');
        });
        container.querySelectorAll('.category-carousel-dot').forEach((dot, dotIndex) => {
            const active = dotIndex === state.index;
            dot.classList.toggle('active', active);
            dot.setAttribute('aria-current', String(active));
        });

        const progress = container.querySelector('.category-carousel-progress span');
        if (progress) {
            progress.style.animation = 'none';
            void progress.offsetWidth;
            progress.style.animation = '';
        }
        if (!state.paused && this.carouselIntervals[carouselId]) this.scheduleCategoryCarousel(carouselId);
    },
    refreshProductCardData() {
        document.querySelectorAll('.producto-card[data-product-id]').forEach(card => {
            const productId = card.dataset.productId;
            const finalPrice = Number(card.dataset.finalPrice);
            const priceElement = card.querySelector('.new-price');
            if (priceElement && Number.isFinite(finalPrice)) priceElement.textContent = this.formatPrice(finalPrice);

            const rating = StoreApp.productRatings?.[productId] || { sum: 0, count: 0 };
            const count = Number(rating.count) || 0;
            const average = count > 0 ? ((Number(rating.sum) || 0) / count).toFixed(1) : '0.0';
            const rounded = Math.max(1, Math.min(5, Math.round(Number(average))));
            const ratingElement = card.querySelector('.card-rating');
            if (ratingElement) ratingElement.setAttribute('aria-label', 'Valoración ' + average + ' de 5');
            const stars = ratingElement?.querySelector('.stars');
            const value = ratingElement?.querySelector('.rating-value');
            if (stars) stars.textContent = '★'.repeat(rounded) + '☆'.repeat(5 - rounded);
            if (value) value.textContent = average;
        });
        document.querySelectorAll('.booking-service-card[data-product-id]').forEach(card => {
            const rating = StoreApp.productRatings?.[card.dataset.productId] || { sum: 0, count: 0 };
            const count = Number(rating.count) || 0;
            const average = count > 0 ? ((Number(rating.sum) || 0) / count).toFixed(1) : '0.0';
            const rounded = count > 0 ? Math.max(1, Math.min(5, Math.round(Number(average)))) : 0;
            const ratingElement = card.querySelector('.booking-service-rating');
            if (!ratingElement) return;
            ratingElement.setAttribute('aria-label', count ? 'Valoración ' + average + ' de 5, ' + count + ' votos' : 'Servicio sin valoraciones');
            ratingElement.innerHTML = '<span class="booking-rating-stars" aria-hidden="true">' + '★'.repeat(rounded) + '☆'.repeat(5 - rounded) + '</span><span class="booking-rating-value">' + (count ? average : 'Nuevo') + '</span><span class="booking-rating-count">(' + count + ')</span>';
        });
    },

    renderProductCard(p, likes = null) {
        const d = Number(p.precio || 0) * (1 - (Number(p.descuento || 0) / 100));
        const available = p.disponible === true || p.disponible === 'true';
        const rawImg = Array.isArray(p.imagen) ? p.imagen[0] : p.imagen;
        const img = StoreUtils.escapeHtml(StoreUtils.safeImageUrl(rawImg, 'https://images.unsplash.com/photo-1560393464-5c69a73c5770?q=80&w=400&auto=format&fit=crop'));
        const safeName = StoreUtils.escapeHtml(p.nombre || 'Producto');
        const productId = Number.isSafeInteger(Number(p.id)) ? Number(p.id) : 0;

        const ratings = StoreApp.productRatings && typeof StoreApp.productRatings === 'object' ? StoreApp.productRatings : {};
        const favorites = likes && typeof likes === 'object' ? likes : this.readLikes();
        const pRating = ratings[productId] || { sum: 0, count: 0 };
        const avg = pRating.count > 0 ? (pRating.sum / pRating.count).toFixed(1) : '0.0';

        let footerHtml = '';
        if (this.storeReadOnly) {
            footerHtml = '<button class="btn-add" type="button" disabled style="width:100%;justify-content:center;">En revisión</button>';
        } else if (this.isBookingMode) {
            footerHtml = `<button class="btn-add" onclick="StoreApp.openProductModal(${productId})" style="background:var(--brand);color:#fff;width:100%;justify-content:center;padding:10px;"><i class="fas fa-calendar-check"></i><span>Reservar</span></button>`;
        } else {
            footerHtml = `<button type="button" class="btn-add" onclick="event.stopPropagation(); StoreApp.addToCartFromCard(${productId},this)" ${!available ? 'disabled' : ''}>
                            <i class="fas fa-plus"></i><span>Añadir</span>
                          </button>`;
        }

        return `
            <article class="producto-card" data-product-id="${productId}" data-final-price="${Number.isFinite(d) ? d : 0}" tabindex="0" aria-label="Ver detalles del producto" aria-haspopup="dialog" onclick="if (!event.target.closest('button, a, input, select, textarea')) StoreApp.openProductModal(${productId})" onkeydown="if ((event.key === 'Enter' || event.key === ' ') && event.target === this) { event.preventDefault(); StoreApp.openProductModal(${productId}); }">
                <div class="card-img-wrapper">
                    <span class="availability-badge ${available ? 'badge-available' : 'badge-soldout'}">${available ? '<i class="fas fa-check-circle"></i> Disponible' : '<i class="fas fa-circle-xmark"></i> Agotado'}</span>
                    <img src="${img}" alt="${safeName}" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='https://images.unsplash.com/photo-1560393464-5c69a73c5770?q=80&w=500&auto=format&fit=crop';this.alt='Imagen no disponible'">
                    <button class="card-wishlist ${favorites[productId] ? 'active' : ''}" aria-label="Guardar en favoritos" onclick="event.stopPropagation(); StoreUI.toggleWishlist(this, ${productId})"><i class="fas fa-heart"></i></button>
                </div>
                <div class="card-body">
                    <div class="card-title-row">
                        <h3 class="card-title">${safeName}</h3>
                        <div class="card-rating" aria-label="Valoración ${avg} de 5">
                            <span class="stars" aria-hidden="true">${'★'.repeat(Math.max(1, Math.min(5, Math.round(Number(avg)))))}${'☆'.repeat(5 - Math.max(1, Math.min(5, Math.round(Number(avg)))))}</span><span class="rating-value">${avg}</span>
                        </div>
                    </div>
                    <div class="price-box">
                        <span class="new-price">${this.formatPrice(d)}</span>
                        ${footerHtml}
                    </div>
                </div>
            </article>
        `;
    },

    toggleWishlist(btn, productId) {
        const likes = this.readLikes();
        const isLiked = likes[productId];
        
        if (isLiked) {
            delete likes[productId];
            btn.classList.remove('active');
            btn.style.background = '';
            btn.style.color = '';
            this.showToast('Quitado de favoritos');
        } else {
            likes[productId] = true;
            btn.classList.add('active');
            btn.style.background = 'var(--danger)';
            btn.style.color = '#fff';
            this.showToast('Añadido a favoritos ♥');

        }
        localStorage.setItem('tienda-fg_likes', JSON.stringify(likes));
        StoreApp.renderContent();
    },

    updateModalQty(delta) {
        const val = document.getElementById('modalQty');
        if (!val) return;
        let v = parseInt(val.innerText) + delta;
        if (v >= 1 && v <= 3) val.innerText = v;
    },

    updateCartUI() {
        const cont = document.getElementById('cartItemsContainer');
        const totalSpan = document.getElementById('cartTotal');
        const countSpan = document.getElementById('cartCount');
        const countDesktop = document.getElementById('cartCountDesktop');
        if (!cont || !totalSpan || !countSpan) return;

        const total = Cart.getTotal();
        const count = Cart.getCount();
        countSpan.innerText = count;
        if (countDesktop) countDesktop.innerText = count;

        if (Cart.items.length === 0) {
            cont.innerHTML = `<div class="cart-empty-state"><div class="empty-icon"><i class="fas fa-shopping-basket"></i></div><h4>Tu carrito está vacío</h4><p>Agrega productos para empezar tu compra.</p></div>`;
            totalSpan.innerText = this.formatPrice(0);
            return;
        }

        cont.innerHTML = Cart.items.map((i, idx) => {
            const image = StoreUtils.escapeHtml(StoreUtils.safeImageUrl(i.imagen));
            const name = StoreUtils.escapeHtml(i.nombre || 'Producto');
            const qty = Math.max(1, Math.min(3, Number.parseInt(i.qty, 10) || 1));
            return `
            <div class="cart-item" style="display:flex; gap:14px; margin-bottom:12px; align-items:center; background:#fff; padding:12px; border-radius:12px; border:1px solid var(--line-soft);">
                <img src="${image}" alt="${name}" style="width:64px; height:64px; border-radius:8px; object-fit:cover;">
                <div style="flex:1;">
                    <div style="font-family:var(--font-display); font-weight:700; font-size:0.9rem; margin-bottom:4px;">${name}</div>
                    <div style="color:var(--brand); font-weight:800; font-size:1rem;">${this.formatPrice(i.precio * qty)}</div>
                    <div style="display:flex; align-items:center; gap:8px; margin-top:6px;">
                        <button style="width:24px;height:24px;border-radius:50%;border:none;background:#EEF2F7;font-weight:800;cursor:pointer;" onclick="StoreApp.modifyCartQty(${idx},-1)">−</button>
                        <span style="font-weight:700;font-size:0.85rem;">${qty}</span>
                        <button style="width:24px;height:24px;border-radius:50%;border:none;background:#EEF2F7;font-weight:800;cursor:pointer;" onclick="StoreApp.modifyCartQty(${idx},1)">+</button>
                        <button style="margin-left:auto;background:none;border:none;color:var(--danger);cursor:pointer;" onclick="StoreApp.removeFromCart(${idx})"><i class="fas fa-trash-can"></i></button>
                    </div>
                </div>
            </div>
            `;
        }).join('');

        totalSpan.innerText = this.formatPrice(total);
    },

    toggleBankInfo() {}
};

// Capturar la invitación de instalación desde la carga inicial.
StoreUI.initBookingInstall();
