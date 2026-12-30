import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { getClientIp, getLocalBan, recordViolation } from '../security.js';
import { blockSentinelaAnonymousVisitor, sentinelaRequestContext } from '../src/services/sentinelaTracing.js';

const SECRET = 'a'.repeat(64);
const TOKEN = 'b'.repeat(64);
const VISITOR_HASH = createHash('sha256').update(TOKEN).digest('hex');
const SIGNATURE = createHmac('sha256', SECRET).update(TOKEN).digest('hex');

function makeResponse() {
  return {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    append() {},
    once() {}
  };
}

test('getClientIp ignores spoofable CF-Connecting-IP and uses Express validated IP', () => {
  assert.equal(getClientIp({
    headers: { 'cf-connecting-ip': '203.0.113.77' },
    ip: '198.51.100.24',
    socket: { remoteAddress: '10.0.0.8' }
  }), '198.51.100.24');
});

test('getClientIp falls back to socket address and normalizes IPv4-mapped IPv6', () => {
  assert.equal(getClientIp({ headers: {}, socket: { remoteAddress: '::ffff:198.51.100.9' } }), '198.51.100.9');
  assert.equal(getClientIp({ headers: {}, socket: { remoteAddress: 'not-an-ip' } }), 'unknown');
});

test('a blocked signed anonymous visitor is rejected on API requests even with DNT enabled', async () => {
  const rawClient = {
    from(table) {
      assert.equal(table, 'anonymous_visitor_identities');
      return {
        select() { return this; },
        eq(column, value) {
          assert.equal(column, 'visitor_hash');
          assert.equal(value, VISITOR_HASH);
          return this;
        },
        async maybeSingle() {
          return { data: { blocked_at: '2026-12-29T00:00:00.000Z', expires_at: '2027-03-29T00:00:00.000Z' }, error: null };
        }
      };
    }
  };
  const middleware = sentinelaRequestContext(rawClient, SECRET);
  const req = {
    method: 'POST', path: '/api/pedidos', originalUrl: '/api/pedidos',
    headers: { cookie: `sentinela_visitor=${TOKEN}.${SIGNATURE}`, dnt: '1', accept: 'application/json' }
  };
  const res = makeResponse();
  let nextCalled = false;
  await middleware(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, 'SENTINELA_ANONYMOUS_SOURCE_BLOCKED');
});

test('anonymous visitor block persists only a valid SHA-256 identity hash', async () => {
  let updatePayload;
  let matchedHash;
  const rawClient = {
    from(table) {
      assert.equal(table, 'anonymous_visitor_identities');
      return {
        update(payload) { updatePayload = payload; return this; },
        eq(column, value) { assert.equal(column, 'visitor_hash'); matchedHash = value; return this; },
        select() { return this; },
        async maybeSingle() { return { data: { id: 'visitor-row' }, error: null }; }
      };
    }
  };
  assert.equal(await blockSentinelaAnonymousVisitor(rawClient, VISITOR_HASH, 'test attack'), true);
  assert.equal(matchedHash, VISITOR_HASH);
  assert.equal(updatePayload.block_reason, 'test attack');
  assert.ok(updatePayload.blocked_at);
  assert.equal(await blockSentinelaAnonymousVisitor(rawClient, 'invalid', 'test'), false);
});


test('the payment trigger migration removes public execution and mutable search_path', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const migration = readFileSync(resolve(root, 'supabase/migrations/20261230013029_harden_payment_trigger_functions.sql'), 'utf8');
  assert.equal((migration.match(/SECURITY INVOKER/g) || []).length, 2);
  assert.equal((migration.match(/SET search_path = ''/g) || []).length, 2);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.guard_payment_ticket_expiry_before_approval\(\)\s+FROM PUBLIC, anon, authenticated/i);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.prevent_payment_snapshot_mutation\(\)\s+FROM PUBLIC, anon, authenticated/i);
});

test('Centinela exposes anonymous visitor attribution and preserves its security evidence', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const service = readFileSync(resolve(root, 'src/services/sentinela.js'), 'utf8');
  const server = readFileSync(resolve(root, 'server.js'), 'utf8');
  const admin = readFileSync(resolve(root, 'public/admin.html'), 'utf8');
  assert.match(server, /anonymousVisitorHash:\s*anonymousVisitorHash \|\| null/);
  assert.match(service, /anonymousVisitorId:/);
  assert.match(service, /id,timestamp,ip,user_agent,action,type,severity,details,blocked,user_id/);
  assert.match(service, /details\.anonymousVisitorBlockPersisted === true/);
  assert.match(admin, /Visitante firmado/);
  assert.match(admin, /Navegador \/ cliente/);
  assert.match(admin, /Bloqueo IP permanente de una política histórica/);
  assert.match(admin, /IP bloqueada durante 7 días/);
});

