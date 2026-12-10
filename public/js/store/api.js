// ============================================================
// public/js/store/api.js — COMPLETO v3
// Cliente API para la tienda pública
// ============================================================

window.StoreAPI = {
    storeId: '',
    baseUrl: '',

    init(storeId) { this.storeId = storeId || ''; },

    async request(url, options = {}) {
        try {
            const res = await fetch(url, {
                ...options,
                headers: { 'Accept': 'application/json', ...(options.headers || {}) }
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                throw new Error(err.error || err.message || `HTTP ${res.status}`);
            }
            return await res.json();
        } catch (e) {
            console.error(`❌ API Error [${url}]:`, e.message);
            throw e;
        }
    },

    async getStatus() { try { return await this.request('/api/status?_=' + Date.now()); } catch (e) { return { online: false }; } },
    async getConfig() { try { return await this.request('/api/config?_=' + Date.now()); } catch (e) { return { moneda_base: 'CUP', tasas: { CUP: 1, USD: 0.04, EUR: 0.037 } }; } },
    async getTiendasInfo() {
        const data = await this.request('/api/tiendas/info?_=' + Date.now(), { cache: 'no-store' });
        if (!Array.isArray(data)) throw new Error('La respuesta de tiendas no tiene un formato válido');
        return data;
    },
    async getTienda(id) { if (!id) throw new Error('ID de tienda requerido'); return await this.request(`/api/tiendas/${encodeURIComponent(id)}`); },
    async getStoreConfig(id) { if (!id) throw new Error('ID de tienda requerido'); try { return await this.request(`/api/tiendas/${encodeURIComponent(id)}/config`); } catch (e) { return {}; } },
    async getProductos(tienda) {
        const t = tienda || this.storeId;
        if (!t) return [];
        const data = await this.request(`/api/productos?tienda=${encodeURIComponent(t)}&_catalog=${Date.now()}`, {
            cache: 'no-store',
            headers: { 'Cache-Control': 'no-cache, no-store, must-revalidate', 'Pragma': 'no-cache' }
        });
        if (!Array.isArray(data)) throw new Error('La respuesta de productos no tiene un formato válido');
        return data;
    },

    async getProductRatings(tienda) {
        const id = tienda || this.storeId;
        if (!id) return {};
        const data = await this.request(`/api/product-ratings?tienda=${encodeURIComponent(id)}`, { cache: 'no-store' });
        return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    },

    async rateProduct(payload) {
        const authHeaders = await this.getCustomerAuthHeaders();
        return await this.request('/api/product-ratings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders },
            body: JSON.stringify(payload)
        });
    },

    // 🚨 NUEVAS FUNCIONES PARA EL INDEX PÚBLICO
    async getPlanes() {
        try {
            return await this.request('/api/planes?_=' + Date.now());
        } catch (e) {
            console.error('Error cargando planes:', e);
            return [];
        }
    },

    async getPrivacidad() {
        try {
            return await this.request('/api/privacidad?_=' + Date.now());
        } catch (e) {
            console.error('Error cargando privacidad:', e);
            return { titulo: 'Privacidad', contenido: 'No disponible.' };
        }
    },

    async getCustomerAuthHeaders() {
        const client = window.supabaseClient;
        if (!client?.auth) throw new Error('Inicia sesión con Google para continuar.');
        const { data, error } = await client.auth.getSession();
        const token = data?.session?.access_token;
        if (error || !token) throw new Error('Necesitas una cuenta e iniciar sesión antes de realizar un pedido.');
        return { Authorization: `Bearer ${token}` };
    },

    async subirReceta(tienda, file) {
        const authHeaders = await this.getCustomerAuthHeaders();
        const form = new FormData();
        form.append('tienda', tienda || this.storeId);
        form.append('receta', file, file.name || 'receta');
        const res = await fetch('/api/recetas/subir', { method: 'POST', body: form, headers: { 'Accept': 'application/json', ...authHeaders } });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success || !data.receta_url) throw new Error(data.error || 'No se pudo subir la receta');
        return data;
    },

    async crearPedido(payload) {
        const authHeaders = await this.getCustomerAuthHeaders();
        let sentinelaSessionId = null;
        try {
            sentinelaSessionId = sessionStorage.getItem('sentinela_session_v1');
            if (!/^[0-9a-f-]{36}$/i.test(sentinelaSessionId || '')) sentinelaSessionId = null;
        } catch {}
        // El servidor recupera nombre, precio e imagen desde Supabase.
        // No enviar la imagen guardada en el carrito: puede ser un data URI
        // grande y no forma parte de los datos necesarios para crear el pedido.
        const orderItems = Array.isArray(payload?.items)
            ? payload.items.map(item => ({ id: item?.id, qty: item?.qty }))
            : payload?.items;
        const requestPayload = payload && typeof payload === 'object' && !Array.isArray(payload)
            ? { ...payload, items: orderItems, _sentinelaSessionId: sentinelaSessionId }
            : payload;
        const res = await fetch('/api/pedidos', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders },
            body: JSON.stringify(requestPayload)
        });

        let data;
        try { data = await res.json(); } catch (e) { throw new Error('Error de comunicación con el servidor'); }

        if (!res.ok || data.success === false) {
            const errorCode = typeof data.code === 'string' ? data.code : 'ORDER_REQUEST_FAILED';
            // El 413 por límite de entrada ya queda diagnosticado por el servidor.
            // Los demás fallos se envían a Sentinela sin datos personales ni contenido del formulario.
            if (errorCode !== 'SENTINELA_INPUT_LIMIT') {
                window.SentinelaClient?.track?.('checkout_error', {
                    errorCode,
                    httpStatus: res.status
                });
            }
            const error = new Error(data.error || data.message || 'Error al procesar el pedido');
            error.code = errorCode;
            error.status = res.status;
            throw error;
        }
        return data;
    }
};