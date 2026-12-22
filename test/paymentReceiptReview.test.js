import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('../supabase/migrations/20261222183028_add_payment_receipt_review.sql', import.meta.url), 'utf8');
const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const admin = readFileSync(new URL('../public/admin.html', import.meta.url), 'utf8');

function functionBody(name) {
    const marker = `CREATE OR REPLACE FUNCTION public.${name}`;
    const start = migration.indexOf(marker);
    assert.notEqual(start, -1, `No se encontró la función ${name}`);
    const bodyStart = migration.indexOf('AS $function$', start);
    const bodyEnd = migration.indexOf('$function$;', bodyStart + 13);
    assert.ok(bodyStart > start && bodyEnd > bodyStart, `Cuerpo SQL inválido para ${name}`);
    return migration.slice(bodyStart + 13, bodyEnd);
}

const reviewBody = functionBody('review_plan_payment_receipt');
const approvalBody = functionBody('approve_plan_payment');

test('la migración mantiene los comprobantes históricos sin estado y limita los estados nuevos', () => {
    assert.match(migration, /comprobante_estado IS NULL OR/);
    assert.match(migration, /'pendiente_envio', 'recibido', 'rechazado', 'reenviado', 'validado'/);
    assert.match(server, /comprobante_estado:\s*'pendiente_envio'/);
});

test('la revisión del comprobante rechaza acciones nulas o desconocidas', () => {
    assert.match(reviewBody, /p_action IS NULL OR p_action NOT IN \('received', 'reject', 'resubmitted', 'validate'\)/);
    assert.match(reviewBody, /p_payment_id IS NULL OR p_payment_id < 1/);
});

test('la recepción inicial solo se registra desde pendiente_envio', () => {
    assert.match(reviewBody, /WHEN 'received' THEN\s+IF v_payment\.comprobante_estado IS DISTINCT FROM 'pendiente_envio' THEN/);
    assert.match(reviewBody, /v_next_status := 'recibido'/);
});

test('el rechazo exige motivo y solo se permite desde recibido o reenviado', () => {
    assert.match(reviewBody, /p_action = 'reject' AND \(v_reason IS NULL OR pg_catalog\.length\(v_reason\) NOT BETWEEN 8 AND 500\)/);
    assert.match(reviewBody, /WHEN 'reject' THEN\s+IF v_payment\.comprobante_estado IS NULL OR v_payment\.comprobante_estado NOT IN \('recibido', 'reenviado'\) THEN/);
    assert.match(reviewBody, /comprobante_motivo_rechazo = CASE WHEN p_action = 'reject' THEN v_reason ELSE NULL END/);
});

test('el reenvío solo se registra después de un rechazo', () => {
    assert.match(reviewBody, /WHEN 'resubmitted' THEN\s+IF v_payment\.comprobante_estado IS DISTINCT FROM 'rechazado' THEN/);
    assert.match(reviewBody, /v_next_status := 'reenviado'/);
});

test('la validación solo se permite desde recibido o reenviado', () => {
    assert.match(reviewBody, /WHEN 'validate' THEN\s+IF v_payment\.comprobante_estado IS NULL OR v_payment\.comprobante_estado NOT IN \('recibido', 'reenviado'\) THEN/);
    assert.match(reviewBody, /v_next_status := 'validado'/);
    assert.match(reviewBody, /comprobante_validado_at = CASE WHEN p_action = 'validate' THEN pg_catalog\.now\(\) ELSE NULL END/);
});

test('los eventos guardan rejected, compatible con la restricción de la tabla', () => {
    assert.match(migration, /event IN \('received', 'rejected', 'resubmitted', 'validated'\)/);
    assert.match(reviewBody, /CASE WHEN p_action = 'reject' THEN 'rejected' ELSE p_action END/);
});

test('la aprobación bloquea tickets nuevos sin comprobante validado y conserva históricos', () => {
    assert.match(approvalBody, /v_payment\.owner_id IS NOT NULL AND v_payment\.comprobante_estado IS DISTINCT FROM 'validado'/);
    assert.match(approvalBody, /PAYMENT_RECEIPT_NOT_VALIDATED/);
    assert.match(approvalBody, /v_payment\.owner_id IS NOT NULL/);
});

test('la API de revisión está en la ruta administrativa y registra las cuatro acciones', () => {
    assert.match(server, /app\.post\('\/api\/admin\/pagos\/:id\/comprobante'/);
    assert.match(server, /'received', 'reject', 'resubmitted', 'validate'/);
    assert.match(server, /review_plan_payment_receipt/);
    assert.match(server, /payment_receipt_validated/);
});

test('Admin Central presenta controles de recepción, rechazo, reenvío y validación', () => {
    assert.match(admin, /Registrar recibido/);
    assert.ok(admin.includes("revisarComprobante(' + id + ', \\\'reject\\\')"));
    assert.match(admin, /Registrar nuevo comprobante/);
    assert.ok(admin.includes("revisarComprobante(' + id + ', \\\'validate\\\')"));
    assert.match(admin, /Histórico · no requiere revisión/);
});

test('Sentinela correlaciona creación, revisión y aprobación con el ID del ticket', () => {
    const tracing = readFileSync(new URL('../src/services/sentinelaTracing.js', import.meta.url), 'utf8');
    assert.match(tracing, /const paymentId = Number\.isSafeInteger\(input\.paymentId\)/);
    assert.match(tracing, /paymentId,/);
    assert.match(server, /\.select\('id'\)\.single\(\)/);
    assert.match(server, /payment_ticket_created'[\s\S]{0,180}paymentId: paymentTicket\?\.id/);
    assert.match(server, /stageByAction\[action\][\s\S]{0,160}paymentId/);
    assert.match(server, /payment_approval_requested'[\s\S]{0,150}paymentId/);
});
