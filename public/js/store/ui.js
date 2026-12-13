window.StoreUI = {
    exchangeRates: { CUP: 1, USD: 25, EUR: 27 },
    currentCurrency: 'CUP',
    storeConfig: null,
    carouselIntervals: {},
    carouselStates: {},
    carouselVisibilityObserver: null,
    isBookingMode: false,
    storeReadOnly: false,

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

    formatPrice(priceCUP) {
        if (this.currentCurrency === 'CUP') return `$${Number(priceCUP).toFixed(0)}`;
        const v = priceCUP / this.exchangeRates[this.currentCurrency];
        return `${this.currentCurrency} ${v.toFixed(2)}`;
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

    renderBookingStorefront(products, categorias, currentCategory = 'todos') {
        const old = document.getElementById('bookingStorefront');
        if (old) old.remove();
        const allProducts = Array.isArray(products)
            ? products.filter(product => product.disponible === true || product.disponible === 'true')
            : [];
        const list = currentCategory === 'todos' ? allProducts : allProducts.filter(p => (p.categoria || 'otros') === currentCategory);
        const escape = value => StoreUtils.escapeHtml(String(value ?? ''));
        const imageOf = p => StoreUtils.escapeHtml(StoreUtils.safeImageUrl(Array.isArray(p.imagen) ? p.imagen[0] : p.imagen, ''));
        const priceOf = p => this.formatPrice(Number(p.precio || 0));
        const heroProduct = list[0];
        const configuredHero = StoreApp.storeConfig?.branding?.booking_hero_image;
        const ownerImageRaw = StoreApp.storeConfig?.branding?.owner_image_url;
        const heroImage = ownerImageRaw
            ? escape(StoreUtils.safeImageUrl(ownerImageRaw, ''))
            : (configuredHero ? escape(StoreUtils.safeImageUrl(configuredHero, '')) : (heroProduct ? imageOf(heroProduct) : ''));
        const ownerImagePositionX = Math.min(140, Math.max(100, Number(StoreApp.storeConfig?.branding?.owner_image_position_x ?? 100) || 100));
        const trends = list.filter(p => imageOf(p)).slice(0, 6);
        const featured = list;
        const storeName = escape(StoreApp.storeInfo?.nombre || 'Mi negocio');
        const storeMark = escape((StoreApp.storeInfo?.nombre || 'Mi negocio').trim().charAt(0).toUpperCase() || 'M');
        const logoUrl = StoreApp.storeConfig?.branding?.logo_url
            ? escape(StoreUtils.safeImageUrl(StoreApp.storeConfig.branding.logo_url, ''))
            : '';
        const brandMarkHtml = logoUrl
            ? '<img class="booking-brand-logo" src="' + logoUrl + '" alt="' + storeName + '" loading="eager">'
            : '<span class="booking-brand-mark">' + storeMark + '</span>';
        const tagline = escape(StoreApp.storeConfig?.branding?.tagline || 'Servicios y Reservas');
        const heroTitle = escape(StoreApp.storeConfig?.branding?.booking_title || 'Reserva el servicio que necesitas');
        const description = escape(StoreApp.storeConfig?.branding?.booking_description || StoreApp.storeInfo?.descripcion || 'Consulta los servicios disponibles y agenda tu próxima cita.');
        const categoryIcons = ['fa-star','fa-circle-check','fa-calendar-check','fa-handshake','fa-sparkles','fa-heart'];
        const categories = (categorias || []).slice(0, 8);
        const categoryHTML = '<button class="booking-chip '+(currentCategory === 'todos' ? 'active' : '')+'" type="button" data-category="todos" onclick="StoreApp.filterByCategory(\'todos\',this)">Ver todo</button>' +
            categories.map((cat,i)=>'<button class="booking-chip '+(currentCategory === cat ? 'active' : '')+'" type="button" data-category="'+escape(cat)+'" onclick="StoreApp.filterByCategory(this.dataset.category)"><i class="fas '+categoryIcons[i%categoryIcons.length]+'"></i>'+escape(cat.charAt(0).toUpperCase()+cat.slice(1))+'</button>').join('');
        const trendHTML = trends.map((p,i)=>'<button class="booking-trend-card" type="button" onclick="StoreApp.openProductModal('+Number(p.id)+')"><img src="'+imageOf(p)+'" alt="'+escape(p.nombre)+'" loading="'+(i<2?'eager':'lazy')+'" decoding="async"><span class="booking-trend-copy"><strong>'+escape(p.nombre)+'</strong><small>'+(i===2?'Explorar':'Ver más')+'</small></span></button>').join('');
        const serviceHTML = featured.map((p,i)=>'<article class="booking-service-card"><img src="'+imageOf(p)+'" alt="'+escape(p.nombre)+'" loading="'+(i<2?'eager':'lazy')+'" decoding="async"><div class="booking-service-info"><span class="booking-service-tag">'+(i===0?'RECOMENDADO':'TENDENCIA')+'</span><h3>'+escape(p.nombre)+'</h3><div class="booking-service-bottom"><strong>'+priceOf(p)+'</strong><button type="button" onclick="StoreApp.openProductModal('+Number(p.id)+')"><i class="fas fa-calendar-check"></i> Reservar cita</button></div></div></article>').join('');
        const configuredBanner = StoreApp.storeConfig?.branding?.booking_banner_image;
        const bannerImage = configuredBanner
            ? escape(StoreUtils.safeImageUrl(configuredBanner, ''))
            : (list[1] ? imageOf(list[1]) : heroImage);
        const shell = document.createElement('div');
        shell.id = 'bookingStorefront';
        shell.innerHTML = `
          <header class="booking-header">
            <a class="booking-brand" href="#bookingHome">${brandMarkHtml}<span><strong>${storeName}</strong><small>${tagline}</small></span></a>
            <div class="booking-header-actions"><button type="button" aria-label="Buscar" onclick="document.getElementById('bookingServices').scrollIntoView({behavior:'smooth'})"><i class="fas fa-search"></i></button><button type="button" aria-label="Notificaciones" onclick="StoreApp.updateNotificationBadge()"><i class="far fa-bell"></i><b></b></button><button type="button" aria-label="Abrir menú" aria-controls="sideMenu" onclick="StoreApp.toggleMenu(true)"><i class="fas fa-bars"></i></button></div>
          </header>
          <nav class="booking-categories" aria-label="Especialidades">${categoryHTML}</nav>
          <main id="bookingHome" class="booking-main">
            <section class="booking-hero" style="${heroImage?'--booking-hero-image:url(\''+heroImage+'\');':''}--booking-owner-image-position:${ownerImagePositionX}%">
              <div class="booking-hero-copy"><h1>${heroTitle}</h1><p>${description}</p><button type="button" onclick="document.getElementById('bookingServices').scrollIntoView({behavior:'smooth'})">Explorar Especialidades <i class="fas fa-arrow-right"></i></button></div>
            </section>
            <div class="booking-trust"><span><i class="far fa-calendar-check"></i> Agenda organizada</span><span><i class="fas fa-shield-alt"></i> Atención personalizada</span><span><i class="far fa-clock"></i> Horarios disponibles</span></div>
            <section class="booking-section booking-trends"><h2>Inspiración & Tendencias</h2><div class="booking-trend-track">${trendHTML}</div></section>
            <section id="bookingServices" class="booking-section booking-services"><h2><i class="far fa-calendar-check"></i> Servicios disponibles</h2><h3>Especialidades Destacadas</h3><div class="booking-service-grid">${serviceHTML || '<p class="booking-empty">No hay servicios disponibles en este momento.</p>'}</div></section>
            <section class="booking-cta" style="${bannerImage?'--booking-cta-image:url(\''+bannerImage+'\')':''}"><div><small>${tagline}</small><h2>Reserva tu cita</h2><p>Selecciona el servicio y el horario que mejor se adapte a ti.</p><button type="button" onclick="document.getElementById('bookingServices').scrollIntoView({behavior:'smooth'})">Reservar Consulta o Servicio</button></div></section>
          </main>
          <nav class="booking-bottom-nav" aria-label="Navegación principal"><button class="active" type="button" onclick="window.scrollTo({top:0,behavior:'smooth'})"><i class="fas fa-house"></i><span>Inicio</span></button><button type="button" onclick="document.querySelector('.booking-trends')?.scrollIntoView({behavior:'smooth'})"><i class="fas fa-heart"></i><span>Servicios</span></button><button type="button" onclick="document.getElementById('bookingServices')?.scrollIntoView({behavior:'smooth'})"><i class="fas fa-calendar-days"></i><span>Reservas</span></button><button type="button" onclick="StoreApp.abrirMiPerfil()"><i class="fas fa-user-circle"></i><span>Perfil</span></button><button type="button" onclick="openOverlay('plans')"><i class="fas fa-crown"></i><span>Precios</span></button><button type="button" onclick="openOverlay('platform')"><i class="fas fa-circle-info"></i><span>Tienda-fg</span></button></nav>`;
        document.body.appendChild(shell);
        shell.querySelectorAll('.booking-chip[data-category]').forEach(chip=>{ if(chip.dataset.category==='todos') return; });
        if (!list.length) shell.querySelector('.booking-trends')?.setAttribute('hidden','');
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

        this.carouselStates[carouselId] = { index: 0, total, paused: false, visible: false, startX: 0, pointerDown: false, suppressClick: false };
        const state = this.carouselStates[carouselId];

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
        if (!state || state.paused || !state.visible || state.total <= 1) return;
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
