// Estado de conectividad de la tienda pública.
// El modo sin conexión es exclusivamente de lectura: nunca encola pedidos ni reservas.
(() => {
    let networkUnavailable = false;
    let banner = null;
    const isOffline = () => navigator.onLine === false || networkUnavailable;

    function renderStatus() {
        if (!isOffline()) {
            banner?.remove();
            banner = null;
            return;
        }
        if (!banner) {
            banner = document.createElement('div');
            banner.id = 'storeOfflineBanner';
            banner.setAttribute('role', 'status');
            banner.setAttribute('aria-live', 'polite');
            banner.style.cssText = [
                'position:sticky','top:0','z-index:10050','width:100%','padding:10px 14px',
                'text-align:center','font:600 13px/1.4 system-ui,sans-serif','color:#7C2D12',
                'background:#FFEDD5','border-bottom:1px solid #FDBA74',
                'box-shadow:0 2px 8px rgba(15,23,42,.08)'
            ].join(';');
            document.body.prepend(banner);
        }
        banner.textContent = 'Estás sin conexión. Puedes navegar por el contenido guardado; las compras y reservas están desactivadas hasta recuperar Internet.';
    }

    window.StoreOffline = {
        isOffline,
        requireConnection(operation) {
            if (!isOffline()) return true;
            const action = operation || 'realizar esta operación';
            if (window.StoreUI?.showToast) window.StoreUI.showToast('Sin conexión: no puedes ' + action + ' hasta recuperar Internet.', 'warning');
            else window.alert('Sin conexión. Esta operación estará disponible cuando recuperes Internet.');
            renderStatus();
            return false;
        },
        notifyNetworkFailure() {
            networkUnavailable = true;
            renderStatus();
        }
    };

    window.addEventListener('offline', () => { networkUnavailable = true; renderStatus(); });
    window.addEventListener('online', () => { networkUnavailable = false; renderStatus(); });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', renderStatus, { once: true });
    else renderStatus();
})();
