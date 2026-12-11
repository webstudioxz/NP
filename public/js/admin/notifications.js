window.AdminNotifications = {
    isSupported() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; },

    async getAuthHeaders() {
        if (window.location.pathname.includes('admin-cliente')) {
            const client = window.supabaseClient;
            if (!client) throw new Error('Sesión de propietario no inicializada');
            const { data: { session }, error } = await client.auth.getSession();
            if (error || !session?.access_token) throw new Error('Inicia sesión nuevamente');
            return { Authorization: `Bearer ${session.access_token}` };
        }
        const token = localStorage.getItem('superadminToken');
        if (!token) throw new Error('Sesión de administrador no válida');
        return { Authorization: `Bearer ${token}` };
    },

    // 🚨 Detecta la tienda actual desde la URL o desde AdminApp
    getTiendaId() {
        const isTienda = window.location.pathname.includes('admin-cliente');
        if (!isTienda) return null;
        const urlParams = new URLSearchParams(window.location.search);
        return urlParams.get('tienda') || window.AdminApp?.tiendaActual || null;
    },

    // 🚨 Usa getRegistration() en vez de ready para no colgarse si no hay SW
    async isSubscribed() {
        try {
            if (!this.isSupported()) return false;
            const reg = await navigator.serviceWorker.getRegistration();
            if (!reg) return false;
            const subscription = await reg.pushManager.getSubscription();
            return !!subscription;
        } catch (e) { return false; }
    },

    // Comprueba si el endpoint sigue registrado en alguna tienda del navegador.
    async getSubscriptionStatus(tiendaId) {
        try {
            const reg = await navigator.serviceWorker.getRegistration();
            const subscription = await reg?.pushManager.getSubscription();
            if (!subscription?.endpoint) return { subscribed: false, known: false };
            const params = new URLSearchParams({ tienda: tiendaId || '', endpoint: subscription.endpoint });
            const authHeaders = await this.getAuthHeaders();
            const res = await fetch(`/api/push/check?${params.toString()}`, { headers: authHeaders, cache: 'no-store' });
            if (!res.ok) return { subscribed: false, known: false, checkFailed: true };
            return await res.json();
        } catch (e) {
            return { subscribed: false, known: false, checkFailed: true };
        }
    },

    async isRegisteredForTienda(tiendaId) {
        const status = await this.getSubscriptionStatus(tiendaId);
        return status.subscribed === true;
    },

    // 🚨 Re-sincroniza la suscripción del navegador con el servidor
    // para la tienda actual sin volver a pedir permiso
    async syncSubscription(tiendaId) {
        try {
            const reg = await navigator.serviceWorker.getRegistration();
            if (!reg) return false;
            const subscription = await reg.pushManager.getSubscription();
            if (!subscription) return false;
            const subJSON = subscription.toJSON();
            if (!subJSON.keys || !subJSON.keys.p256dh) return false;
            
            const authHeaders = await this.getAuthHeaders();
            const subRes = await fetch('/api/push/subscribe', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...authHeaders },
                body: JSON.stringify({
                    endpoint: subscription.endpoint,
                    keys: { p256dh: subJSON.keys.p256dh, auth: subJSON.keys.auth },
                    tienda_id: tiendaId || null
                })
            });
            return subRes.ok;
        } catch (e) { 
            console.error('Error sync:', e);
            return false; 
        }
    },

    async subscribe() {
        try {
            if (!this.isSupported()) return AdminUI.showToast('❌ Navegador no soporta notificaciones', 'error');

            const permission = await Notification.requestPermission();
            if (permission !== 'granted') return AdminUI.showToast('❌ Permiso denegado', 'error');

            // 1. Registrar SW (forzando actualización)
            const reg = await navigator.serviceWorker.register('/sw.js');
            await reg.update();
            await navigator.serviceWorker.ready;

            // Una suscripción del navegador puede servir a varias tiendas de la misma cuenta.
            // Nunca se elimina para registrar otra tienda: cada asociación se guarda en el servidor.
            const tiendaId = this.getTiendaId();
            let subscription = await reg.pushManager.getSubscription();
            if (subscription) {
                const status = await this.getSubscriptionStatus(tiendaId);
                if (status.checkFailed) throw new Error('No se pudo comprobar la suscripción. Inténtalo nuevamente.');
                // Si el servidor ya no conoce este endpoint, pudo haber vencido (410).
                // Solo entonces se reemplaza localmente; endpoints asociados a otras tiendas se conservan.
                if (!status.known) {
                    await subscription.unsubscribe();
                    subscription = null;
                }
            }
            if (!subscription) {
                const res = await fetch('/api/push/public-key', { cache: 'no-store' });
                const { publicKey } = await res.json();
                if (!publicKey) throw new Error('El servicio de notificaciones no está configurado (VAPID).');
                const convertedKey = this.urlBase64ToUint8Array(publicKey);
                subscription = await reg.pushManager.subscribe({
                    userVisibleOnly: true,
                    applicationServerKey: convertedKey
                });
            }

            const subJSON = subscription.toJSON();
            console.log('📦 Datos:', subJSON);

            if (!subJSON.keys || !subJSON.keys.p256dh) {
                throw new Error('El navegador no generó las llaves (p256dh)');
            }

            // Registrar la asociación de este endpoint con la tienda actual.
            console.log(`🎯 [PUSH] Registrando para: ${tiendaId || 'ADMIN CENTRAL'}`);

            // 6. Enviar al servidor
            const authHeaders = await this.getAuthHeaders();
            const subRes = await fetch('/api/push/subscribe', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...authHeaders },
                body: JSON.stringify({ 
                    endpoint: subscription.endpoint,
                    keys: {
                        p256dh: subJSON.keys.p256dh,
                        auth: subJSON.keys.auth
                    },
                    tienda_id: tiendaId || null 
                })
            });

            if (subRes.ok) {
                this.updateButtonState(true);
                AdminUI.showToast(tiendaId ? `🔔 Notificaciones activadas para ${tiendaId}` : `🔔 Notificaciones activadas para Admin Central`, 'success');
            } else {
                const errorData = await subRes.json();
                throw new Error(errorData.error || 'Error del servidor');
            }
        } catch (e) { 
            console.error('❌ Error:', e);
            AdminUI.showToast('Error: ' + e.message, 'error'); 
        }
    },

    async unsubscribe() {
        try {
            const reg = await navigator.serviceWorker.getRegistration();
            if (!reg) {
                this.updateButtonState(false);
                AdminUI.showToast('🔕 Desactivadas', 'warning');
                return;
            }
            const subscription = await reg.pushManager.getSubscription();
            const tiendaId = this.getTiendaId();
            if (subscription?.endpoint) {
                const authHeaders = await this.getAuthHeaders();
                const response = await fetch('/api/push/subscribe', {
                    method: 'DELETE',
                    headers: { 'Content-Type': 'application/json', ...authHeaders },
                    body: JSON.stringify({ endpoint: subscription.endpoint, tienda_id: tiendaId || null })
                });
                if (!response.ok) throw new Error('No se pudo desactivar la notificación de esta tienda.');
            }
            // La suscripción local se conserva para no desconectar otras tiendas del mismo navegador.
            this.updateButtonState(false);
            AdminUI.showToast('🔕 Notificaciones desactivadas para esta tienda', 'warning');
        } catch (e) {
            AdminUI.showToast(e.message || 'No se pudo desactivar la notificación.', 'error');
        }
    },

    async toggle() {
        if (!this.isSupported()) return;
        const tiendaId = this.getTiendaId();
        if (await this.isRegisteredForTienda(tiendaId)) await this.unsubscribe();
        else await this.subscribe();
    },

    updateButtonState(subscribed) {
        const btn = document.getElementById('notifBtn');
        if (!btn) return;
        if (subscribed) {
            btn.innerHTML = '<span class="icon"><i class="fas fa-bell"></i></span> Notificaciones ON';
            btn.style.color = '#10B981';
            btn.style.fontWeight = '700';
        } else {
            btn.innerHTML = '<span class="icon"><i class="fas fa-bell-slash"></i></span> Activar Notificaciones';
            btn.style.color = '#F59E0B';
            btn.style.fontWeight = '500';
        }
    },

    // 🚨 Verifica navegador Y servidor, y auto-sincroniza si falta
    async init() {
        if (!this.isSupported()) return;
        try {
            const browserSubscribed = await this.isSubscribed();
            if (!browserSubscribed) {
                this.updateButtonState(false);
                return;
            }
            const tiendaId = this.getTiendaId();
            const status = await this.getSubscriptionStatus(tiendaId);
            if (status.subscribed) {
                this.updateButtonState(true);
            } else if (status.checkFailed) {
                this.updateButtonState(false);
            } else if (status.known) {
                // El endpoint sigue vigente en otra tienda: asociarlo a esta tienda no desconecta las demás.
                console.log(`🔄 Re-sincronizando suscripción para: ${tiendaId || 'ADMIN CENTRAL'}`);
                const ok = await this.syncSubscription(tiendaId);
                this.updateButtonState(ok);
            } else {
                // El servidor ya no reconoce el endpoint: no volver a registrar uno posiblemente vencido.
                this.updateButtonState(false);
            }
        } catch (e) {
            this.updateButtonState(false);
        }
    },

    urlBase64ToUint8Array(base64String) {
        const padding = '='.repeat((4 - base64String.length % 4) % 4);
        const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
        const rawData = window.atob(base64);
        const outputArray = new Uint8Array(rawData.length);
        for (let i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i);
        return outputArray;
    }
};