test('anonymous identity verification fails closed when Supabase cannot confirm the block state', async () => {
  const rawClient = {
    from() {
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() { return { data: null, error: { code: 'DB_UNAVAILABLE' } }; }
      };
    }
  };
  const middleware = sentinelaRequestContext(rawClient, SECRET);
  const req = {
    method: 'POST', path: '/api/pedidos', originalUrl: '/api/pedidos',
    headers: { cookie: `sentinela_visitor=${TOKEN}.${SIGNATURE}`, accept: 'application/json' }
  };
  const res = makeResponse();
  let nextCalled = false;
  await middleware(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, 'SENTINELA_IDENTITY_CHECK_UNAVAILABLE');
});

test('high-confidence anonymous attacks block the signed identity and never create a permanent IP ban', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const server = readFileSync(resolve(root, 'server.js'), 'utf8');
  assert.ok(server.includes('blockSentinelaAnonymousVisitor('));
  assert.match(server, /ipBanApplied:\s*false/);
  assert.match(server, /ipBanPersisted:\s*false/);
  assert.equal(server.includes("banIp(ip, 'Sentinela:"), false);
  assert.match(server, /blockScope: 'single_request'/);
  assert.match(server, /enforcement: 'single_request_rejection'/);
  assert.equal(server.includes('Date.UTC(9999'), false);
  assert.equal(server.includes('anonymousPermanentSourceBan'), false);
});

test('repeated rate-limit and violation events never create an automatic IP ban', async () => {
  const ip = '8.8.8.8';
  for (const type of ['rate_limit', 'bot_honeypot', 'image_payload', 'sql_injection']) {
    await recordViolation(ip, type);
  }
  assert.equal(getLocalBan(ip), false);
});

test('manual threat containment isolates a signed anonymous identity and never bans a shared IP', async () => {
  const { containSentinelaThreat } = await import('../src/services/sentinela.js');
  const visitorHash = 'c'.repeat(64);
  let visitorUpdate = null;
  let securityLogUpdate = null;
  const threatRow = {
    id: 991, timestamp: new Date().toISOString(), ip: '203.0.113.10', user_agent: 'test-agent',
    action: '/api/test', type: 'sentinela_attack_probe', severity: 'critical',
    details: JSON.stringify({ detections: ['secret_probe'], anonymousVisitorHash: visitorHash, identityVerified: false }),
    blocked: true, user_id: null
  };
  const client = {
    from(table) {
      if (table === 'security_log') {
        return {
          operation: null,
          select() { this.operation = 'select'; return this; },
          update(payload) { this.operation = 'update'; securityLogUpdate = payload; return this; },
          eq() { return this.operation === 'update' ? Promise.resolve({ error: null }) : this; },
          async maybeSingle() { return { data: threatRow, error: null }; }
        };
      }
      if (table === 'anonymous_visitor_identities') {
        return {
          update(payload) { visitorUpdate = payload; return this; },
          eq() { return this; },
          select() { return this; },
          async maybeSingle() { return { data: { id: 'visitor-row' }, error: null }; }
        };
      }
      throw new Error('Unexpected table access: ' + table);
    }
  };

  const result = await containSentinelaThreat(client, '991', 'admin@example.com');
  assert.equal(result.ok, true);
  assert.equal(result.visitorBlocked, true);
  assert.equal(result.ipBlocked, false);
  assert.equal(visitorUpdate.block_reason.startsWith('Sentinela: sentinela_attack_probe'), true);
  assert.ok(visitorUpdate.blocked_at);
  const savedDetails = JSON.parse(securityLogUpdate.details);
  assert.equal(savedDetails.anonymousVisitorBlockPersisted, true);
  assert.equal(savedDetails.blockScope, 'request_and_anonymous_visitor_identity');
  assert.equal(savedDetails.ipBanApplied, false);
  assert.equal(savedDetails.ipBanPersisted, false);
  assert.equal(savedDetails.containmentActor, 'admin@example.com');
  assert.ok(savedDetails.containmentAt);
});

test('manual threat containment refuses IP blocking when no signed anonymous identity exists', async () => {
  const { containSentinelaThreat } = await import('../src/services/sentinela.js');
  const threatRow = {
    id: 992, timestamp: new Date().toISOString(), ip: '203.0.113.11', user_agent: 'test-agent',
    action: '/.env', type: 'sentinela_attack_probe', severity: 'critical',
    details: JSON.stringify({ detections: ['secret_probe'], identityVerified: false }),
    blocked: true, user_id: null
  };
  const client = {
    from(table) {
      assert.equal(table, 'security_log');
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() { return { data: threatRow, error: null }; }
      };
    }
  };
  const result = await containSentinelaThreat(client, '992');
  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.match(result.error, /no se bloqueará una IP compartida/i);
});


test('versioned Sentinela rules retain regression coverage for the observed secret probes', async () => {
  const { isHighConfidenceSecretProbe, SENTINELA_RULE_VERSION } = await import('../src/services/sentinelaThreatRules.js');
  assert.equal(SENTINELA_RULE_VERSION, '2026.12.29.1');
  for (const route of ['/.env', '/.env.local', '/.git/HEAD', '/proc/self/environ', '/etc/passwd', '/api/secrets', '/api/debug']) {
    assert.equal(isHighConfidenceSecretProbe(route, {}), true, 'Debe rechazar ' + route);
  }
  assert.equal(isHighConfidenceSecretProbe('/api/products', {}), false);
  assert.equal(isHighConfidenceSecretProbe('/tienda/optica-rodny', {}), false);
  assert.equal(isHighConfidenceSecretProbe('/api/search', { key: 'SUPABASE_SERVICE_ROLE_KEY' }), true);
});

