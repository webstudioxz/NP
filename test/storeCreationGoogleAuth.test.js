import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const page = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const server = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');

test('el formulario solo omite Google cuando la sesión contiene una identidad Google', () => {
    assert.match(page, /function userHasGoogleIdentity\(user = currentUser\)/);
    assert.match(page, /providers\.has\('google'\)/);
    assert.match(page, /const googleVerified = userHasGoogleIdentity\(\)/);
    assert.match(page, /queryParams: \{ prompt: 'select_account' \}/);
    assert.match(page, /if \(userHasGoogleIdentity\(session\.user\)\)/);
});

test('el servidor exige identidad Google para crear una tienda nueva', () => {
    const start = server.indexOf("app.post('/api/crear-tienda-cliente'");
    const end = server.indexOf("\napp.", start + 1);
    const route = server.slice(start, end);
    assert.match(route, /req\.user\.app_metadata\?\.provider/);
    assert.match(route, /req\.user\.identities/);
    assert.match(route, /!identityProviders\.has\('google'\)/);
    assert.match(route, /status\(403\)/);
});
