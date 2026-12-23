window.AdminNotifications = {
    isSupported() {
        return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    },

    notify(message, type = 'info') {
        if (window.AdminUI && typeof window.AdminUI.showToast === 'function') {
            window.AdminUI.showToast(message, type);
            return;
        }
        if (typeof window.showToast === 'function') {
            window.showToast(message, type);
            return;
        }
        if (typeof window.showAdminToast === 'function') {
            window.showAdminToast(message, type);
            return;
        }
        console.info('[Notificaciones]', message);
    },

    async getAuthHeaders() {
        if (window.location.pathname.includes('admin-cliente')) {
            const client = window.supabaseClient;
            if (client?.auth?.getSession) {
                const { data: { session }, error } = await client.auth.getSession();
                if (!error && session?.access_token) {
                    return { Authorization: `Bearer ${session.access_token}` };
                }
            }
            const adminToken = localStorage.getItem('superadminToken');
            if (adminToken) return { Authorization: `Bearer ${adminToken}` };
            throw new Error('La sesión del panel ha caducado. Inicia sesión nuevamente.');
        }
        // Admin Central autentica mediante la cookie HttpOnly tienda_admin_session.
        // No existe superadminToken en localStorage y no debe exponerse la cookie al JS.
        return {};
    },

    getTiendaId() {
        if (!window.location.pathname.includes('admin-cliente')) return null;
        const params = new URLSearchParams(window.location.search);
        return params.get('tienda') || window.AdminApp?.tiendaActual || null;
    },

    getDisabledKey(tiendaId = this.getTiendaId()) {
        return `tienda-fg_push_disabled:${tiendaId || 'central'}`;
    },

    async getRegistration() {
        if (!this.isSupported()) return null;
        // El Admin Central tiene un SW más específico (/admin) para las
        // solicitudes privadas, pero ese worker no gestiona push. Sus avisos
        // deben usar explícitamente el SW raíz (/sw.js), que sí escucha push.
        // El panel del propietario conserva su worker dedicado (/admin-cliente).
        const scope = window.location.pathname.includes('admin-cliente')
            ? `${window.location.origin}/admin-cliente`
            : `${window.location.origin}/`;
        return await navigator.serviceWorker.getRegistration(scope);
    },

    async waitUntilActive(registration) {
        if (registration?.active) return registration;
        const worker = registration?.installing || registration?.waiting;
        if (!worker) throw new Error('El servicio de notificaciones no pudo iniciar. Recarga el panel e inténtalo de nuevo.');
        await new Promise((resolve, reject) => {
            const onStateChange = () => {
                if (worker.state === 'activated') {
                    worker.removeEventListener('statechange', onStateChange);
                    resolve();
                } else if (worker.state === 'redundant') {
                    worker.removeEventListener('statechange', onStateChange);
                    reject(new Error('El servicio de notificaciones no pudo activarse.'));
                }
            };
            worker.addEventListener('statechange', onStateChange);
            onStateChange();
        });
        return registration;
    },

    async getSubscriptionStatus(tiendaId) {
        try {
            const registration = await this.getRegistration();
            const subscription = await registration?.pushManager.getSubscription();
            if (!subscription?.endpoint) return { subscribed: false, known: false };
            const params = new URLSearchParams({ tienda: tiendaId || '', endpoint: subscription.endpoint });
            const headers = await this.getAuthHeaders();
            const response = await fetch(`/api/push/check?${params.toString()}`, {
                headers, credentials: 'same-origin', cache: 'no-store'
            });
            if (!response.ok) return { subscribed: false, known: false, checkFailed: true };
            return await response.json();
        } catch (error) {
            console.error('[PUSH] No se pudo consultar el estado:', error);
            return { subscribed: false, known: false, checkFailed: true };
        }
    },

    async registerAssociation(subscription, tiendaId) {
        const json = subscription.toJSON();
        if (!json?.keys?.p256dh || !json?.keys?.auth) {
            throw new Error('El navegador no generó las claves necesarias para las notificaciones.');
        }
        const headers = await this.getAuthHeaders();
        const response = await fetch('/api/push/subscribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...headers },
            credentials: 'same-origin',
            body: JSON.stringify({
                endpoint: subscription.endpoint,
                keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
                tienda_id: tiendaId || null
            })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success) {
            throw new Error(data.error || 'No se pudo asociar este dispositivo con la tienda.');
        }
        return data;
    },

    async sendTest(tiendaId) {
        const headers = await this.getAuthHeaders();
        const response = await fetch('/api/push/test', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...headers },
            credentials: 'same-origin',
            body: JSON.stringify({ tienda: tiendaId || null }),
            cache: 'no-store'
        });
        const data = await response.json().catch(() => ({}));
        if (data.delivery) return data;
        throw new Error(data.error || 'No se pudo verificar la entrega de la notificación.');
    },

    async subscribe() {
        try {
            if (!this.isSupported()) {
                this.notify('Este navegador no admite notificaciones push.', 'error');
                return;
            }
            if (Notification.permission === 'denied') {
                this.notify('Las notificaciones están bloqueadas en los permisos del navegador. Actívalas allí y vuelve a intentarlo.', 'error');
                return;
            }
            const permission = Notification.permission === 'granted'
                ? 'granted' : await Notification.requestPermission();
            if (permission !== 'granted') {
                this.notify('No se concedió permiso para mostrar notificaciones.', 'warning');
                return;
            }

            const isOwnerPanel = location.pathname === '/admin-cliente' || location.pathname.startsWith('/admin-cliente/');
            let registration = await navigator.serviceWorker.register(
                isOwnerPanel ? '/sw-admin.js' : '/sw.js',
                isOwnerPanel ? { scope: '/admin-cliente', updateViaCache: 'none' } : { updateViaCache: 'none' }
            );
            await registration.update();
            // No usar navigator.serviceWorker.ready aquí: en /admin devuelve
            // el worker de ámbito /admin, aunque acabemos de registrar /sw.js.
            registration = await this.waitUntilActive(registration);
            const tiendaId = this.getTiendaId();
            let subscription = await registration.pushManager.getSubscription();

            if (!subscription) {
                const keyResponse = await fetch('/api/push/public-key', { cache: 'no-store' });
                if (!keyResponse.ok) throw new Error('No se pudo consultar la clave pública de notificaciones.');
                const { publicKey } = await keyResponse.json();
                if (!publicKey) throw new Error('El servicio de notificaciones no está configurado (VAPID).');
                subscription = await registration.pushManager.subscribe({
                    userVisibleOnly: true,
                    applicationServerKey: this.urlBase64ToUint8Array(publicKey)
                });
            }

            await this.registerAssociation(subscription, tiendaId);
            localStorage.removeItem(this.getDisabledKey(tiendaId));
            this.updateButtonState(true);

            let test;
            try {
                test = await this.sendTest(tiendaId);
            } catch (testError) {
                this.notify('Dispositivo registrado, pero no se pudo comprobar la entrega: ' + testError.message, 'warning');
                return;
            }

            const delivery = test.delivery || {};
            if (delivery.status === 'sent') {
                this.notify('Notificaciones activadas y prueba entregada correctamente.', 'success');
            } else if (delivery.status === 'partial') {
                this.notify(`Notificaciones activadas: ${delivery.successCount || 0} de ${delivery.targetCount || 0} dispositivos recibieron la prueba.`, 'warning');
            } else if (delivery.status === 'skipped') {
                this.notify('El dispositivo quedó registrado, pero no hay suscripciones activas para recibir el aviso.', 'warning');
            } else {
                this.notify('El dispositivo quedó registrado, pero la prueba de entrega falló. Revisa la configuración del servicio.', 'error');
            }
        } catch (error) {
            console.error('[PUSH] Error al activar notificaciones:', error);
            this.updateButtonState(false);
            this.notify('No se pudieron activar las notificaciones: ' + (error.message || 'Error desconocido'), 'error');
        }
    },

    async syncSubscription(tiendaId) {
        try {
            const registration = await this.getRegistration();
            const subscription = await registration?.pushManager.getSubscription();
            if (!subscription) return false;
            await this.registerAssociation(subscription, tiendaId);
            return true;
        } catch (error) {
            console.error('[PUSH] Error al sincronizar suscripción:', error);
            return false;
        }
    },

    async test() {
        try {
            const tiendaId = this.getTiendaId();
            const result = await this.sendTest(tiendaId);
            const delivery = result.delivery || {};
            if (delivery.status === 'sent') {
                this.notify('Prueba correcta: el aviso fue entregado al dispositivo.', 'success');
            } else if (delivery.status === 'partial') {
                this.notify(`Entrega parcial: ${delivery.successCount || 0} de ${delivery.targetCount || 0} dispositivos recibieron el aviso.`, 'warning');
            } else if (delivery.status === 'skipped') {
                this.notify('No hay dispositivos registrados para este panel. Activa primero las notificaciones.', 'warning');
            } else {
                this.notify('La prueba no se pudo entregar. Revisa permisos y configuración.', 'error');
            }
        } catch (error) {
            this.notify(error.message || 'No se pudo probar la notificación.', 'error');
        }
    },

    async unsubscribe() {
        try {
            const registration = await this.getRegistration();
            const subscription = await registration?.pushManager.getSubscription();
            const tiendaId = this.getTiendaId();
            if (subscription?.endpoint) {
                const headers = await this.getAuthHeaders();
                const response = await fetch('/api/push/subscribe', {
                    method: 'DELETE',
                    headers: { 'Content-Type': 'application/json', ...headers },
                    credentials: 'same-origin',
                    body: JSON.stringify({ endpoint: subscription.endpoint, tienda_id: tiendaId || null })
                });
                const data = await response.json().catch(() => ({}));
                if (!response.ok || !data.success) throw new Error(data.error || 'No se pudo desactivar esta suscripción.');
            }
            // No eliminar la suscripción global del navegador: puede servir a
            // otras tiendas del mismo origen. Se desactiva solo para esta tienda.
            localStorage.setItem(this.getDisabledKey(tiendaId), '1');
            this.updateButtonState(false);
            this.notify('Notificaciones desactivadas para este panel.', 'warning');
        } catch (error) {
            this.notify(error.message || 'No se pudo desactivar la notificación.', 'error');
        }
    },

    async toggle() {
        if (!this.isSupported()) {
            this.notify('Este navegador no admite notificaciones push.', 'error');
            return;
        }
        const tiendaId = this.getTiendaId();
        if (localStorage.getItem(this.getDisabledKey(tiendaId)) === '1') {
            await this.subscribe();
            return;
        }
        const registration = await this.getRegistration();
        const localSubscription = await registration?.pushManager.getSubscription();
        if (Notification.permission === 'granted' && localSubscription?.endpoint) {
            await this.unsubscribe();
            return;
        }
        const status = await this.getSubscriptionStatus(tiendaId);
        if (status.checkFailed) {
            this.notify('No se pudo comprobar el registro de notificaciones. Inténtalo de nuevo.', 'error');
            return;
        }
        if (status.subscribed) await this.unsubscribe();
        else await this.subscribe();
    },

    updateButtonState(subscribed) {
        const button = document.getElementById('notifBtn');
        if (!button) return;
        if (subscribed) {
            button.innerHTML = '<span class="icon"><i class="fas fa-bell"></i></span> Notificaciones activas';
            button.style.color = '#10B981';
            button.style.fontWeight = '700';
            button.setAttribute('aria-pressed', 'true');
        } else {
            button.innerHTML = '<span class="icon"><i class="fas fa-bell-slash"></i></span> Activar notificaciones';
            button.style.color = '#F59E0B';
            button.style.fontWeight = '500';
            button.setAttribute('aria-pressed', 'false');
        }
    },

    async init() {
        if (!this.isSupported()) {
            this.updateButtonState(false);
            return;
        }

        const tiendaId = this.getTiendaId();
        const disabledKey = this.getDisabledKey(tiendaId);
        if (localStorage.getItem(disabledKey) === '1' || Notification.permission !== 'granted') {
            this.updateButtonState(false);
            return;
        }

        // El permiso y la suscripción local se conservan entre visitas.
        // La desactivación manual se guarda por tienda para no reactivar
        // silenciosamente una suscripción que el propietario apagó.
        try {
            const registration = await this.getRegistration();
            const subscription = await registration?.pushManager.getSubscription();
            if (Notification.permission === 'granted' && subscription?.endpoint) {
                this.updateButtonState(true);
                try {
                    await this.registerAssociation(subscription, tiendaId);
                } catch (error) {
                    console.warn('[PUSH] Suscripción local activa; se reintentará sincronizar:', error);
                }
                return;
            }
        } catch (error) {
            console.warn('[PUSH] No se pudo leer la suscripción local:', error);
        }

        const status = await this.getSubscriptionStatus(tiendaId);
        if (status.subscribed) {
            this.updateButtonState(true);
            return;
        }
        if (status.checkFailed) {
            // No solicitar una nueva activación por un fallo temporal de consulta.
            this.updateButtonState(Notification.permission === 'granted');
            return;
        }
        this.updateButtonState(false);
    },

    urlBase64ToUint8Array(base64String) {
        const padding = '='.repeat((4 - base64String.length % 4) % 4);
        const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
        const rawData = window.atob(base64);
        const output = new Uint8Array(rawData.length);
        for (let index = 0; index < rawData.length; index++) {
            output[index] = rawData.charCodeAt(index);
        }
        return output;
    }
};
