// Trazabilidad de ejecución del Centinela.
// Correlaciona cada petición HTTP con las consultas PostgREST ejecutadas dentro de ella.
// No captura SQL, valores de filtros, cuerpos, credenciales, IP ni datos personales.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

const requestTrace = new AsyncLocalStorage();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_TABLE_RE = /^[a-zA-Z0-9_.-]{1,100}$/;
const ANONYMOUS_COOKIE = 'sentinela_visitor';
const ANONYMOUS_IDENTITY_TTL_SECONDS = 90 * 24 * 60 * 60;
const ANONYMOUS_IDENTITY_TTL_MS = ANONYMOUS_IDENTITY_TTL_SECONDS * 1000;
const VISITOR_SECRET_RE = /^[a-f0-9]{64}$/i;

function readCookie(req, name) {
  const prefix = name + '=';
  return String(req.headers.cookie || '').split(';')
    .map(value => value.trim())
    .find(value => value.startsWith(prefix))?.slice(prefix.length) || '';
}

function signVisitorToken(token, secret) {
  return createHmac('sha256', secret).update(token).digest('hex');
}

function verifyVisitorCookie(value, secret) {
  if (!VISITOR_SECRET_RE.test(secret) || typeof value !== 'string') return null;
  const match = value.match(/^([a-f0-9]{64})\.([a-f0-9]{64})$/i);
  if (!match) return null;
  const [, token, suppliedSignature] = match;
  const expected = Buffer.from(signVisitorToken(token, secret), 'hex');
  const supplied = Buffer.from(suppliedSignature, 'hex');
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null;
  return token.toLowerCase();
}

function hashVisitorToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

async function resolveAnonymousVisitor(req, res, rawClient, secret, verifiedToken, verifiedHash) {
  if (!VISITOR_SECRET_RE.test(secret) || String(req.headers.dnt || '') === '1') {
    return { hash: null, blocked: false };
  }
  const now = new Date();

  if (verifiedToken && verifiedHash) {
    const { data, error } = await rawClient.from('anonymous_visitor_identities')
      .select('id,expires_at,blocked_at')
      .eq('visitor_hash', verifiedHash)
      .maybeSingle();
    if (error) {
      console.error('[Sentinela] No se pudo verificar identidad anónima:', error.code || 'ANONYMOUS_IDENTITY_READ_FAILED');
      return { hash: null, blocked: false };
    }
    if (data?.blocked_at) return { hash: verifiedHash, blocked: true };
    if (data && Date.parse(data.expires_at) > now.getTime()) {
      const { error: updateError } = await rawClient.from('anonymous_visitor_identities')
        .update({ last_seen_at: now.toISOString() })
        .eq('id', data.id);
      if (updateError) console.error('[Sentinela] No se pudo actualizar última actividad anónima:', updateError.code || 'ANONYMOUS_IDENTITY_TOUCH_FAILED');
      return { hash: verifiedHash, blocked: false };
    }
  }

  const newToken = randomBytes(32).toString('hex');
  const newHash = hashVisitorToken(newToken);
  const expiresAt = new Date(now.getTime() + ANONYMOUS_IDENTITY_TTL_MS);
  const { error: insertError } = await rawClient.from('anonymous_visitor_identities').insert({
    visitor_hash: newHash,
    created_at: now.toISOString(),
    last_seen_at: now.toISOString(),
    expires_at: expiresAt.toISOString()
  });
  if (insertError) {
    console.error('[Sentinela] No se pudo registrar identidad anónima:', insertError.code || 'ANONYMOUS_IDENTITY_CREATE_FAILED');
    return { hash: null, blocked: false };
  }

  const signature = signVisitorToken(newToken, secret);
  res.append('Set-Cookie', ANONYMOUS_COOKIE + '=' + newToken + '.' + signature +
    '; Path=/; Max-Age=' + ANONYMOUS_IDENTITY_TTL_SECONDS +
    '; HttpOnly; SameSite=Lax; Secure');
  return { hash: newHash, blocked: false };
}


