import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const apiRoutes = read('../src/routes/apiRoutes.js');
const sentinelaService = read('../src/services/sentinela.js');
const sentinelaTracing = read('../src/services/sentinelaTracing.js');
const flowUi = read('../public/js/sentinela-flow.js');
const server = read('../server.js');

test('la telemetría anónima exige cookie firmada verificada por el middleware', () => {
    assert.match(apiRoutes, /const traceContext = getSentinelaTraceContext\(\)/);
    assert.match(apiRoutes, /traceContext\?\.anonymousVisitorHash && traceContext\?\.visitorSession/);
    assert.match(apiRoutes, /identityVerified: identity\.verified/);
    assert.match(apiRoutes, /sessionId: identity\.sessionId/);
    assert.match(sentinelaTracing, /verifyVisitorCookie\(readCookie\(req, ANONYMOUS_COOKIE\), visitorSecret\)/);
    assert.match(sentinelaTracing, /String\(req\.headers\.dnt \|\| ''\) !== '1'/);
});

test('los eventos del navegador se correlacionan con la sesión emitida por el servidor', () => {
    assert.match(sentinelaService, /correlationSession: traceContext\?\.visitorSession \|\| sessionId/);
    assert.match(sentinelaTracing, /correlationSession: context\.visitorSession \|\| null/);
});

test('Sentinela agrupa una sesión y conserva sus peticiones como recorridos separados', () => {
    assert.match(flowUi, /const sessionKey = item\.correlationSession \|\| item\.session \|\| item\.flowId/);
    assert.match(flowUi, /const flowKey = item\.flowId \|\| \('event:' \+ item\.id\)/);
    assert.match(flowUi, /session\.flows\.set\(flowKey, flow\)/);
    assert.match(flowUi, /sentinel-session-list/);
});

test('la contratación registra las etapas críticas de ticket, tienda y aprobación', () => {
    for (const stage of [
        'payment_ticket_request_received',
        'payment_configuration_priced',
        'payment_ticket_persist_started',
        'payment_ticket_created',
        'payment_ticket_generation_failed',
        'store_creation_request_received',
        'payment_ticket_verified_for_store',
        'store_atomic_creation_started',
        'store_creation_recovered',
        'store_created_pending_admin_review',
        'store_creation_failed',
        'payment_approval_requested',
        'payment_approval_transaction_started',
        'payment_approved_store_activated',
        'payment_approval_failed'
    ]) {
        assert.ok(server.includes("stage: '" + stage + "'"), 'Falta etapa: ' + stage);
        assert.ok(flowUi.includes(stage), 'Falta etiqueta visible: ' + stage);
    }
});
