// ============================================================
// public/js/admin/api.js — Cliente API Autenticado
// ============================================================

window.AdminAPI = {
    token: null,
    expiry: null,
    onUnauthorized: null,

    init() {
        this.token = null;
        this.expiry = null;
        this.clearSession();
    },

    saveSession() {
        this.token = 'cookie';
        this.expiry = null;
        this.clearSessionStorageOnly();
    },

    clearSessionStorageOnly() {
        localStorage.removeItem('adminToken');
        localStorage.removeItem('adminExpiry');
    },

    clearSession() {
        this.token = null;
        this.expiry = null;
        this.clearSessionStorageOnly();
    },

    async login(password) {
        const res = await fetch('/api/admin/login', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
            body: JSON.stringify({ password })
        });
        const data = await res.json();
        if (res.ok && data.success) this.saveSession();
        return data;
    },

    async verifySession() {
        try {
            const res = await fetch('/api/admin/verify-session', { credentials: 'same-origin', cache: 'no-store' });
            if (!res.ok) { this.clearSession(); return false; }
            const data = await res.json();
            this.token = data.valid === true ? 'cookie' : null;
            return data.valid === true;
        } catch (e) {
            return false;
        }
    },

    async logout() {
        try {
            await fetch('/api/admin/logout', { method: 'POST', credentials: 'same-origin' });
        } finally {
            this.clearSession();
        }
    },

    // Helper principal para peticiones autenticadas
    async fetch(url, options = {}) {
        if (!this.token && !(await this.verifySession())) throw new Error('No autenticado');

        const isFormData = options.body instanceof FormData;
        const headers = { ...options.headers };
        if (!isFormData && !headers['Content-Type']) {
            headers['Content-Type'] = 'application/json';
        }

        const response = await fetch(url, { ...options, headers, credentials: 'same-origin' });

        if (response.status === 401) {
            this.clearSession();
            if (this.onUnauthorized) this.onUnauthorized();
            throw new Error('Sesión expirada');
        }

        return response;
    },

    // ---- TIENDAS ----
    async getTiendas() {
        const r = await this.fetch('/api/admin/tiendas');
        return await r.json();
    },
    async getTienda(id) {
        const r = await this.fetch(`/api/admin/tiendas/${id}`);
        return await r.json();
    },
    async crearTienda(data) {
        const r = await this.fetch('/api/admin/tiendas', { method: 'POST', body: JSON.stringify(data) });
        return { ok: r.ok, data: await r.json() };
    },
    async actualizarTienda(id, data) {
        const r = await this.fetch(`/api/admin/tiendas/${id}`, { method: 'PUT', body: JSON.stringify(data) });
        return { ok: r.ok, data: await r.json() };
    },
    async eliminarTienda(id) {
        const r = await this.fetch(`/api/admin/tiendas/${id}`, { method: 'DELETE' });
        return r.ok;
    },

    // ---- PLANES ----
    async getPlanes() {
        const r = await this.fetch('/api/superadmin/planes');
        return await r.json();
    },
    async guardarPlan(id, data) {
        const r = await this.fetch(`/api/superadmin/planes/${id}`, { method: 'PUT', body: JSON.stringify(data) });
        return { ok: r.ok, data: await r.json() };
    },

    // ---- PRIVACIDAD ----
    async getPrivacidad() {
        const r = await fetch('/api/privacidad');
        return await r.json();
    },
    async guardarPrivacidad(data) {
        const r = await this.fetch('/api/superadmin/privacidad', { method: 'PUT', body: JSON.stringify(data) });
        return { ok: r.ok, data: await r.json() };
    },

    // ---- CATEGORÍAS ----
    async getCategorias(tienda) {
        const r = await this.fetch(`/api/admin/categorias?tienda=${tienda}`);
        return await r.json();
    },
    async agregarCategoria(tienda, categoria) {
        const r = await this.fetch('/api/admin/categorias', { method: 'POST', body: JSON.stringify({ tienda, categoria }) });
        return r.ok;
    },

    // ---- PRODUCTOS ----
    async getProductos(tienda) {
        const r = await this.fetch(`/api/admin/productos?tienda=${tienda}`);
        return await r.json();
    },
    async crearProducto(formData) {
        const r = await this.fetch('/api/admin/productos', { method: 'POST', body: formData });
        return { ok: r.ok, data: await r.json() };
    },
    async actualizarProducto(id, formData) {
        const r = await this.fetch(`/api/admin/productos/${id}`, { method: 'PUT', body: formData });
        return { ok: r.ok, data: await r.json() };
    },
    async eliminarProducto(id, tienda) {
        const r = await this.fetch(`/api/admin/productos/${id}?tienda=${tienda}`, { method: 'DELETE' });
        return r.ok;
    },

    // ---- PEDIDOS ----
    async getPedidos(tienda) {
        const r = await this.fetch(`/api/admin/pedidos?tienda=${tienda}`);
        return await r.json();
    },
    async buscarPedido(codigo, tienda) {
        const r = await this.fetch(`/api/admin/pedidos/buscar?codigo=${encodeURIComponent(codigo)}&tienda=${tienda}`);
        return await r.json();
    },
    async actualizarEstadoPedido(id, tienda, estado) {
        const r = await this.fetch(`/api/admin/pedidos/${id}`, { method: 'PUT', body: JSON.stringify({ tienda, estado }) });
        return r.ok;
    },
    async eliminarPedido(id, tienda) {
        const r = await this.fetch(`/api/admin/pedidos/${id}?tienda=${tienda}`, { method: 'DELETE' });
        return r.ok;
    },
    async eliminarTodosPedidos(tienda) {
        const r = await this.fetch(`/api/admin/pedidos?tienda=${tienda}`, { method: 'DELETE' });
        return r.ok;
    },

    // ---- CONFIG ----
    async getConfig() {
        const r = await this.fetch('/api/admin/config');
        return await r.json();
    },
    async saveConfig(monedaBase, tasas) {
        const r = await this.fetch('/api/admin/config', { method: 'PUT', body: JSON.stringify({ monedaBase, tasas }) });
        return { ok: r.ok, data: await r.json() };
    }
};