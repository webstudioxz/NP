import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../public/admin.html', import.meta.url), 'utf8');

test('Admin Central permite configurar Repartidores GPS como servicio comercial', () => {
    assert.match(html, /value="courier_gps"[^>]*>Repartidores y seguimiento GPS/);
    assert.match(html, /id: 'courier_gps', nombre: 'Repartidores y seguimiento GPS'/);
    assert.match(html, /agregarServicioPredefinidoPlan\('courier_gps'\)/);
    assert.match(html, /feature_key: 'courier_gps', estado_operativo: 'operativo', modalidades: \['tienda'\]/);
});

test('Repartidores GPS se protege como servicio fijo y no se elimina accidentalmente', () => {
    assert.match(html, /serviceKind === 'courier'\);/);
    assert.match(html, /serviceKind === 'pos' \|\| serviceKind === 'promotion' \|\| serviceKind === 'courier'/);
    assert.match(html, /POS\/IPV, Promoción OFC y Repartidores GPS son servicios fijos/);
});
