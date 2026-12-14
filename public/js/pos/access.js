(() => {
    'use strict';

    const params = new URLSearchParams(window.location.search);
    const storeId = params.get('tienda') || '';
    const gate = document.getElementById('posAuthGate');
    const status = document.getElementById('posAuthStatus');
    const activationForm = document.getElementById('posActivationForm');
    const loginForm = document.getElementById('posWorkerLoginForm');
    const registerForm = document.getElementById('posWorkerRegisterForm');
    const showRegisterButton = document.getElementById('posShowRegisterButton');
    const showLoginButton = document.getElementById('posShowLoginButton');
    const changeDeviceButton = document.getElementById('posChangeDeviceButton');
    const app = document.querySelector('.pos-app');
    let busy = false;

    function setStatus(message, error = false) {
        status.textContent = message;
        status.dataset.state = error ? 'error' : 'normal';
    }

    function setBusy(form, value) {
        form.querySelectorAll('button,input').forEach(element => { element.disabled = value; });
    }

    function showUnavailable(message) {
        gate.hidden = false;
        app.hidden = true;
        app.setAttribute('aria-hidden', 'true');
        activationForm.hidden = true;
        loginForm.hidden = true;
        registerForm.hidden = true;
        showRegisterButton.hidden = true;
        showLoginButton.hidden = true;
        changeDeviceButton.hidden = true;
        setStatus(message, true);
    }

    function showActivation() {
        gate.hidden = false;
        app.hidden = true;
        app.setAttribute('aria-hidden', 'true');
        activationForm.hidden = false;
        loginForm.hidden = true;
        registerForm.hidden = true;
        showRegisterButton.hidden = true;
        showLoginButton.hidden = true;
        changeDeviceButton.hidden = true;
        setStatus('Este dispositivo todavía no está autorizado. Solicita un código temporal al propietario de la tienda.');
    }

    function showLogin() {
        gate.hidden = false;
        app.hidden = true;
        app.setAttribute('aria-hidden', 'true');
        activationForm.hidden = true;
        loginForm.hidden = false;
        registerForm.hidden = true;
        showRegisterButton.hidden = false;
        showLoginButton.hidden = true;
        changeDeviceButton.hidden = true;
        setStatus('Dispositivo autorizado. Inicia sesión con tu usuario y contraseña de trabajador.');
    }


    function showRegister() {
        gate.hidden = false;
        app.hidden = true;
        app.setAttribute('aria-hidden', 'true');
        activationForm.hidden = true;
        loginForm.hidden = true;
        registerForm.hidden = false;
        showRegisterButton.hidden = true;
        showLoginButton.hidden = false;
        changeDeviceButton.hidden = true;
        setStatus('Dispositivo autorizado. Crea tu cuenta personal; comenzarás con permisos de cajero.');
    }

    function enterPos(data) {
        gate.hidden = true;
        app.hidden = false;
        app.setAttribute('aria-hidden', 'false');
        const name = data.store?.name || 'Mi tienda';
        const worker = data.worker?.displayName || data.worker?.username || 'Trabajador';
        ['sideStoreName', 'topStoreName', 'footerStore'].forEach(id => {
            const node = document.getElementById(id);
            if (node) node.textContent = name;
        });
        const cashier = document.getElementById('cashierName');
        if (cashier) cashier.textContent = worker;
        const ownerLink = document.getElementById('ownerPanelLink');
        if (ownerLink) ownerLink.href = `/admin-cliente?tienda=${encodeURIComponent(storeId)}`;
        initializePosNavigation();
        window.POSApp?.loadCatalog(storeId);
        setStatus('Sesión autorizada.');
    }

    async function request(url, options = {}) {
        const response = await fetch(url, {
            credentials: 'same-origin',
            cache: 'no-store',
            ...options,
            headers: { ...(options.headers || {}) }
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data.success === false) {
            const error = new Error(data.error || 'No se pudo completar la operación.');
            error.code = data.code || null;
            throw error;
        }
        return data;
    }

    let posNavigationInitialized = false;

    function initializePosNavigation() {
        if (posNavigationInitialized) return;
        posNavigationInitialized = true;

        const sidebar = document.getElementById('posSidebar');
        const menuButton = document.getElementById('mobileMenu');
        const scrim = document.getElementById('sidebarScrim');
        const navLinks = Array.from(document.querySelectorAll('.side-link[data-section]'));
        const toast = document.getElementById('toastMessage');
        let toastTimer = null;

        const closeMenu = () => {
            sidebar?.classList.remove('open');
            scrim?.classList.remove('visible');
            menuButton?.setAttribute('aria-expanded', 'false');
            document.body.style.overflow = '';
        };

        const openMenu = () => {
            sidebar?.classList.add('open');
            scrim?.classList.add('visible');
            menuButton?.setAttribute('aria-expanded', 'true');
            if (window.matchMedia('(max-width: 980px)').matches) document.body.style.overflow = 'hidden';
        };

        const showToast = message => {
            if (!toast) return;
            toast.textContent = message;
            toast.classList.add('visible');
            clearTimeout(toastTimer);
            toastTimer = setTimeout(() => toast.classList.remove('visible'), 2600);
        };

        menuButton?.addEventListener('click', () => {
            if (sidebar?.classList.contains('open')) closeMenu();
            else openMenu();
        });
        scrim?.addEventListener('click', closeMenu);
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape') closeMenu();
            if (event.key === '/' && !event.ctrlKey && !event.metaKey &&
                !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
                event.preventDefault();
                document.getElementById('productSearch')?.focus();
            }
        });
        window.addEventListener('resize', () => {
            if (!window.matchMedia('(max-width: 980px)').matches) closeMenu();
        }, { passive: true });

        navLinks.forEach(link => link.addEventListener('click', event => {
            const section = link.dataset.section;
            const target = section ? document.getElementById(section) : null;
            if (!target) {
                event.preventDefault();
                showToast('Este módulo se habilitará en la siguiente etapa del POS.');
                closeMenu();
                return;
            }
            event.preventDefault();
            navLinks.forEach(item => item.classList.toggle('active', item === link));
            target.scrollIntoView({ behavior: 'smooth', block: 'start' });
            closeMenu();
        }));

        const clock = document.getElementById('clock');
        const dateLabel = document.getElementById('dateLabel');
        const updateClock = () => {
            const now = new Date();
            if (clock) clock.textContent = new Intl.DateTimeFormat('es', { hour: '2-digit', minute: '2-digit' }).format(now);
            if (dateLabel) dateLabel.textContent = new Intl.DateTimeFormat('es', { day: '2-digit', month: 'short', year: 'numeric' }).format(now);
        };
        updateClock();
        window.setInterval(updateClock, 30000);
    }

    async function initialize() {
        if (!storeId || !/^[a-zA-Z0-9_-]{1,80}$/.test(storeId)) {
            setStatus('Falta el identificador de la tienda en la URL. Abre el enlace POS desde el panel del propietario.', true);
            return;
        }
        try {
            const session = await request(`/api/pos/session?storeId=${encodeURIComponent(storeId)}`);
            if (session.authenticated) {
                enterPos(session);
                return;
            }
        } catch (error) {
            if (!/401|sesión/i.test(error.message)) setStatus(error.message, true);
        }
        try {
            const device = await request(`/api/pos/device?storeId=${encodeURIComponent(storeId)}`);
            if (device.authorized) {
                if (device.hasWorkers) showLogin();
                else showRegister();
            } else showActivation();
        } catch (error) {
            if (error.code === 'POS_NOT_ENTITLED') {
                showUnavailable('Esta tienda no tiene el POS habilitado. La Administración Central debe autorizar esta función en el plan correspondiente.');
                return;
            }
            showActivation();
            setStatus(error.message || 'No se pudo comprobar el dispositivo.', true);
        }
    }

    activationForm.addEventListener('submit', async event => {
        event.preventDefault();
        if (busy) return;
        busy = true;
        setBusy(activationForm, true);
        setStatus('Validando código y autorizando dispositivo…');
        try {
            const code = document.getElementById('posActivationCodeInput').value.trim().toUpperCase();
            const deviceName = document.getElementById('posDeviceNameInput').value.trim() || 'Dispositivo POS';
            await request('/api/pos/activate', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ storeId, code, deviceName })
            });
            activationForm.reset();
            showRegister();
            setStatus('Dispositivo autorizado. Ahora crea tu cuenta personal de trabajador.');
        } catch (error) {
            setStatus(error.message || 'No se pudo activar el dispositivo.', true);
        } finally {
            busy = false;
            setBusy(activationForm, false);
        }
    });

    registerForm.addEventListener('submit', async event => {
        event.preventDefault();
        if (busy) return;
        busy = true;
        setBusy(registerForm, true);
        setStatus('Creando tu cuenta de trabajador…');
        try {
            const displayName = document.getElementById('posWorkerDisplayNameInput').value.trim();
            const username = document.getElementById('posWorkerNewUsername').value.trim().toLowerCase();
            const password = document.getElementById('posWorkerNewPassword').value;
            const created = await request('/api/pos/workers', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ storeId, displayName, username, password })
            });
            await request('/api/pos/login', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ storeId, username, password })
            });
            document.getElementById('posWorkerNewPassword').value = '';
            const session = await request(`/api/pos/session?storeId=${encodeURIComponent(storeId)}`);
            enterPos(session.success ? session : { store: { name: storeId }, worker: created.worker });
        } catch (error) {
            setStatus(error.message || 'No se pudo crear la cuenta.', true);
        } finally {
            busy = false;
            setBusy(registerForm, false);
        }
    });

    showRegisterButton.addEventListener('click', showRegister);
    showLoginButton.addEventListener('click', showLogin);

    loginForm.addEventListener('submit', async event => {
        event.preventDefault();
        if (busy) return;
        busy = true;
        setBusy(loginForm, true);
        setStatus('Verificando credenciales…');
        try {
            const username = document.getElementById('posWorkerUsername').value.trim();
            const password = document.getElementById('posWorkerPassword').value;
            const result = await request('/api/pos/login', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ storeId, username, password })
            });
            document.getElementById('posWorkerPassword').value = '';
            const session = await request(`/api/pos/session?storeId=${encodeURIComponent(storeId)}`);
            enterPos(session.success ? session : { store: { name: storeId }, worker: result.worker });
        } catch (error) {
            setStatus(error.message || 'Usuario o contraseña incorrectos.', true);
        } finally {
            busy = false;
            setBusy(loginForm, false);
        }
    });

    changeDeviceButton.addEventListener('click', () => {
        activationForm.reset();
        showActivation();
    });

    const logoutButton = document.getElementById('posLogoutButton');
    if (logoutButton) logoutButton.addEventListener('click', async () => {
        logoutButton.disabled = true;
        try {
            await request('/api/pos/logout', { method: 'POST' });
            showLogin();
        } catch (error) {
            setStatus(error.message || 'No se pudo cerrar la sesión.', true);
        } finally {
            logoutButton.disabled = false;
        }
    });

    initialize();
})();