test('manual anonymous containment refuses to isolate a verified account as a visitor', async () => {
  const { containSentinelaThreat } = await import('../src/services/sentinela.js');
  const threatRow = {
    id: 993, timestamp: new Date().toISOString(), ip: '203.0.113.12', user_agent: 'test-agent',
    action: '/api/admin', type: 'sentinela_attack_probe', severity: 'critical',
    details: JSON.stringify({ detections: ['secret_probe'], anonymousVisitorHash: 'd'.repeat(64), identityVerified: false }),
    blocked: true, user_id: 'verified-user'
  };
  const client = {
    from(table) {
      assert.equal(table, 'security_log');
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() { return { data: threatRow, error: null }; }
      };
    }
  };
  const result = await containSentinelaThreat(client, '993');
  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.match(result.error, /cuenta verificada/i);
});

test('Centinela admin inline scripts keep valid JavaScript syntax', async () => {
  const { readFile } = await import('node:fs/promises');
  const { Script } = await import('node:vm');
  const html = await readFile(new URL('../public/admin.html', import.meta.url), 'utf8');
  const blocks = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  let checked = 0;
  for (let index = 0; index < blocks.length; index++) {
    const attributes = blocks[index][1];
    const source = blocks[index][2];
    if (/\bsrc\s*=/.test(attributes) || /application\/json/i.test(attributes) || !source.trim()) continue;
    if (/type\s*=\s*["']module["']/i.test(attributes)) continue;
    assert.doesNotThrow(() => new Script(source, { filename: `admin-inline-${index + 1}` }));
    checked++;
  }
  assert.ok(checked > 0);
});

test('admin can release a reviewed anonymous identity and the release is audited', async () => {
  const { releaseSentinelaAnonymousVisitor } = await import('../src/services/sentinela.js');
  const id = '123e4567-e89b-42d3-a456-426614174000';
  const row = { id, visitor_hash: 'a'.repeat(64), block_reason: 'confirmed secret probe', blocked_at: '2026-12-29T20:00:00.000Z' };
  let updatePayload = null;
  let auditPayload = null;
  const client = {
    from(table) {
      if (table === 'anonymous_visitor_identities') {
        let operation = 'select';
        return {
          select() { return this; },
          eq() { return this; },
          update(payload) { operation = 'update'; updatePayload = payload; return this; },
          async maybeSingle() { return operation === 'update' ? { data: { id }, error: null } : { data: row, error: null }; }
        };
      }
      assert.equal(table, 'security_log');
      return { async insert(payload) { auditPayload = payload; return { error: null }; } };
    }
  };
  const result = await releaseSentinelaAnonymousVisitor(client, id, 'admin@example.com', 'Falso positivo tras revisión manual');
  assert.equal(result.ok, true);
  assert.equal(result.released, true);
  assert.equal(result.auditPersisted, true);
  assert.deepEqual(updatePayload, { blocked_at: null, block_reason: null });
  const audit = JSON.parse(auditPayload.details);
  assert.equal(audit.visitorId, 'a'.repeat(12));
  assert.equal(audit.releasedBy, 'admin@example.com');
  assert.equal(audit.releaseReason, 'Falso positivo tras revisión manual');
  assert.equal(auditPayload.type, 'sentinela_identity_released');
});

test('anonymous identity release requires a review reason before touching the database', async () => {
  const { releaseSentinelaAnonymousVisitor } = await import('../src/services/sentinela.js');
  const result = await releaseSentinelaAnonymousVisitor({ from() { throw new Error('No debe consultar la BD'); } }, '123e4567-e89b-42d3-a456-426614174000', 'admin@example.com', 'no');
  assert.equal(result.ok, false);
  assert.equal(result.status, 400);
});

test('anonymous identity release reports a missing audit write without pretending the release failed', async () => {
  const { releaseSentinelaAnonymousVisitor } = await import('../src/services/sentinela.js');
  const id = '123e4567-e89b-42d3-a456-426614174000';
  const row = { id, visitor_hash: 'b'.repeat(64), block_reason: 'reviewed probe', blocked_at: '2026-12-29T20:00:00.000Z' };
  const client = {
    from(table) {
      if (table === 'anonymous_visitor_identities') {
        let operation = 'select';
        return {
          select() { return this; }, eq() { return this; },
          update() { operation = 'update'; return this; },
          async maybeSingle() { return operation === 'update' ? { data: { id }, error: null } : { data: row, error: null }; }
        };
      }
      return { async insert() { return { error: { code: 'AUDIT_WRITE_FAILED' } }; } };
    }
  };
  const result = await releaseSentinelaAnonymousVisitor(client, id, 'admin@example.com', 'Revisión manual confirmada');
  assert.equal(result.ok, true);
  assert.equal(result.released, true);
  assert.equal(result.auditPersisted, false);
});
