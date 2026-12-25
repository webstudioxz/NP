import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const server = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const security = fs.readFileSync(new URL('../security.js', import.meta.url), 'utf8');

test('la política central permite solo métodos y rutas courier declarados', () => {
    assert.match(server, /const courierOperations =/);
    assert.match(server, /suspend\|reactivate\|access-link/);
    assert.match(server, /courier\/queue\/join/);
    assert.match(server, /pickup\|start\|complete\|location/);
    assert.match(server, /adminOperation \|\| courierOperations/);
});

test('los bloqueos de IP usan UPSERT compatible con UNIQUE(ip)', () => {
    assert.match(security, /upsert\(values, \{ onConflict: 'ip' \}\)/);
    assert.doesNotMatch(security, /security_bans'[\s\S]{0,500}\.insert\(values\)/);
});