function cleanRoute(value) {
  return typeof value === 'string' ? value.split('?')[0].slice(0, 140) : '/';
}

function departmentFor(table, route = '') {
  const value = String(table || route).toLowerCase();
  if (/security_log|audit_log|blocked_ips|failed_attempts|sentinela|security/.test(value)) return 'security';
  if (/\/api\/(?:admin|superadmin)(?:\/|$)|adminroutes|admin_controller/.test(value)) return 'admin';
  if (/order|pedido|booking|reservation|cart/.test(value)) return 'orders';
  if (/product|inventory|category|rating/.test(value)) return 'products';
  if (/store|tienda|store_config/.test(value)) return 'stores';
  if (/auth|session|user|profile/.test(value)) return 'identity';
  if (/communication|notification|push|outbox|delivery/.test(value)) return 'communications';
  if (/plan|subscription|payment|invoice/.test(value)) return 'plans';
  return 'data';
}

function operationName(method, current) {
  if (['insert', 'upsert', 'update', 'delete'].includes(method)) return method;
  if (method === 'select' && !current) return 'select';
  return current || 'query';
}

function recordDatabaseOperation(rawClient, metadata, result, error, durationMs) {
  const context = requestTrace.getStore();
  if (!context || !context.flowId || metadata.table === 'security_log' || /^\/api\/admin\/sentinela\/(?:overview|threats)(?:\/|$)/.test(context.route)) return;
  const code = error?.code || result?.error?.code || null;
  const failed = Boolean(error || result?.error);
  const details = {
    origin: 'server',
    flowId: context.flowId,
    correlationSession: context.visitorSession || null,
    anonymousVisitorHash: context.anonymousVisitorHash || null,
    flowStage: 'database_operation',
    flowState: failed ? 'failed' : 'completed',
    department: departmentFor(metadata.table, context.route),
    route: context.route,
    httpMethod: context.method,
    table: metadata.table,
    operation: metadata.operation,
    dbOutcome: failed ? 'error' : 'success',
    dbDurationMs: Math.max(0, Math.min(durationMs, 600000)),
    clientRequestId: context.clientRequestId || null,
    clientActionId: context.clientActionId || null,
    dbErrorCode: typeof code === 'string' ? code.slice(0, 48) : null,
    affectedRows: Array.isArray(result?.data) ? result.data.length : null
  };
  const entry = {
    timestamp: new Date().toISOString(),
    ip: null,
    user_agent: null,
    action: 'db_operation',
    type: 'sentinela_navigation',
    severity: failed ? 'medium' : 'info',
    details: JSON.stringify(details),
    user_id: null,
    blocked: false
  };
  try {
    Promise.resolve(rawClient.from('security_log').insert(entry)).then(({ error: logError }) => {
      if (logError) console.error('[Sentinela] No se pudo registrar operación de BD:', logError.code || 'DB_TRACE_WRITE_FAILED');
    }).catch(logError => {
      console.error('[Sentinela] Error registrando operación de BD:', logError?.code || 'DB_TRACE_WRITE_FAILED');
    });
  } catch (logError) {
    console.error('[Sentinela] Error iniciando registro de BD:', logError?.code || 'DB_TRACE_WRITE_FAILED');
  }
}

function wrapQueryBuilder(builder, rawClient, metadata) {
  if (!builder || typeof builder !== 'object' || typeof builder.then !== 'function') return builder;
  return new Proxy(builder, {
    get(target, property) {
      if (property === 'then') {
        return (onFulfilled, onRejected) => {
          const startedAt = Date.now();
          const execution = new Promise((resolve, reject) => {
            try {
              Reflect.apply(target.then, target, [
                value => {
                  recordDatabaseOperation(rawClient, metadata, value, null, Date.now() - startedAt);
                  resolve(value);
                },
                error => {
                  recordDatabaseOperation(rawClient, metadata, null, error, Date.now() - startedAt);
                  reject(error);
                }
              ]);
            } catch (error) {
              recordDatabaseOperation(rawClient, metadata, null, error, Date.now() - startedAt);
              reject(error);
            }
          });
          return execution.then(onFulfilled, onRejected);
        };
      }
      const value = Reflect.get(target, property, target);
      if (typeof value !== 'function') return value;
      return (...args) => {
        const nextOperation = operationName(String(property), metadata.operation);
        const next = Reflect.apply(value, target, args);
        return wrapQueryBuilder(next, rawClient, { ...metadata, operation: nextOperation });
      };
    }
  });
}

