// ============================================================
// public/js/store/cart.js
// ============================================================

window.Cart = {
    items: [],
    storeId: '',
    MAX_POR_PRODUCTO: 3,

    init(storeId) {
        this.storeId = storeId || '';
        try {
            const saved = localStorage.getItem(`tienda-fg_cart_${this.storeId}`);
            const parsed = saved ? JSON.parse(saved) : [];
            this.items = Array.isArray(parsed)
                ? parsed.filter(item =>
                    item &&
                    Number.isSafeInteger(Number(item.id)) &&
                    Number(item.id) > 0 &&
                    Number.isInteger(item.qty) &&
                    item.qty >= 1 &&
                    item.qty <= this.MAX_POR_PRODUCTO &&
                    Number.isFinite(Number(item.precio)) &&
                    Number(item.precio) >= 0
                ).map(item => ({
                    ...item,
                    id: Number(item.id),
                    qty: Number(item.qty),
                    precio: Number(item.precio),
                    nombre: String(item.nombre || ''),
                    imagen: typeof item.imagen === 'string' ? item.imagen : ''
                }))
                : [];
            if (this.items.length !== (Array.isArray(parsed) ? parsed.length : 0)) this.save();
        } catch (error) {
            this.items = [];
            console.warn('[Cart] No se pudo recuperar el carrito local; se inicia vacío.', error);
        }
    },

    save() {
        try { localStorage.setItem(`tienda-fg_cart_${this.storeId}`, JSON.stringify(this.items)); } catch (e) {}
    },

    add(product, qty = 1) {
        if (!product) return { success: false, message: 'Producto inválido' };
        const productId = Number(product.id);
        if (!Number.isSafeInteger(productId) || productId < 1) {
            return { success: false, message: 'Identificador de producto inválido' };
        }
        if (!Number.isInteger(qty) || qty < 1 || qty > this.MAX_POR_PRODUCTO) {
            return { success: false, message: 'La cantidad debe ser un número entero válido.' };
        }
        if (!(product.disponible === true || product.disponible === 'true')) {
            return { success: false, message: 'Producto no disponible' };
        }

        const exist = this.items.find(i => Number(i.id) === productId);
        const currentQty = exist ? Number(exist.qty) : 0;
        if (!Number.isInteger(currentQty) || currentQty < 0 || currentQty + qty > this.MAX_POR_PRODUCTO) {
            return { success: false, message: `Solo puedes comprar un máximo de ${this.MAX_POR_PRODUCTO} unidades.` };
        }

        const precioBase = Number(product.precio);
        const descuento = Number(product.descuento || 0);
        if (!Number.isFinite(precioBase) || precioBase < 0 ||
            !Number.isFinite(descuento) || descuento < 0 || descuento > 100) {
            return { success: false, message: 'El precio del producto no es válido.' };
        }
        const precioFinal = Math.round(precioBase * (1 - descuento / 100) * 100) / 100;

        if (exist) {
            exist.qty = currentQty + qty;
        } else {
            this.items.push({
                id: productId,
                nombre: String(product.nombre || ''),
                precio: precioFinal,
                imagen: Array.isArray(product.imagen) ? (product.imagen[0] || '') : (product.imagen || ''),
                qty
            });
        }

        this.save();
        return { success: true };
    },

    modifyQty(idx, delta) {
        if (!Number.isInteger(idx) || !this.items[idx]) {
            return { success: false, message: 'Producto no encontrado' };
        }
        if (!Number.isInteger(delta) || delta === 0) {
            return { success: false, message: 'Cambio de cantidad inválido' };
        }

        const currentQty = Number(this.items[idx].qty);
        if (!Number.isInteger(currentQty) || currentQty < 1) {
            return { success: false, message: 'La cantidad actual del producto no es válida' };
        }
        const newQty = currentQty + delta;
        if (newQty > this.MAX_POR_PRODUCTO) {
            return { success: false, message: `El límite es de ${this.MAX_POR_PRODUCTO} unidades.` };
        }
        if (newQty <= 0) {
            this.items.splice(idx, 1);
        } else {
            this.items[idx].qty = newQty;
        }

        this.save();
        return { success: true };
    },

    remove(idx) {
        if (Number.isInteger(idx) && this.items[idx]) {
            this.items.splice(idx, 1);
            this.save();
        }
    },

    clear() {
        this.items = [];
        this.save();
    },

    getTotal() {
        return this.items.reduce((sum, item) => {
            const price = Number(item.precio);
            const qty = Number(item.qty);
            return sum + (Number.isFinite(price) && price >= 0 && Number.isInteger(qty) && qty > 0 ? price * qty : 0);
        }, 0);
    },

    getCount() {
        return this.items.reduce((sum, item) => {
            const qty = Number(item.qty);
            return sum + (Number.isInteger(qty) && qty > 0 ? qty : 0);
        }, 0);
    }
};
