import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const globals = html.slice(html.indexOf('let planPrecioMensual'), html.indexOf('// FIX: Cachear los métodos de pago'));
const choosePlan = html.slice(html.indexOf('async function elegirPlan'), html.indexOf('function mostrarInstruccionesPago'));
const ticket = html.slice(html.indexOf('function mostrarInstruccionesPago'), html.indexOf('function mostrarBotonGoogleRegistro'));

test('el paquete de imágenes se conserva en un estado compartido del checkout', () => {
  assert.match(globals, /let paqueteImagenesContratado = null;/);
  assert.match(choosePlan, /paqueteImagenesContratado = capacidadesContratadas\.find\(item => item\.id === 'imagenes_catalogo'\) \|\| null;/);
  assert.doesNotMatch(choosePlan, /const paqueteImagenesContratado\s*=/);
});

test('el precio de servicios se comparte entre el resumen y el ticket', () => {
  assert.match(globals, /let planPrecioServiciosMensual = 0;/);
  assert.match(choosePlan, /planPrecioServiciosMensual = serviciosContratados\.reduce/);
  assert.match(choosePlan, /planPrecioBaseMensual \+ precioCapacidadesMensual \+ planPrecioServiciosMensual/);
  assert.match(ticket, /planPrecioServiciosMensual > 0/);
  assert.match(ticket, /formatearPrecioPlan\(planPrecioServiciosMensual\)/);
  assert.doesNotMatch(ticket, /\bprecioServiciosMensual\b/);
});

test('el ticket renderiza el paquete seleccionado sin depender de variables locales de elegirPlan', () => {
  assert.match(ticket, /paqueteImagenesContratado \?/);
  assert.match(ticket, /paqueteImagenesContratado\.cantidad/);
  assert.match(ticket, /paqueteImagenesContratado\.precio/);
  assert.doesNotMatch(ticket, /\bconst paqueteImagenesContratado\b/);
});
