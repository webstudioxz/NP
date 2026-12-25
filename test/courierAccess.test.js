import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const routes = fs.readFileSync(new URL('../src/routes/courierRoutes.js', import.meta.url), 'utf8');
const server = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const accessPage = fs.readFileSync(new URL('../public/repartidor/acceso.html', import.meta.url), 'utf8');
const schema = fs.readFileSync(new URL('../docs/gps-courier-schema-draft.sql', import.meta.url), 'utf8');

test('las rutas de acceso de repartidor están montadas en un prefijo aislado', () => {
    assert.match(server, /import courierRoutes from '\.\/src\/routes\/courierRoutes\.js';/);
    assert.match(server, /app\.use\('\/api\/courier', courierRoutes\);/);
});

test('emitir y revocar enlaces exige sesión de propietario, mismo origen y permiso GPS', () => {
    assert.match(routes, /router\.post\('\/stores\/:storeId\/couriers\/:courierId\/access-link', requireSupabaseAuth, requireSameOrigin/);
    assert.match(routes, /router\.delete\('\/stores\/:storeId\/access-links\/:linkId', requireSupabaseAuth, requireSameOrigin/);
    assert.match(routes, /getStorePlanEntitlements\(supabase, storeId, req\.user\.id\)/);
    assert.match(routes, /entitlements\.features\?\.courier_gps !== true/);
    assert.match(routes, /\.eq\('store_id', store\.id\)/);
});

test('los enlaces y sesiones usan hashes, caducidad y cookie HttpOnly', () => {
    assert.match(routes, /randomBytes\(32\)\.toString\('base64url'\)/);
    assert.match(routes, /token_hash: sha256\(rawToken\)/);
    assert.match(routes, /Max-Age=\$\{maxAgeSeconds\}; HttpOnly; SameSite=Strict/);
    assert.match(routes, /ACCESS_LINK_TTL_MS = 10 \* 60 \* 1000/);
    assert.match(routes, /COURIER_SESSION_TTL_MS = 12 \* 60 \* 60 \* 1000/);
    assert.match(routes, /p_link_token_hash: sha256\(linkToken\)/);
    assert.match(routes, /p_session_token_hash: sha256\(sessionToken\)/);
    assert.match(schema, /GRANT EXECUTE ON FUNCTION public\.redeem_courier_access_link\(char, char, timestamptz\)\s+TO service_role/);
});

test('el navegador elimina el fragmento antes de canjear el enlace por POST', () => {
    assert.match(accessPage, /history\.replaceState\(null, '', location\.pathname \+ location\.search\)/);
    assert.match(accessPage, /fetch\('\/api\/courier\/access\/redeem'/);
    assert.match(accessPage, /body: JSON\.stringify\(\{ token \}\)/);
    assert.doesNotMatch(accessPage, /localStorage|sessionStorage/);
});
