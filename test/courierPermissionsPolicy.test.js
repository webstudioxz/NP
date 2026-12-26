import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const serverSource = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');

test('la geolocalización solo está permitida en el panel del repartidor', () => {
    assert.match(serverSource, /const courierPanelPath = req\.path === '\/repartidor' \|\| req\.path === '\/repartidor\/';/);
    assert.match(serverSource, /courierPanelPath\s*\?\s*'camera=\(\), microphone=\(\), geolocation=\(self\)'\s*:\s*'camera=\(\), microphone=\(\), geolocation=\(\)'/);
});

test('la política del panel no habilita geolocalización en páginas de acceso ni en otras rutas', () => {
    const middlewareStart = serverSource.indexOf('// Cabeceras defensivas para todas las respuestas HTTP.');
    const middlewareEnd = serverSource.indexOf('const supabase =', middlewareStart);
    const middleware = serverSource.slice(middlewareStart, middlewareEnd);
    assert.ok(middleware.includes("req.path === '/repartidor'"));
    assert.ok(middleware.includes("req.path === '/repartidor/'"));
    assert.ok(!middleware.includes("req.path.startsWith('/repartidor')"));
    assert.ok(middleware.includes(": 'camera=(), microphone=(), geolocation=()'"));
});