export function instrumentSupabaseClient(rawClient) {
  if (!rawClient || rawClient.__sentinelaInstrumented) return rawClient;
  return new Proxy(rawClient, {
    get(target, property) {
      if (property === '__sentinelaInstrumented') return true;
      if (property === 'from') {
        return relation => {
          const table = typeof relation === 'string' && SAFE_TABLE_RE.test(relation) ? relation : 'unknown';
          return wrapQueryBuilder(Reflect.apply(target.from, target, [relation]), target, {
            table,
            operation: null
          });
        };
      }
      if (property === 'rpc') {
        return (name, args, options) => wrapQueryBuilder(
          Reflect.apply(target.rpc, target, [name, args, options]),
          target,
          { table: 'rpc:' + String(name || 'unknown').slice(0, 80), operation: 'rpc' }
        );
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    }
  });
}

export function getSentinelaTraceContext() {
  return requestTrace.getStore() || null;
}

export async function blockSentinelaAnonymousVisitor(rawClient, visitorHash, reason = 'Ataque de alta confianza') {
  if (typeof visitorHash !== 'string' || !/^[a-f0-9]{64}$/i.test(visitorHash)) return false;
  const { data, error } = await rawClient.from('anonymous_visitor_identities')
    .update({
      blocked_at: new Date().toISOString(),
      block_reason: String(reason || 'Ataque detectado por Sentinela').slice(0, 250)
    })
    .eq('visitor_hash', visitorHash.toLowerCase())
    .select('id')
    .maybeSingle();
  if (error) throw error;
  return Boolean(data?.id);
}

export function sentinelaRequestContext(rawClient, visitorSecret = '') {
  return async (req, res, next) => {
    const route = cleanRoute(req.originalUrl || req.path);
    const isDocumentNavigation = req.method === 'GET' &&
      !route.startsWith('/api/') &&
      String(req.headers.accept || '').includes('text/html');
    const correlationAllowed = String(req.headers.dnt || '') !== '1';
    // DNT desactiva la correlación analítica, pero no puede desactivar una
    // sanción de seguridad ya asociada a una cookie firmada válida.
    const signedVisitorToken = verifyVisitorCookie(readCookie(req, ANONYMOUS_COOKIE), visitorSecret);
    const signedVisitorHash = signedVisitorToken ? hashVisitorToken(signedVisitorToken) : null;
    let anonymousIdentity = { hash: correlationAllowed ? signedVisitorHash : null, blocked: false };
    const identityProtectedRequest = route.startsWith('/api/') || isDocumentNavigation;
    if (identityProtectedRequest && signedVisitorHash) {
      try {
        // Verificar la identidad firmada en cada solicitud API/documento, no
        // solo al abrir la página. El bloqueo se comparte entre instancias vía BD.
        const { data, error } = await rawClient.from('anonymous_visitor_identities')
          .select('expires_at,blocked_at')
          .eq('visitor_hash', signedVisitorHash)
          .maybeSingle();
        if (error) throw error;
        if (data?.blocked_at) {
          return res.status(403).json({
            success: false,
            error: 'Acceso bloqueado por el sistema de seguridad.',
            code: 'SENTINELA_ANONYMOUS_SOURCE_BLOCKED',
            blocked: true
          });
        }
        if (!data || !Number.isFinite(Date.parse(data.expires_at)) || Date.parse(data.expires_at) <= Date.now()) {
          if (isDocumentNavigation && correlationAllowed) {
            anonymousIdentity = await resolveAnonymousVisitor(req, res, rawClient, visitorSecret, null, null);
          } else {
            anonymousIdentity = { hash: null, blocked: false };
          }
        }
      } catch (error) {
        console.error('[Sentinela] No se pudo verificar el bloqueo de identidad anónima:', error?.code || 'ANONYMOUS_IDENTITY_CHECK_FAILED');
        return res.status(503).json({
          success: false,
          error: 'No se pudo verificar el control de seguridad. Intenta nuevamente.',
          code: 'SENTINELA_IDENTITY_CHECK_UNAVAILABLE'
        });
      }
    } else if (isDocumentNavigation && correlationAllowed) {
      try {
        anonymousIdentity = await resolveAnonymousVisitor(
          req, res, rawClient, visitorSecret, null, null
        );
      } catch (error) {
        console.error('[Sentinela] Falló la preparación de identidad anónima:', error?.code || 'ANONYMOUS_IDENTITY_ERROR');
        return res.status(503).json({
          success: false,
          error: 'No se pudo preparar la identidad de seguridad. Intenta nuevamente.',
          code: 'SENTINELA_IDENTITY_UNAVAILABLE'
        });
      }
    }
    const headerSession = correlationAllowed ? String(req.headers['x-sentinela-session'] || '') : '';
    const cookieSession = correlationAllowed ? String(req.headers.cookie || '').split(';')
      .map(value => value.trim())
      .find(value => value.startsWith('sentinela_session='))?.slice('sentinela_session='.length) || '' : '';
    const candidateSession = UUID_RE.test(headerSession) ? headerSession : cookieSession;
    const visitorSession = UUID_RE.test(candidateSession)
      ? candidateSession
      : (isDocumentNavigation && correlationAllowed ? randomUUID() : null);
    if (isDocumentNavigation && correlationAllowed && !UUID_RE.test(candidateSession)) {
      // Cookie técnico de correlación, no es una credencial ni concede acceso.
      res.append('Set-Cookie', 'sentinela_session=' + visitorSession + '; Path=/; Max-Age=1800; SameSite=Lax; Secure');
    }
    const clientRequestHeader = correlationAllowed ? String(req.headers['x-sentinela-request'] || '') : '';
    const clientActionHeader = correlationAllowed ? String(req.headers['x-sentinela-action'] || '') : '';
    const context = {
      flowId: randomUUID(),
      clientRequestId: UUID_RE.test(clientRequestHeader) ? clientRequestHeader : null,
      clientActionId: UUID_RE.test(clientActionHeader) ? clientActionHeader : null,
      route,
      method: String(req.method || 'GET').slice(0, 10),
      visitorSession,
      anonymousVisitorHash: anonymousIdentity.hash,
      securityVisitorHash: anonymousIdentity.hash || signedVisitorHash,
      anonymousVisitorBlocked: anonymousIdentity.blocked,
      logClient: rawClient,
      startedAt: Date.now()
    };
    requestTrace.run(context, () => {
      if (isDocumentNavigation) {
        const details = JSON.stringify({
          origin: 'server',
          flowId: context.flowId,
          correlationSession: context.visitorSession,
          anonymousVisitorHash: context.anonymousVisitorHash || null,
          flowStage: 'url_entry',
          flowState: 'processing',
          department: 'web',
          route,
          method: context.method
        });
        Promise.resolve(rawClient.from('security_log').insert({
          timestamp: new Date(context.startedAt).toISOString(),
          ip: null,
          user_agent: null,
          action: 'url_entry',
          type: 'sentinela_navigation',
          severity: 'info',
          details,
          user_id: null,
          blocked: false
        })).then(({ error }) => {
          if (error) console.error('[Sentinela] No se pudo registrar entrada URL:', error.code || 'URL_TRACE_WRITE_FAILED');
        }).catch(error => {
          console.error('[Sentinela] Error registrando entrada URL:', error?.code || 'URL_TRACE_WRITE_FAILED');
        });
        res.once('finish', () => {
          const status = res.statusCode;
          const responseDetails = JSON.stringify({
            origin: 'server',
            flowId: context.flowId,
            correlationSession: context.visitorSession,
          anonymousVisitorHash: context.anonymousVisitorHash || null,
            flowStage: 'document_response',
            flowState: status >= 500 ? 'failed' : status >= 400 ? 'rejected' : 'completed',
            department: 'web',
            route,
            method: context.method,
            httpStatus: status,
            durationMs: Math.max(0, Date.now() - context.startedAt)
          });
          Promise.resolve(rawClient.from('security_log').insert({
            timestamp: new Date().toISOString(),
            ip: null,
            user_agent: null,
            action: 'url_response',
            type: 'sentinela_navigation',
            severity: status >= 500 ? 'high' : status >= 400 ? 'medium' : 'info',
            details: responseDetails,
            user_id: null,
            blocked: false
          })).then(({ error }) => {
            if (error) console.error('[Sentinela] No se pudo registrar respuesta URL:', error.code || 'URL_TRACE_RESPONSE_FAILED');
          }).catch(error => {
            console.error('[Sentinela] Error registrando respuesta URL:', error?.code || 'URL_TRACE_RESPONSE_FAILED');
          });
        });
      }
      next();
    });
  };
}

const ALLOWED_TRACE_DEPARTMENTS = new Set([
  'web', 'identity', 'admin', 'stores', 'products', 'orders',
  'communications', 'plans', 'security', 'server', 'data'
]);
const ALLOWED_TRACE_STATES = new Set(['processing', 'completed', 'rejected', 'failed']);

export async function recordSentinelaStage(input = {}) {
  const context = requestTrace.getStore();
  if (!context?.flowId || !context.logClient || !input || typeof input !== 'object') return false;
  const stage = typeof input.stage === 'string' && /^[a-z][a-z0-9_]{1,60}$/.test(input.stage)
    ? input.stage : null;
  if (!stage) return false;
  const state = ALLOWED_TRACE_STATES.has(input.state) ? input.state : 'completed';
  const department = ALLOWED_TRACE_DEPARTMENTS.has(input.department) ? input.department : 'server';
  const storeId = typeof input.storeId === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(input.storeId) ? input.storeId : null;
  const orderId = Number.isSafeInteger(input.orderId) && input.orderId > 0 ? input.orderId : null;
  const paymentId = Number.isSafeInteger(input.paymentId) && input.paymentId > 0 ? input.paymentId : null;
  const details = JSON.stringify({
    origin: 'server',
    flowId: context.flowId,
    correlationSession: context.visitorSession || null,
    anonymousVisitorHash: context.anonymousVisitorHash || null,
    clientRequestId: context.clientRequestId || null,
    clientActionId: context.clientActionId || null,
    flowStage: stage,
    flowState: state,
    flowTerminal: input.terminal === true || state === 'rejected' || state === 'failed',
    department,
    route: context.route,
    method: context.method,
    store: storeId,
    storeVerified: Boolean(storeId && input.storeVerified === true),
    orderId,
    paymentId,
    table: typeof input.table === 'string' && SAFE_TABLE_RE.test(input.table) ? input.table : null,
    operation: ['select','insert','upsert','update','delete','rpc'].includes(input.operation) ? input.operation : null,
    errorCode: typeof input.errorCode === 'string' && /^[a-zA-Z0-9_]{1,48}$/.test(input.errorCode) ? input.errorCode.toUpperCase() : null
  });
  try {
    const { error } = await context.logClient.from('security_log').insert({
      timestamp: new Date().toISOString(),
      ip: null,
      user_agent: null,
      action: 'flow_stage',
      type: 'sentinela_navigation',
      severity: state === 'failed' ? 'high' : state === 'rejected' ? 'medium' : 'info',
      details,
      user_id: null,
      blocked: false
    });
    if (error) {
      console.error('[Sentinela] No se pudo registrar etapa:', error.code || 'FLOW_STAGE_WRITE_FAILED');
      return false;
    }
    return true;
  } catch (error) {
    console.error('[Sentinela] Error registrando etapa:', error?.code || 'FLOW_STAGE_WRITE_FAILED');
    return false;
  }
}
