(() => {
    'use strict';

    const state = { storeId: '', products: [], category: 'all', search: '' };
    const byId = id => document.getElementById(id);

    function escapeHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, char => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        })[char]);
    }

    function safeImageUrl(value) {
        const candidates = Array.isArray(value) ? value : [value];
        for (const candidate of candidates) {
            if (typeof candidate !== 'string') continue;
            const raw = candidate.trim();
            if (!raw) continue;

            // El catálogo público puede conservar imágenes inline cuando no se
            // puede optimizar el archivo original. Solo se aceptan formatos raster conocidos.
            if (/^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/i.test(raw)) {
                return raw;
            }

            try {
                const url = new URL(raw, window.location.origin);
                if (url.protocol === 'https:' || url.origin === window.location.origin) {
                    return url.href;
                }
            } catch (_) {
                // Prueba con la siguiente imagen disponible.
            }
        }
        return '';
    }

    function money(value) {
        const amount = Number(value);
        return Number.isFinite(amount) ? `${amount.toFixed(2)}` : '—';
    }

    function setConnection(connected, message) {
        const indicator = byId('connectionIndicator');
        const label = byId('connectionLabel');
        const sync = byId('syncLabel');
        if (indicator) indicator.style.background = connected ? '#16bd83' : '#d88b18';
        if (label) label.textContent = connected ? 'Catálogo conectado' : 'Catálogo sin conexión';
        if (sync) sync.textContent = message;
    }

    function renderCategories() {
        const strip = byId('categoryStrip');
        if (!strip) return;
        const categories = [...new Set(state.products.map(p => p.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
        const items = [{ value: 'all', label: 'Todos' }, ...categories.map(value => ({ value, label: value }))];
        strip.innerHTML = items.map(item => {
            const active = state.category === item.value ? ' active' : '';
            return `<button class="category-chip${active}" type="button" data-category="${escapeHtml(item.value)}">${escapeHtml(item.label)}</button>`;
        }).join('');
    }

    function productMatches(product) {
        if (state.category !== 'all' && product.category !== state.category) return false;
        if (!state.search) return true;
        const terms = [product.name, product.description, product.category, ...(product.variants || []).flatMap(v => [v.sku, v.variant_name])];
        return terms.some(value => String(value || '').toLocaleLowerCase('es').includes(state.search));
    }

    function renderProducts() {
        const grid = byId('productGrid');
        if (!grid) return;
        const products = state.products.filter(productMatches);
        const count = byId('catalogCount');
        if (count) count.textContent = `${products.length} producto${products.length === 1 ? '' : 's'}`;
        if (!products.length) {
            grid.innerHTML = '<div class="catalog-state"><strong>No hay productos para mostrar</strong><small>Prueba otra búsqueda o categoría.</small></div>';
            return;
        }

        grid.innerHTML = products.map(product => {
            const imageUrl = safeImageUrl(product.image);
            const image = imageUrl
                ? `<img src="${escapeHtml(imageUrl)}" alt="${escapeHtml(product.name)}" loading="lazy" onerror="this.hidden=true">`
                : '<span class="product-placeholder"><i class="fa-solid fa-box-open"></i></span>';
            const variants = product.variants || [];
            const variantText = variants.length
                ? variants.map(v => [v.variant_name, v.sku ? `SKU ${v.sku}` : ''].filter(Boolean).join(' · ')).join(' / ')
                : (product.hasVariants ? 'Variantes pendientes de revisar' : 'Producto sin variantes');
            const price = money(product.price);
            const status = product.available
                ? 'Existencias físicas pendientes'
                : 'No disponible en tienda';
            return `<article class="product-card">
                <div class="product-image">${image}</div>
                <h3>${escapeHtml(product.name)}</h3>
                <div class="product-meta">${escapeHtml(product.category)} · ${escapeHtml(variantText)}</div>
                <div class="product-price">${price}</div>
                <div class="stock-label"><i class="fa-solid fa-circle-info"></i>${escapeHtml(status)}</div>
                <button class="add-product" type="button" disabled aria-disabled="true" title="Configura primero las existencias físicas">Venta bloqueada · configurar inventario</button>
            </article>`;
        }).join('');
    }

    async function loadCatalog(storeId) {
        state.storeId = storeId;
        const grid = byId('productGrid');
        if (grid) grid.innerHTML = '<div class="catalog-state"><span class="loader-ring"></span><strong>Cargando catálogo</strong><small>Consultando productos de esta tienda…</small></div>';
        try {
            const response = await fetch(`/api/pos/catalog?storeId=${encodeURIComponent(storeId)}`, {
                credentials: 'same-origin',
                cache: 'no-store',
                headers: { Accept: 'application/json' }
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok || result.success !== true) throw new Error(result.error || 'No se pudo cargar el catálogo.');
            state.products = Array.isArray(result.products) ? result.products : [];
            const metric = byId('metricProducts');
            if (metric) metric.textContent = String(state.products.length);
            const stockMetric = byId('metricStock');
            if (stockMetric) stockMetric.textContent = 'Pendiente';
            renderCategories();
            renderProducts();
            setConnection(true, 'Catálogo actualizado · inventario físico pendiente');
        } catch (error) {
            if (grid) grid.innerHTML = `<div class="catalog-state"><strong>No se pudo cargar el catálogo</strong><small>${escapeHtml(error.message)}</small></div>`;
            setConnection(false, 'No se pudo sincronizar el catálogo');
        }
    }

    document.addEventListener('click', event => {
        const chip = event.target.closest('[data-category]');
        if (!chip) return;
        state.category = chip.dataset.category || 'all';
        renderCategories();
        renderProducts();
    });

    byId('productSearch')?.addEventListener('input', event => {
        state.search = String(event.target.value || '').trim().toLocaleLowerCase('es');
        renderProducts();
    });

    window.POSApp = { loadCatalog };
})();
