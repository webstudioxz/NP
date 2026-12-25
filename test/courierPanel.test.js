import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../public/admin-cliente.html', import.meta.url), 'utf8');
const accessHtml = fs.readFileSync(new URL('../public/repartidor/acceso.html', import.meta.url), 'utf8');
const serverSource = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');

test('el acceso reutiliza la sesión existente antes de canjear el enlace de un solo uso', () => {
    const start = accessHtml.indexOf('async function start()');
    const sessionCheck = accessHtml.indexOf('if (await checkSession()) return;', start);
    const redeem = accessHtml.indexOf("fetch('/api/courier/access/redeem'", start);
    assert.ok(start >= 0 && sessionCheck > start && redeem > sessionCheck);
});

test('el panel de ventas incorpora una sección de repartidores y mantiene reservas separadas', () => {
    assert.ok(html.includes('id="navRepartidores" data-section="couriers"'));
    assert.ok(html.includes('id="view-couriers"'));
    assert.ok(html.includes('async function configurarAccesoCourierGps()'));
    assert.ok(html.includes("data.features?.courier_gps !== true"));
    assert.ok(html.includes("if (nav) nav.style.display = 'none'"));
    assert.ok(html.includes("couriers: 'view-couriers'"));
    assert.ok(html.includes("...(courierGpsEnabled ? ['couriers'] : [])"));
    assert.ok(html.includes('!courierGpsEnabled) return;'));
});

test('el panel permite registrar y consultar repartidores con autenticación del propietario', () => {
    assert.ok(html.includes('id="courierCreateForm"'));
    assert.ok(html.includes("method: 'POST', body: JSON.stringify({ display_name: name, phone })"));
    assert.ok(html.includes('async function cargarRepartidores()'));
    assert.ok(html.includes('ownerApiFetch(url'));
});

test('el panel ofrece editar, suspender, reactivar, archivar y generar acceso temporal', () => {
    for (const action of ['edit', 'suspend', 'reactivate', 'archive', 'link']) {
        assert.ok(html.includes("action === '" + action + "'"), 'falta acción ' + action);
    }
    assert.ok(html.includes('El enlace vence en 10 minutos'));
    assert.ok(html.includes("window.open('about:blank', '_blank')"));
    assert.ok(html.includes("'https://wa.me/' + whatsappPhone"));
    assert.ok(html.includes('pulsa Enviar'));
    assert.ok(html.includes('Su historial se conservará'));
});

test('la vista informa que el GPS solo inicia al comenzar la entrega', () => {
    assert.ok(html.includes('Su ubicación GPS no se activa hasta que recoja un pedido e inicie la entrega'));
});

test('el repartidor puede identificar el pedido y consultar datos operativos sin insertar HTML dinámico', () => {
    for (const id of ['orderSummary', 'orderNumber', 'orderCustomer', 'orderPhone', 'orderAddress', 'orderItems', 'orderTotal']) {
        assert.ok(fs.readFileSync(new URL('../public/repartidor/index.html', import.meta.url), 'utf8').includes('id="' + id + '"'));
    }
    const panel = fs.readFileSync(new URL('../public/repartidor/index.html', import.meta.url), 'utf8');
    assert.match(panel, /order\?\.customerName/);
    assert.match(panel, /order\?\.address/);
    assert.match(panel, /order\.items\.forEach/);
    assert.match(panel, /row\.textContent=/);
    assert.match(panel, /orderPhone'\)\.href=phone \? 'tel:'/);
});


test('la pantalla del propietario muestra cola, entregas activas y enlace a mapa cuando hay GPS', () => {
    assert.ok(html.includes('id="courierQueueList"'));
    assert.ok(html.includes('id="courierDeliveriesList"'));
    assert.ok(html.includes('id="refreshCourierOperationsBtn"'));
    assert.ok(html.includes("'/operations'"));
    assert.ok(html.includes('Ver última ubicación en el mapa'));
    assert.ok(html.includes('Sin posiciones GPS recibidas todavía.'));
});


test('la ruta del panel del repartidor sirve su HTML antes del fallback offline', () => {
    const route = serverSource.indexOf("app.get(['/repartidor', '/repartidor/']");
    const staticMiddleware = serverSource.indexOf('app.use(express.static(PUBLIC_PATH, { index: false }))');
    const offlineFallback = serverSource.indexOf("sendHtml(res, 'offline.html')");
    assert.ok(route >= 0, 'falta la ruta explícita del panel del repartidor');
    assert.ok(route < staticMiddleware, 'la ruta debe declararse antes del middleware estático');
    assert.ok(route < offlineFallback, 'la ruta debe ejecutarse antes del fallback offline');
    assert.ok(serverSource.includes("return sendHtml(res, 'repartidor/index.html');"));
    assert.ok(serverSource.includes("res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');"));
});
