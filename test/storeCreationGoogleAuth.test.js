import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const publicPage = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const adminPage = fs.readFileSync(new URL('../public/admin.html', import.meta.url), 'utf8');
const server = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');

test('el registro público de una tienda conserva Google y solicita autenticación explícita', () => {
    assert.match(publicPage, /function userHasGoogleIdentity\(user = currentUser\)/);
    assert.match(publicPage, /providers\.has\('google'\)/);
    assert.match(publicPage, /sessionStorage\.getItem\('fg_store_google_verified'\) === '1'/);
    assert.match(publicPage, /sessionStorage\.setItem\('fg_store_google_oauth_pending', '1'\)/);
    assert.match(publicPage, /sessionStorage\.setItem\('fg_store_google_verified', '1'\)/);
    assert.match(publicPage, /provider: 'google'/);
    assert.match(publicPage, /queryParams: \{ prompt: 'select_account' \}/);
    assert.match(publicPage, /if \(vieneDeOAuth && storeGoogleOAuthPending && userHasGoogleIdentity\(session\.user\)\)/);
    assert.match(publicPage, /Antes de crear la tienda, selecciona y confirma la cuenta de Google/);
});

test('el servidor exige identidad Google verificada para la creación pública', () => {
    const start = server.indexOf("app.post('/api/crear-tienda-cliente'");
    const end = server.indexOf("\napp.", start + 1);
    const route = server.slice(start, end);
    assert.match(route, /requireSupabaseAuth/);
    assert.match(route, /req\.user\.app_metadata\?\.provider/);
    assert.match(route, /req\.user\.identities/);
    assert.match(route, /!identityProviders\.has\('google'\)/);
    assert.match(route, /status\(403\)/);
});

test('Administración Central crea tiendas sin selector Google ni propietario externo', () => {
    assert.match(adminPage, /Propiedad de Administración Central/);
    assert.doesNotMatch(adminPage, /registrarPropietarioGoogle|ownerGoogleAccessToken|ownerGooglePopup|owner_access_token|id="newEmail"/);

    const start = server.indexOf("app.post('/api/superadmin/crear-tienda'");
    const end = server.indexOf("\napp.", start + 1);
    const route = server.slice(start, end);
    assert.match(route, /requireAuth/);
    assert.match(route, /owner_id: null/);
    assert.match(route, /es_superadmin: true/);
    assert.doesNotMatch(route, /owner_access_token|auth\.getUser|auth\.admin\.listUsers|normalizedEmail/);
});

test('reanudar un registro pendiente no puede saltarse el paso de Google', () => {
    const start = publicPage.indexOf('function onSi() {', publicPage.indexOf('mostrarModalContinuarRegistro('));
    const end = publicPage.indexOf('function onNo() {', start);
    assert.ok(start >= 0 && end > start, 'debe existir el callback para continuar el registro');
    const resumeFlow = publicPage.slice(start, end);
    assert.match(resumeFlow, /abrirRegistroModal\(\)/);
    assert.doesNotMatch(resumeFlow, /regStep1['"]\)\.style\.display\s*=\s*['"]none/);
    assert.doesNotMatch(resumeFlow, /regStep2['"]\)\.style\.display\s*=\s*['"]grid/);
});
