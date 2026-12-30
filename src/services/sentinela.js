// Sentinela: ingestión y consulta de telemetría anónima.
// No almacena IP, user-agent, datos de clientes, tokens ni contenido de formularios.
import { randomUUID } from 'node:crypto';
import { getSentinelaTraceContext, blockSentinelaAnonymousVisitor } from './sentinelaTracing.js';
import { SENTINELA_RULE_VERSION } from './sentinelaThreatRules.js';

const ALLOWED_EVENTS = new Set([
  'page_view', 'category_view', 'product_view', 'product_modal',
  'cart_open', 'order_start', 'order_submitted', 'checkout_error',
  'admin_page_view', 'admin_section_view',
  'owner_page_view', 'owner_section_view'
]);
const SLUG_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const recentBySession = new Map();
const storeNameCache = new Map();

function cleanLabel(value, max = 80) {
  if (typeof value !== 'string') return null;
  const clean = value.normalize('NFKC').replace(/[<>\u0000-\u001F\u007F]/g, '').trim();
  return clean ? clean.slice(0, max) : null;
}

export async function recordSentinelaBusinessEvent(supabase, input) {
  const allowed = new Set(['order_created', 'order_replayed']);
  if (!input || !allowed.has(input.event)) return { ok: false };
  const sessionId = typeof input.sessionId === 'string' && UUID_RE.test(input.sessionId) ? input.sessionId : null;
  const actorUserId = typeof input.actorUserId === 'string' && UUID_RE.test(input.actorUserId) ? input.actorUserId : null;
  const storeId = typeof input.storeId === 'string' && SLUG_RE.test(input.storeId) ? input.storeId : null;
  const orderId = typeof input.orderId === 'number' || typeof input.orderId === 'string' ? String(input.orderId).slice(0, 40) : null;
  const orderCode = typeof input.orderCode === 'string' && /^[A-F0-9]{16}$/i.test(input.orderCode) ? input.orderCode.toUpperCase() : null;
  if (!storeId || !orderId) return { ok: false };
  const details = JSON.stringify({ origin: 'server', session: sessionId, store: storeId, storeVerified: true, orderId, orderCode, correlation: sessionId ? 'session_and_order' : 'store_and_order', identityVerified: Boolean(actorUserId), actorUserId, actorRole: actorUserId ? 'customer' : null });
  const { error } = await supabase.from('security_log').insert({ timestamp: new Date().toISOString(), ip: null, user_agent: null, action: input.event, type: 'sentinela_navigation', severity: 'info', details, user_id: sessionId, blocked: false });
  if (error) throw error;
  return { ok: true };
}
export async function recordSentinelaStoreEvent(supabase, input) {
  const allowed = new Set(['store_registration_pending', 'store_approved', 'store_rejected', 'store_deleted']);
  if (!input || !allowed.has(input.event)) return { ok: false };
  const storeId = typeof input.storeId === 'string' && SLUG_RE.test(input.storeId) ? input.storeId : null;
  if (!storeId) return { ok: false };
  const sessionId = typeof input.sessionId === 'string' && UUID_RE.test(input.sessionId) ? input.sessionId : null;
  const actorUserId = typeof input.actorUserId === 'string' && UUID_RE.test(input.actorUserId) ? input.actorUserId : null;
  const storeStatus = input.event === 'store_registration_pending' ? 'pending'
    : input.event === 'store_approved' ? 'active'
      : input.event === 'store_rejected' ? 'rejected' : 'deleted';
  const details = JSON.stringify({
    origin: 'server',
    session: sessionId,
    store: storeId,
    storeName: cleanLabel(input.storeName, 100) || storeId,
    storeVerified: true,
    storeStatus,
    identityVerified: Boolean(actorUserId) || input.actorRole === 'superadmin',
    actorUserId,
    actorRole: input.actorRole === 'superadmin' ? 'superadmin' : 'store_owner',
    correlation: sessionId ? 'session_and_store' : 'store'
  });
  const { error } = await supabase.from('security_log').insert({
    timestamp: new Date().toISOString(),
    ip: null,
    user_agent: null,
    action: input.event,
    type: 'sentinela_navigation',
    severity: 'info',
    details,
    user_id: sessionId,
    blocked: false
  });
  if (error) throw error;
  return { ok: true };
}

export async function recordSentinelaAgentEvent(supabase, input) {
  const allowed = new Set(['agent_registered', 'agent_paused', 'agent_resumed', 'agent_web_chat_enabled', 'agent_web_chat_disabled', 'agent_whatsapp_mode_automatic', 'agent_whatsapp_mode_manual', 'agent_whatsapp_mode_paused']);
  if (!input || !allowed.has(input.event)) return { ok: false };
  const storeId = typeof input.storeId === 'string' && SLUG_RE.test(input.storeId) ? input.storeId : null;
  const agentId = typeof input.agentId === 'string' && UUID_RE.test(input.agentId) ? input.agentId : null;
  const actorUserId = typeof input.actorUserId === 'string' && UUID_RE.test(input.actorUserId) ? input.actorUserId : null;
  if (!storeId || !agentId) return { ok: false };
  const status = input.event === 'agent_registered' ? 'registered'
    : input.event === 'agent_paused' ? 'paused' : 'registered';
  const whatsappMode = input.event === 'agent_whatsapp_mode_automatic' ? 'automatic'
    : input.event === 'agent_whatsapp_mode_manual' ? 'manual'
      : input.event === 'agent_whatsapp_mode_paused' ? 'paused' : null;
  const details = JSON.stringify({
    origin: 'server',
    store: storeId,
    storeName: cleanLabel(input.storeName, 100) || storeId,
    storeVerified: true,
    agentId,
    agentStatus: status,
    identityVerified: Boolean(actorUserId),
    actorUserId,
    actorRole: 'store_owner',
    runtimeEnabled: false,
    whatsappMode,
    whatsappConnected: false,
    correlation: 'store_and_agent'
  });
  const { error } = await supabase.from('security_log').insert({
    timestamp: new Date().toISOString(),
    ip: null,
    user_agent: null,
    action: input.event,
    type: 'sentinela_navigation',
    severity: 'info',
    details,
    user_id: null,
    blocked: false
  });
  if (error) throw error;
  return { ok: true };
}

export async function recordSentinelaAgentConversationEvent(supabase, input) {
  const allowed = new Set(['agent_message_received', 'agent_intent_detected', 'agent_response_generated']);
  if (!input || !allowed.has(input.event)) return { ok: false };
  const storeId = typeof input.storeId === 'string' && SLUG_RE.test(input.storeId) ? input.storeId : null;
  const agentId = typeof input.agentId === 'string' && UUID_RE.test(input.agentId) ? input.agentId : null;
  const conversationId = typeof input.conversationId === 'string' && UUID_RE.test(input.conversationId) ? input.conversationId : null;
  const actorUserId = typeof input.actorUserId === 'string' && UUID_RE.test(input.actorUserId) ? input.actorUserId : null;
  const intent = typeof input.intent === 'string' && /^[a-z_]{1,60}$/.test(input.intent) ? input.intent : null;
  const productId = typeof input.productId === 'string' && /^\d{1,20}$/.test(input.productId) ? input.productId : null;
  if (!storeId || !agentId || !conversationId) return { ok: false };
  const details = JSON.stringify({
    origin: 'server',
    store: storeId,
    storeVerified: true,
    agentId,
    agentStatus: 'registered',
    conversationId,
    intent,
    productId,
    channel: input.channel === 'storefront_web' ? 'storefront_web' : 'internal_test',
    runtimeMode: 'catalog_rules_v1',
    runtimeEnabled: false,
    catalogEngineEnabled: true,
    whatsappCloudEnabled: false,
    identityVerified: Boolean(actorUserId),
    actorUserId,
    actorRole: actorUserId ? 'store_owner' : (input.channel === 'storefront_web' ? 'visitor' : 'unknown'),
    correlation: 'store_agent_conversation'
  });
  const { error } = await supabase.from('security_log').insert({
    timestamp: new Date().toISOString(),
    ip: null,
    user_agent: null,
    action: input.event,
    type: 'sentinela_navigation',
    severity: 'info',
    details,
    user_id: null,
    blocked: false
  });
  if (error) throw error;
  return { ok: true };
}

export async function recordSentinelaEvent(supabase, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, status: 400, error: 'Evento inválido' };
  }
  const event = input.event;
  const sessionId = input.sessionId;
  if (!ALLOWED_EVENTS.has(event) || typeof sessionId !== 'string' || !UUID_RE.test(sessionId)) {
    return { ok: false, status: 400, error: 'Evento o sesión inválidos' };
  }

  const now = Date.now();
  // El límite anterior era por sesión completa y descartaba eventos distintos
  // si ocurrían con menos de 650 ms de separación (p. ej. navegación + acción).
  // La deduplicación se aplica solo a repeticiones idénticas del mismo contexto.
  const routeKey = typeof input.route === 'string' ? input.route.slice(0, 100) : '/';
  const contextKey = [sessionId, event, routeKey, cleanLabel(input.category, 60) || '', String(input.productId || '').slice(0, 40)].join(':');
  const previous = recentBySession.get(contextKey) || 0;
  if (event !== 'checkout_error' && now - previous < 350) return { ok: true, ignored: true };
  if (recentBySession.size > 12000) {
    for (const [key, ts] of recentBySession) if (now - ts > 30 * 60 * 1000) recentBySession.delete(key);
    if (recentBySession.size > 12000) return { ok: false, status: 429, error: 'Telemetría temporalmente limitada' };
  }
  recentBySession.set(contextKey, now);

  const store = typeof input.store === 'string' && SLUG_RE.test(input.store) ? input.store : null;
  let storeName = null;
  if (store) {
    const cachedStore = storeNameCache.get(store);
    if (cachedStore && cachedStore.expiresAt > now) {
      storeName = cachedStore.name;
    } else {
      try {
        const { data: storeRecord } = await supabase.from('stores').select('nombre').eq('id', store).maybeSingle();
        storeName = typeof storeRecord?.nombre === 'string' ? storeRecord.nombre.slice(0, 100) : null;
        if (storeNameCache.size > 1000) {
          for (const [key, value] of storeNameCache) if (value.expiresAt <= now) storeNameCache.delete(key);
          if (storeNameCache.size > 1000) storeNameCache.clear();
        }
        storeNameCache.set(store, { name: storeName, expiresAt: now + 5 * 60 * 1000 });
      } catch { storeName = null; }
    }
  }
  const category = cleanLabel(input.category, 60);
  const productId = typeof input.productId === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(input.productId)
    ? input.productId : null;
  const route = typeof input.route === 'string' && /^\/[a-zA-Z0-9_/-]{0,100}$/.test(input.route)
    ? input.route : '/';

  const errorCode = event === 'checkout_error' && typeof input.errorCode === 'string' && /^[A-Z0-9_]{1,48}$/.test(input.errorCode) ? input.errorCode : null;
  const httpStatus = event === 'checkout_error' && Number.isInteger(input.httpStatus) && input.httpStatus >= 400 && input.httpStatus <= 599 ? input.httpStatus : null;
  const traceContext = getSentinelaTraceContext();
  const details = JSON.stringify({
    flowId: traceContext?.flowId || randomUUID(),
    flowStage: 'browser_navigation',
    flowState: 'completed',
    department: 'web',
    browserEvent: event,
    correlationSession: traceContext?.visitorSession || sessionId,
    origin: 'browser',
    session: sessionId,
    route,
    store,
    storeName,
    storeVerified: Boolean(storeName),
    category,
    productId,
    errorCode,
    httpStatus,
    identityVerified: input.identityVerified === true,
    actorUserId: input.identityVerified === true && typeof input.actorUserId === 'string' && UUID_RE.test(input.actorUserId) ? input.actorUserId : null,
    actorRole: input.identityVerified === true && ['superadmin', 'authenticated_user'].includes(input.actorRole) ? input.actorRole : null,
    event_id: randomUUID()
  });

  const { error } = await supabase.from('security_log').insert({
    timestamp: new Date(now).toISOString(),
    ip: null,
    user_agent: null,
    action: event,
    type: 'sentinela_navigation',
    severity: event === 'checkout_error' ? 'medium' : 'info',
    details,
    user_id: sessionId,
    blocked: false
  });
  if (error) {
    recentBySession.delete(contextKey);
    throw error;
  }
  return { ok: true };
}

import { runtimeConfig } from '../config/runtime.js';

let supabaseLogCache = { until: 0, status: 'token_required', events: [] };

async function getSupabaseSecurityLogs() {
  const now = Date.now();
  if (supabaseLogCache.until > now) return supabaseLogCache;

  const token = runtimeConfig.supabaseAccessToken;
  const projectUrl = runtimeConfig.supabase.url;
  if (!token || !projectUrl) {
    supabaseLogCache = { until: now + 30000, status: 'token_required', events: [] };
    return supabaseLogCache;
  }

  let projectRef;
  try { projectRef = new URL(projectUrl).hostname.split('.')[0]; }
  catch {
    supabaseLogCache = { until: now + 30000, status: 'configuration_error', events: [] };
    return supabaseLogCache;
  }

  const end = new Date(now).toISOString();
  const start = new Date(now - 10 * 60 * 1000).toISOString();
  const sql = `SELECT
      id,
      timestamp,
      source,
      severity_text,
      event_message,
      log_attributes['request.path'] AS request_path,
      log_attributes['request.method'] AS request_method,
      log_attributes['response.status_code'] AS status_code,
      log_attributes['parsed.error_severity'] AS db_severity,
      log_attributes['parsed.sql_state_code'] AS sql_state,
      log_attributes['parsed.connection_from'] AS connection_from
    FROM logs
    WHERE timestamp >= now() - INTERVAL 10 MINUTE
      AND source IN ('edge_logs','postgres_logs','postgrest_logs','auth_logs','auth_audit_logs','storage_logs','pgbouncer_logs')
      AND (
        source = 'edge_logs'
        OR severity_text IN ('ERROR','WARN','WARNING','FATAL','PANIC')
        OR lower(event_message) LIKE '%invalid jwt%'
        OR lower(event_message) LIKE '%invalid login%'
        OR lower(event_message) LIKE '%password authentication failed%'
        OR lower(event_message) LIKE '%permission denied%'
        OR lower(event_message) LIKE '%invalid credentials%'
        OR toInt32OrZero(log_attributes['response.status_code']) IN (401,403,429)
        OR toInt32OrZero(log_attributes['response.status_code']) >= 500
        OR source = 'auth_audit_logs'
        OR (source = 'auth_logs' AND (lower(event_message) LIKE '%login%' OR lower(event_message) LIKE '%sign%'))
        OR (source = 'postgres_logs' AND (lower(event_message) LIKE '%connection authorized%' OR lower(event_message) LIKE '%connection received%' OR lower(event_message) LIKE '%disconnection%'))
      )
    ORDER BY timestamp DESC LIMIT 200`;

  try {
    const params = new URLSearchParams({ sql, iso_timestamp_start: start, iso_timestamp_end: end });
    const response = await fetch('https://api.supabase.com/v1/projects/' + encodeURIComponent(projectRef) + '/analytics/endpoints/logs?' + params.toString(), {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) {
      supabaseLogCache = { until: now + 30000, status: response.status === 401 || response.status === 403 ? 'token_invalid' : 'unavailable', events: [] };
      return supabaseLogCache;
    }
    const payload = await response.json();
    if (payload.error || !Array.isArray(payload.result)) throw new Error('SUPABASE_LOG_QUERY_FAILED');

    const events = payload.result.map(row => {
      const severityRaw = String(row.severity_text || row.db_severity || 'INFO').toUpperCase();
      const status = Number(row.status_code || 0);
      const source = String(row.source || 'supabase');
      const path = typeof row.request_path === 'string' ? row.request_path.slice(0, 180) : '';
      const method = typeof row.request_method === 'string' ? row.request_method.slice(0, 10) : '';
      const requestCount = 1;
      const connection = typeof row.connection_from === 'string' ? row.connection_from : '';
      const maskedSource = connection.includes('.')
        ? connection.split('.').slice(0, 3).join('.') + '.x'
        : source.toUpperCase();
      const severity = ['FATAL','PANIC'].includes(severityRaw) || status >= 500
        ? 'critical'
        : ['ERROR','WARN','WARNING'].includes(severityRaw) || [401,403,429].includes(status)
          ? 'high' : 'info';
      return {
        id: 'db-' + String(row.id || randomUUID()),
        timestamp: row.timestamp,
        type: 'supabase_' + source,
        severity,
        action: (path ? (method ? method + ' ' : '') + path : source).slice(0, 200),
        route: path,
        method: method || null,
        requestCount,
        source: maskedSource,
        blocked: [401,403,429].includes(status) || severityRaw === 'FATAL',
        origin: 'supabase_logs',
        statusCode: status || null,
        sqlState: String(row.sql_state || '').slice(0, 8)
      };
    });

    supabaseLogCache = { until: now + 30000, status: 'connected', events };
    return supabaseLogCache;
  } catch (error) {
    supabaseLogCache = { until: now + 30000, status: 'unavailable', events: [] };
    console.error('[Sentinela] Supabase logs unavailable:', error.code || 'LOGS_API_ERROR');
    return supabaseLogCache;
  }
}

function parseDetails(raw) {
  if (typeof raw !== 'string') return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' ? value : {};
  } catch { return {}; }
}

export async function getSentinelaOverview(supabase) {
  const supabaseLogsPromise = getSupabaseSecurityLogs();
  const now = Date.now();
  const since24h = new Date(now - 24 * 60 * 60 * 1000).toISOString();
  const since5m = new Date(now - 5 * 60 * 1000).toISOString();

  const [countResult, recentResult, activeResult, threatResult, storesResult, accountBansResult, ipBansResult, visitorBansResult,
    outboxPendingResult, outboxProcessingResult, outboxCompletedResult, outboxFailedResult, outboxRecentResult, deliveryRecentResult, workerHeartbeatResult] = await Promise.all([
    supabase.from('security_log').select('id', { count: 'exact', head: true })
      .eq('type', 'sentinela_navigation').gte('timestamp', since24h),
    supabase.from('security_log')
      .select('id,timestamp,action,severity,details,user_id')
      .eq('type', 'sentinela_navigation')
      .gte('timestamp', since24h)
      .order('timestamp', { ascending: false }).limit(250),
    supabase.from('security_log').select('user_id,details,timestamp')
      .eq('type', 'sentinela_navigation').gte('timestamp', since5m)
      .order('timestamp', { ascending: false }).limit(5000),
    supabase.from('security_log')
      .select('id,timestamp,action,type,severity,ip,user_agent,blocked,details,user_id', { count: 'exact' })
      .neq('type', 'sentinela_navigation')
      .gte('timestamp', since24h)
      .or('severity.eq.critical,severity.eq.high,type.eq.rate_limit')
      .order('timestamp', { ascending: false }).limit(80),
    supabase.from('stores').select('id,nombre,created_at,activa,estado_pago', { count: 'exact' }).order('created_at', { ascending: false }).limit(100),
    supabase.from('security_account_bans').select('user_id,reason,detection_types,banned_by,active,revoked_at').eq('active', true),
    supabase.from('security_bans').select('id,ip,reason,banned_at,expires_at,banned_by,active').eq('active', true).gt('expires_at', new Date(now).toISOString()).order('banned_at', { ascending: false }).limit(500),
    supabase.from('anonymous_visitor_identities').select('id,visitor_hash,block_reason,blocked_at,expires_at,last_seen_at', { count: 'exact' }).not('blocked_at', 'is', null).order('blocked_at', { ascending: false }).limit(500),
    supabase.from('communication_outbox').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
    supabase.from('communication_outbox').select('id', { count: 'exact', head: true }).eq('status', 'processing'),
    supabase.from('communication_outbox').select('id', { count: 'exact', head: true }).eq('status', 'completed'),
    supabase.from('communication_outbox').select('id', { count: 'exact', head: true }).eq('status', 'failed'),
    supabase.from('communication_outbox')
      .select('id,store_id,order_id,event_type,status,attempt_count,created_at,updated_at,last_error_code')
      .order('id', { ascending: false }).limit(200),
    supabase.from('communication_deliveries')
      .select('id,outbox_id,store_id,order_id,channel,status,attempt_count,target_count,success_count,failed_count,error_code,created_at,updated_at')
      .order('id', { ascending: false }).limit(300),
    supabase.from('communication_worker_heartbeats')
      .select('worker_id,status,started_at,last_seen_at')
      .eq('status', 'active')
      .gte('last_seen_at', new Date(now - 45000).toISOString())
      .order('last_seen_at', { ascending: false }).limit(1)
  ]);

  if (countResult.error) throw countResult.error;
  if (recentResult.error) throw recentResult.error;
  if (activeResult.error) throw activeResult.error;
  if (threatResult.error) throw threatResult.error;
  if (storesResult.error) throw storesResult.error;
  if (accountBansResult.error) throw accountBansResult.error;
  if (ipBansResult.error) throw ipBansResult.error;
  if (visitorBansResult.error) throw visitorBansResult.error;

  const outboxResults = [outboxPendingResult, outboxProcessingResult, outboxCompletedResult, outboxFailedResult, outboxRecentResult, deliveryRecentResult];
  const outboxError = outboxResults.find(result => result.error)?.error || null;
  const outboxStatuses = outboxError ? null : {
    pending: outboxPendingResult.count || 0,
    processing: outboxProcessingResult.count || 0,
    completed: outboxCompletedResult.count || 0,
    failed: outboxFailedResult.count || 0
  };
  const outboxRecent = outboxError ? [] : (outboxRecentResult.data || []).map(row => ({
    id: row.id,
    storeId: typeof row.store_id === 'string' && SLUG_RE.test(row.store_id) ? row.store_id : null,
    orderId: row.order_id === null || row.order_id === undefined ? null : String(row.order_id).slice(0, 40),
    event: row.event_type === 'order.created' ? row.event_type : 'unknown',
    status: ['pending', 'processing', 'completed', 'failed'].includes(row.status) ? row.status : 'unknown',
    attempts: Number.isInteger(row.attempt_count) ? row.attempt_count : 0,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
    errorCode: typeof row.last_error_code === 'string' ? row.last_error_code.slice(0, 48) : null
  }));
  const deliveries = outboxError ? [] : (deliveryRecentResult.data || []).map(row => ({
    id: row.id,
    outboxId: String(row.outbox_id),
    storeId: typeof row.store_id === 'string' && SLUG_RE.test(row.store_id) ? row.store_id : null,
    orderId: row.order_id === null || row.order_id === undefined ? null : String(row.order_id).slice(0, 40),
    channel: ['owner_push', 'whatsapp_manual', 'whatsapp_cloud'].includes(row.channel) ? row.channel : 'unknown',
    status: ['pending', 'processing', 'sent', 'partial', 'failed', 'skipped', 'prepared', 'opened'].includes(row.status) ? row.status : 'unknown',
    attempts: Number.isInteger(row.attempt_count) ? row.attempt_count : 0,
    targets: Number.isInteger(row.target_count) ? row.target_count : 0,
    delivered: Number.isInteger(row.success_count) ? row.success_count : 0,
    failed: Number.isInteger(row.failed_count) ? row.failed_count : 0,
    errorCode: typeof row.error_code === 'string' ? row.error_code.slice(0, 48) : null,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null
  }));
  const outboxByStore = new Map();
  for (const item of outboxRecent) {
    if (!item.storeId) continue;
    const current = outboxByStore.get(item.storeId) || { recentEvents: 0, pending: 0, processing: 0, completed: 0, failed: 0, lastEventAt: null };
    current.recentEvents++;
    if (Object.hasOwn(current, item.status)) current[item.status]++;
    const stamp = item.updatedAt || item.createdAt;
    if (stamp && (!current.lastEventAt || Date.parse(stamp) > Date.parse(current.lastEventAt))) current.lastEventAt = stamp;
    outboxByStore.set(item.storeId, current);
  }

  const recent = (recentResult.data || []).map(row => {
    const details = parseDetails(row.details);
    return {
      id: row.id,
      timestamp: row.timestamp,
      event: row.action,
      action: row.action,
      type: row.type,
      browserEvent: typeof details.browserEvent === 'string' && ALLOWED_EVENTS.has(details.browserEvent) ? details.browserEvent : null,
      severity: row.severity,
      flowId: typeof details.flowId === 'string' && UUID_RE.test(details.flowId) ? details.flowId : null,
      correlationSession: typeof details.correlationSession === 'string' && UUID_RE.test(details.correlationSession) ? details.correlationSession : (typeof details.session === 'string' && UUID_RE.test(details.session) ? details.session : null),
      table: typeof details.table === 'string' ? details.table.slice(0, 100) : null,
      operation: ['select','insert','upsert','update','delete','rpc'].includes(details.operation) ? details.operation : null,
      dbOutcome: ['success','error'].includes(details.dbOutcome) ? details.dbOutcome : null,
      dbDurationMs: Number.isFinite(details.dbDurationMs) ? Math.max(0, Math.min(details.dbDurationMs, 600000)) : null,
      dbErrorCode: typeof details.dbErrorCode === 'string' ? details.dbErrorCode.slice(0, 48) : null,
      affectedRows: Number.isInteger(details.affectedRows) ? Math.max(0, details.affectedRows) : null,

      flowStage: typeof details.flowStage === 'string' ? details.flowStage.slice(0, 40) : null,
      flowState: ['processing', 'completed', 'rejected', 'failed'].includes(details.flowState) ? details.flowState : null,
      flowTerminal: details.flowTerminal === true,
      department: typeof details.department === 'string' ? details.department.slice(0, 32) : null,
      route: details.route || '/',
      store: typeof details.store === 'string' ? details.store : null,
      storeName: typeof details.storeName === 'string' ? details.storeName.slice(0, 100) : null,
      errorCode: typeof details.errorCode === 'string' ? details.errorCode.slice(0, 48) : null,
      httpStatus: Number.isInteger(details.httpStatus) ? details.httpStatus : null,
      method: typeof details.method === 'string' ? details.method.slice(0, 10) : null,
      durationMs: Number.isFinite(details.durationMs) ? Math.max(0, Math.min(details.durationMs, 600000)) : null,
      requestClass: ['read', 'mutation'].includes(details.requestClass) ? details.requestClass : null,
      limitField: typeof details.limitField === 'string' ? details.limitField.slice(0, 120) : null,
      diagnosis: typeof details.diagnosis === 'string' ? details.diagnosis.slice(0, 180) : null,
      category: typeof details.category === 'string' ? details.category.slice(0, 60) : null,
      productId: typeof details.productId === 'string' ? details.productId.slice(0, 40) : null,
      orderId: details.orderId === undefined || details.orderId === null ? null : String(details.orderId).slice(0, 40),
      orderCode: typeof details.orderCode === 'string' ? details.orderCode.slice(0, 16) : null,
      origin: details.origin === 'server' ? 'server' : 'browser',
      storeVerified: details.storeVerified === true,
      storeStatus: typeof details.storeStatus === 'string' ? details.storeStatus : null,
      agentId: typeof details.agentId === 'string' && UUID_RE.test(details.agentId) ? details.agentId : null,
      agentStatus: typeof details.agentStatus === 'string' ? details.agentStatus : null,
      agentRuntimeEnabled: details.runtimeEnabled === true,
      catalogEngineEnabled: details.catalogEngineEnabled === true,
      whatsappCloudEnabled: details.whatsappCloudEnabled === true,
      conversationId: typeof details.conversationId === 'string' && UUID_RE.test(details.conversationId) ? details.conversationId : null,
      agentIntent: typeof details.intent === 'string' ? details.intent.slice(0, 60) : null,
      agentChannel: ['internal_test', 'storefront_web'].includes(details.channel) ? details.channel : null,
      agentRuntimeMode: typeof details.runtimeMode === 'string' ? details.runtimeMode.slice(0, 40) : null,
      matchedProductId: typeof details.productId === 'string' ? details.productId.slice(0, 40) : null,
      identityVerified: details.identityVerified === true,
      actorUserId: details.identityVerified === true && typeof details.actorUserId === 'string' ? details.actorUserId : null,
      actorRole: typeof details.actorRole === 'string' ? details.actorRole.slice(0, 32) : null,
      identityStatus: typeof details.identityStatus === 'string' ? details.identityStatus.slice(0, 40) : (details.identityVerified === true ? 'verified' : 'visitor_or_anonymous'),
      visitorId: typeof details.visitorId === 'string' ? details.visitorId.slice(0, 12) : null,
      releasedBy: typeof details.releasedBy === 'string' ? details.releasedBy.slice(0, 254) : null,
      releaseReason: typeof details.releaseReason === 'string' ? details.releaseReason.slice(0, 250) : null,
      containmentActor: typeof details.containmentActor === 'string' ? details.containmentActor.slice(0, 254) : null,
      containmentAt: typeof details.containmentAt === 'string' ? details.containmentAt : null,
      session: details.session || (details.identityVerified === true ? null : row.user_id || null)
    };
  });

  // Las operaciones DB heredan la tienda e identidad únicamente desde la
  // respuesta API verificada que comparte el mismo flowId.
  const verifiedContextByFlow = new Map();
  for (const item of recent) {
    if (!item.flowId || (!item.storeVerified && !item.identityVerified)) continue;
    const current = verifiedContextByFlow.get(item.flowId) || {};
    if (item.storeVerified && item.store) {
      current.store = item.store;
      current.storeName = item.storeName || item.store;
      current.storeVerified = true;
    }
    if (item.identityVerified) {
      current.identityVerified = true;
      current.actorUserId = item.actorUserId || null;
      current.actorRole = item.actorRole || null;
    }
    verifiedContextByFlow.set(item.flowId, current);
  }
  for (const item of recent) {
    const verified = item.flowId ? verifiedContextByFlow.get(item.flowId) : null;
    if (!verified) continue;
    if (!item.store && verified.store) {
      item.store = verified.store;
      item.storeName = verified.storeName;
      item.storeVerified = true;
    }
    if (!item.identityVerified && verified.identityVerified) {
      item.identityVerified = true;
      item.actorUserId = verified.actorUserId;
      item.actorRole = verified.actorRole;
      item.identityStatus = 'verified_by_correlated_api_response';
    }
  }

  const activeSessionIds = new Set();
  const activeActorIds = new Set();
  const activeVisitorSessionIds = new Set();
  const activeSessionsByStore = new Map();
  const activeUsersByStore = new Map();
  const activeVisitorsByStore = new Map();
  for (const row of activeResult.data || []) {
    const details = parseDetails(row.details);
    const actorId = details.identityVerified === true && typeof details.actorUserId === 'string' ? details.actorUserId : null;
    const sessionKey = typeof details.session === 'string' ? details.session : (actorId ? 'user:' + actorId : row.user_id);
    if (sessionKey) activeSessionIds.add(String(sessionKey));
    if (actorId) activeActorIds.add(actorId);
    else if (sessionKey && details.identityVerified !== true) activeVisitorSessionIds.add(String(sessionKey));
    const storeId = typeof details.store === 'string' && SLUG_RE.test(details.store) ? details.store : null;
    if (!storeId) continue;
    if (!activeSessionsByStore.has(storeId)) activeSessionsByStore.set(storeId, new Set());
    activeSessionsByStore.get(storeId).add(String(sessionKey || row.user_id));
    if (actorId) {
      if (!activeUsersByStore.has(storeId)) activeUsersByStore.set(storeId, new Set());
      activeUsersByStore.get(storeId).add(actorId);
    } else if (details.identityVerified !== true) {
      // Una sesión central verificada puede no tener actorUserId (superadmin).
      // No debe contabilizarse como visitante anónimo de la tienda.
      if (!activeVisitorsByStore.has(storeId)) activeVisitorsByStore.set(storeId, new Set());
      activeVisitorsByStore.get(storeId).add(String(sessionKey || row.user_id));
    }
  }
  const recentByStore = new Map();
  for (const item of recent) {
    if (!item.store) continue;
    const current = recentByStore.get(item.store) || { recentEvents: 0, lastEvent: null, lastSeen: null, eventCounts: {} };
    current.recentEvents++;
    current.eventCounts[item.event] = (current.eventCounts[item.event] || 0) + 1;
    if (!current.lastSeen || Date.parse(item.timestamp) > Date.parse(current.lastSeen)) {
      current.lastSeen = item.timestamp;
      current.lastEvent = item.event;
    }
    recentByStore.set(item.store, current);
  }
  const supabaseLogs = await supabaseLogsPromise;
  const eventCounts = {};
  for (const item of recent) eventCounts[item.event] = (eventCounts[item.event] || 0) + 1;

  return {
    status: 'connected',
    activeUsers: activeActorIds.size,
    activeSessions: activeSessionIds.size,
    activeVisitors: activeVisitorSessionIds.size,
    events24h: countResult.count || 0,
    ruleVersion: SENTINELA_RULE_VERSION,
    threats24h: threatResult.count || 0,
    threatsTruncated: Number(threatResult.count || 0) > (threatResult.data || []).length,
    storesTotal: storesResult.count || 0,
    storesTruncated: Number(storesResult.count || 0) > (storesResult.data || []).length,
    events: recent.slice(0, 250),
    errors: recent.filter(item =>
      item.event === 'checkout_error' || ['failed', 'rejected'].includes(item.flowState) ||
      (Number.isInteger(item.httpStatus) && item.httpStatus >= 400) ||
      item.dbOutcome === 'error' || Boolean(item.errorCode || item.dbErrorCode)
    ).map(item => ({
      id: item.id,
      timestamp: item.timestamp,
      event: item.event,
      route: item.route,
      method: item.method,
      store: item.store,
      storeName: item.storeName,
      session: item.session,
      flowId: item.flowId,
      flowStage: item.flowStage,
      flowState: item.flowState,
      httpStatus: item.httpStatus,
      errorCode: item.errorCode || item.dbErrorCode || null,
      diagnosis: item.diagnosis || null,
      dbOutcome: item.dbOutcome,
      dbErrorCode: item.dbErrorCode,
      durationMs: item.durationMs,
      identityVerified: item.identityVerified
    })),
    blockedAccounts: (accountBansResult.data || []).map(row => ({
      userId: typeof row.user_id === 'string' ? row.user_id : null,
      reason: typeof row.reason === 'string' ? row.reason.slice(0, 500) : 'Sin motivo registrado',
      detections: Array.isArray(row.detection_types) ? row.detection_types.slice(0, 10) : [],
      bannedBy: typeof row.banned_by === 'string' ? row.banned_by : null,
      active: row.active === true,
      revokedAt: row.revoked_at || null
    })),
    blockedIps: (ipBansResult.data || []).map(row => ({
      id: row.id,
      source: typeof row.ip === 'string' ? (row.ip.includes('.') ? row.ip.split('.').slice(0, 3).join('.') + '.x' : row.ip.slice(0, 12) + '…') : 'unknown',
      reason: typeof row.reason === 'string' ? row.reason.slice(0, 500) : 'Sin motivo registrado',
      bannedAt: row.banned_at || null,
      expiresAt: row.expires_at || null,
      bannedBy: typeof row.banned_by === 'string' ? row.banned_by : null,
      active: row.active === true
    })),
    blockedVisitorsTotal: visitorBansResult.count || 0,
    blockedVisitors: (visitorBansResult.data || []).map(row => ({
      id: typeof row.id === 'string' ? row.id : null,
      visitorId: typeof row.visitor_hash === 'string' && /^[a-f0-9]{64}$/i.test(row.visitor_hash) ? row.visitor_hash.slice(0, 12) : 'unknown',
      reason: typeof row.block_reason === 'string' ? row.block_reason.slice(0, 250) : 'Sin motivo registrado',
      blockedAt: row.blocked_at || null,
      expiresAt: row.expires_at || null,
      lastSeenAt: row.last_seen_at || null
    })),
    stores: (storesResult.data || []).filter(row => typeof row.id === 'string' && SLUG_RE.test(row.id)).map(row => {
      const activity = recentByStore.get(row.id) || { recentEvents: 0, lastEvent: null, lastSeen: null, eventCounts: {} };
      return {
        id: row.id,
        name: typeof row.nombre === 'string' ? row.nombre.slice(0, 100) : row.id,
        createdAt: row.created_at || null,
        status: row.estado_pago === 'cancelado' ? 'rejected' : (row.activa === false ? 'pending' : 'active'),
        activeSessions: activeSessionsByStore.get(row.id)?.size || 0,
        activeUsers: activeUsersByStore.get(row.id)?.size || 0,
        activeVisitors: activeVisitorsByStore.get(row.id)?.size || 0,
        communication: outboxByStore.get(row.id) || { recentEvents: 0, pending: 0, processing: 0, completed: 0, failed: 0, lastEventAt: null },
        ...activity
      };
    }),
    threats: (threatResult.data || []).map(row => {
      const details = parseDetails(row.details);
      return {
        id: row.id,
        timestamp: row.timestamp,
        type: row.type,
        severity: row.severity,
        action: row.action,
        source: typeof row.ip === 'string' ? (row.ip.includes('.') ? row.ip.split('.').slice(0, 3).join('.') + '.x' : row.ip.slice(0, 12) + '…') : 'unknown',
        userAgent: typeof row.user_agent === 'string' ? row.user_agent.slice(0, 500) : null,
        anonymousVisitorId: typeof details.anonymousVisitorHash === 'string' && /^[a-f0-9]{64}$/i.test(details.anonymousVisitorHash)
          ? details.anonymousVisitorHash.slice(0, 12) : null,
        session: details.session || null,
        actorUserId: details.identityVerified === true && typeof details.actorUserId === 'string' ? details.actorUserId : null,
        actorEmail: details.identityVerified === true && typeof details.actorEmail === 'string' ? details.actorEmail.slice(0, 254) : null,
        actorRole: typeof details.actorRole === 'string' ? details.actorRole : null,
        identityVerified: details.identityVerified === true,
        detections: Array.isArray(details.detections) ? details.detections.slice(0, 10) : [],
        fields: Array.isArray(details.fields) ? details.fields.slice(0, 10) : [],
        method: typeof details.method === 'string' ? details.method : null,
        blocked: row.blocked === true,
        requestBlocked: typeof details.requestBlocked === 'boolean' ? details.requestBlocked : (row.blocked === true ? true : null),
        responseStatus: Number.isInteger(details.responseStatus) ? details.responseStatus : null,
        blockScope: typeof details.blockScope === 'string' ? details.blockScope : null,
        ipBanApplied: typeof details.ipBanApplied === 'boolean' ? details.ipBanApplied : null,
        ipBanPersisted: typeof details.ipBanPersisted === 'boolean' ? details.ipBanPersisted : null,
        anonymousVisitorBlockRequired: typeof details.anonymousVisitorBlockRequired === 'boolean' ? details.anonymousVisitorBlockRequired : null,
        anonymousVisitorBlockPersisted: typeof details.anonymousVisitorBlockPersisted === 'boolean' ? details.anonymousVisitorBlockPersisted : null,
        accountSuspended: typeof details.accountSuspended === 'boolean' ? details.accountSuspended : null,
        identityStatus: typeof details.identityStatus === 'string' ? details.identityStatus : null,
        store: details.store && typeof details.store === 'object' ? {
          id: typeof details.store.id === 'string' ? details.store.id : null,
          name: typeof details.store.name === 'string' ? details.store.name.slice(0, 100) : null,
          verified: details.store.verified === true
        } : null,
        limitReason: typeof details.limitReason === 'string' ? details.limitReason : null,
        limitValue: Number.isFinite(details.limitValue) ? details.limitValue : null,
        learningStatus: typeof details.learningStatus === 'string' ? details.learningStatus : null,
        ruleVersion: typeof details.ruleVersion === 'string' ? details.ruleVersion.slice(0, 32) : null,
        containmentActor: typeof details.containmentActor === 'string' ? details.containmentActor.slice(0, 254) : null,
        containmentAt: typeof details.containmentAt === 'string' ? details.containmentAt : null
      };
    }).concat(supabaseLogs.events.filter(item => item.severity !== 'info')),
    supabaseActivity: supabaseLogs.events.slice(0, 200),
    supabaseLogStatus: supabaseLogs.status,
    eventCounts,
    communicationOutbox: {
      status: outboxError ? 'unavailable' : 'connected',
      errorCode: outboxError ? String(outboxError.code || 'OUTBOX_QUERY_FAILED').slice(0, 48) : null,
      worker: workerHeartbeatResult.error
        ? { status: 'unavailable', lastSeenAt: null }
        : workerHeartbeatResult.data?.length
          ? { status: 'online', lastSeenAt: workerHeartbeatResult.data[0].last_seen_at, startedAt: workerHeartbeatResult.data[0].started_at }
          : { status: 'offline', lastSeenAt: null },
      totals: outboxStatuses,
      total: outboxStatuses ? Object.values(outboxStatuses).reduce((sum, value) => sum + value, 0) : null,
      recent: outboxRecent,
      deliveries
    },
    updatedAt: new Date(now).toISOString()
  };
}


export async function releaseSentinelaAnonymousVisitor(supabase, id, actor = 'superadmin', reason = '') {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    return { ok: false, status: 400, error: 'Identificador de visitante no válido.' };
  }
  const normalizedReason = typeof reason === 'string'
    ? reason.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 250) : '';
  if (normalizedReason.length < 8) {
    return { ok: false, status: 400, error: 'Indica un motivo de revisión de al menos 8 caracteres.' };
  }
  const { data: row, error } = await supabase.from('anonymous_visitor_identities')
    .select('id,visitor_hash,block_reason,blocked_at').eq('id', id).maybeSingle();
  if (error) throw error;
  if (!row) return { ok: false, status: 404, error: 'La identidad aislada ya no existe.' };
  if (!row.blocked_at) return { ok: true, alreadyReleased: true, auditPersisted: true };

  const { data: updated, error: updateError } = await supabase.from('anonymous_visitor_identities')
    .update({ blocked_at: null, block_reason: null })
    .eq('id', id).eq('blocked_at', row.blocked_at).select('id').maybeSingle();
  if (updateError) throw updateError;
  if (!updated) return { ok: false, status: 409, error: 'La identidad cambió durante la revisión; vuelve a consultar el panel.' };

  const releasedAt = new Date().toISOString();
  const auditDetails = {
    visitorId: typeof row.visitor_hash === 'string' ? row.visitor_hash.slice(0, 12) : 'unknown',
    previousReason: typeof row.block_reason === 'string' ? row.block_reason.slice(0, 250) : null,
    releaseReason: normalizedReason,
    releasedBy: typeof actor === 'string' && actor.length <= 254 ? actor : 'superadmin',
    releasedAt,
    ruleVersion: SENTINELA_RULE_VERSION
  };
  const { error: auditError } = await supabase.from('security_log').insert({
    timestamp: releasedAt,
    action: 'sentinela_anonymous_identity_released',
    type: 'sentinela_identity_released',
    severity: 'info',
    details: JSON.stringify(auditDetails),
    blocked: false
  });
  if (auditError) {
    console.error('[Sentinela] La identidad fue liberada, pero no se pudo guardar la auditoría:', auditError.code || 'AUDIT_ERROR');
    return { ok: true, released: true, auditPersisted: false };
  }
  return { ok: true, released: true, auditPersisted: true };
}

export async function clearSentinelaHistory(supabase) {
  const now = new Date().toISOString();
  const [accountBansResult, ipBansResult] = await Promise.all([
    supabase.from('security_account_bans').select('evidence_log_id').eq('active', true),
    supabase.from('security_bans').select('ip').eq('active', true).gt('expires_at', now)
  ]);
  if (accountBansResult.error) throw accountBansResult.error;
  if (ipBansResult.error) throw ipBansResult.error;

  const protectedEvidenceIds = new Set((accountBansResult.data || [])
    .map(row => row.evidence_log_id).filter(Boolean).map(String));
  const activeBannedIps = new Set((ipBansResult.data || [])
    .map(row => row.ip).filter(value => typeof value === 'string'));

  const candidates = [];
  const pageSize = 1000;
  const maxRows = 50000;
  for (let offset = 0; offset < maxRows; offset += pageSize) {
    const { data, error } = await supabase.from('security_log')
      .select('id,timestamp,action,type,severity,ip,details')
      .order('timestamp', { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error) throw error;
    const rows = data || [];
    for (const row of rows) {
      const details = parseDetails(row.details);
      const isAttack = row.type !== 'sentinela_navigation' &&
        (row.severity === 'high' || row.severity === 'critical' || row.type === 'rate_limit');
      const isError = row.type === 'sentinela_navigation' && (
        row.action === 'checkout_error' ||
        ['failed', 'rejected'].includes(details.flowState) ||
        (Number.isInteger(details.httpStatus) && details.httpStatus >= 400) ||
        details.dbOutcome === 'error' ||
        Boolean(details.errorCode || details.dbErrorCode)
      );
      if (!isAttack && !isError) continue;
      if (protectedEvidenceIds.has(String(row.id))) continue;
      if (details.accountSuspended === true || details.ipBanPersisted === true || details.anonymousVisitorBlockPersisted === true) continue;
      if (typeof row.ip === 'string' && activeBannedIps.has(row.ip)) continue;
      candidates.push(String(row.id));
    }
    if (rows.length < pageSize) break;
    if (offset + pageSize >= maxRows) {
      throw new Error('HISTORY_LIMIT_EXCEEDED');
    }
  }

  let deleted = 0;
  for (let offset = 0; offset < candidates.length; offset += 100) {
    const batch = candidates.slice(offset, offset + 100);
    const { data, error } = await supabase.from('security_log')
      .delete()
      .in('id', batch)
      .select('id');
    if (error) throw error;
    deleted += (data || []).length;
  }

  const { error: auditError } = await supabase.from('security_log').insert({
    timestamp: new Date().toISOString(),
    ip: null,
    user_agent: null,
    action: 'sentinela_history_purged',
    type: 'sentinela_maintenance',
    severity: 'info',
    details: JSON.stringify({
      origin: 'server',
      deletedRecords: deleted,
      protectedActiveAccountEvidence: protectedEvidenceIds.size,
      protectedActiveIpBlocks: activeBannedIps.size
    }),
    user_id: null,
    blocked: false
  });
  if (auditError) {
    console.error('[Sentinela] Historial limpiado, pero no se pudo guardar el resumen de auditoría:', auditError.code || 'AUDIT_WRITE_FAILED');
  }

  return {
    deleted,
    auditLogged: !auditError,
    preservedAccountEvidence: protectedEvidenceIds.size,
    preservedIpBlocks: activeBannedIps.size
  };
}


const THREAT_EXPLANATIONS = Object.freeze({
  secret_probe: 'Se detectó un intento de consultar variables de entorno, secretos o archivos internos del servidor.',
  unauthorized_mutation: 'Se intentó modificar una ruta que no está autorizada por la política de escritura.',
  sentinela_input_limit: 'La solicitud superó los límites de tamaño o complejidad y fue rechazada.',
  image_payload: 'Se detectó una imagen inválida o un contenido que no cumple la validación de carga.',
  sql_injection: 'Se detectaron patrones compatibles con manipulación de consultas SQL.',
  nosql_injection: 'Se detectaron operadores o estructuras compatibles con inyección NoSQL.',
  xss: 'Se detectó contenido compatible con ejecución de scripts en el navegador.',
  path_traversal: 'Se detectaron intentos de salir de las rutas permitidas del servidor.',
  shell_injection: 'Se detectaron patrones compatibles con ejecución de comandos del sistema.',
  auth_failure: 'El servicio de autenticación registró un rechazo o credenciales inválidas.',
  permission_denied: 'El servidor o la base de datos rechazó una operación por permisos.',
  rate_limit: 'Se alcanzó un límite de solicitudes; puede ser abuso automatizado o tráfico legítimo.'
});

export async function getSentinelaThreatDetails(supabase, id) {
  if ((typeof id !== 'string' && typeof id !== 'number') || !String(id).match(/^[a-zA-Z0-9_-]{1,80}$/)) {
    return { ok: false, status: 400, error: 'Identificador de alerta inválido' };
  }
  const { data: row, error } = await supabase.from('security_log')
    .select('id,timestamp,ip,user_agent,action,type,severity,details,blocked,user_id')
    .eq('id', id).maybeSingle();
  if (error) throw error;
  if (!row || row.type === 'sentinela_navigation' || (!['high', 'critical'].includes(row.severity) && row.type !== 'rate_limit')) {
    return { ok: false, status: 404, error: 'Alerta no disponible para investigación' };
  }
  const details = parseDetails(row.details);
  const anonymousVisitorHash = typeof details.anonymousVisitorHash === 'string' && /^[a-f0-9]{64}$/i.test(details.anonymousVisitorHash)
    ? details.anonymousVisitorHash.toLowerCase() : null;
  const detections = Array.isArray(details.detections)
    ? [...new Set(details.detections.filter(value => typeof value === 'string').slice(0, 10))]
    : [];
  const explanations = detections.map(type => THREAT_EXPLANATIONS[type] || 'Se registró una señal de seguridad que requiere revisión contextual.');
  if (!explanations.length) {
    explanations.push(row.severity === 'critical'
      ? 'El registro fue clasificado como crítico por el subsistema de seguridad. Revisa el origen y el contexto antes de contenerlo.'
      : 'El registro fue clasificado como de gravedad alta por el subsistema de seguridad. La clasificación no demuestra por sí sola una intrusión.');
  }
  return {
    ok: true,
    threat: {
      id: row.id,
      timestamp: row.timestamp,
      type: row.type,
      severity: row.severity,
      action: String(row.action || '').slice(0, 160),
      method: typeof details.method === 'string' ? details.method.slice(0, 12) : null,
      userAgent: typeof row.user_agent === 'string' ? row.user_agent.slice(0, 500) : null,
      anonymousVisitorId: typeof details.anonymousVisitorHash === 'string' && /^[a-f0-9]{64}$/i.test(details.anonymousVisitorHash)
        ? details.anonymousVisitorHash.slice(0, 12) : null,
      session: details.session || null,
      actorUserId: details.identityVerified === true && typeof details.actorUserId === 'string' ? details.actorUserId : null,
      actorEmail: details.identityVerified === true && typeof details.actorEmail === 'string' ? details.actorEmail.slice(0, 254) : null,
      actorRole: typeof details.actorRole === 'string' ? details.actorRole : null,
      identityVerified: details.identityVerified === true,
      detections,
      fields: Array.isArray(details.fields) ? details.fields.filter(v => typeof v === 'string').slice(0, 10) : [],
      explanations,
      blocked: row.blocked === true,
      requestBlocked: typeof details.requestBlocked === 'boolean' ? details.requestBlocked : (row.blocked === true ? true : null),
      responseStatus: Number.isInteger(details.responseStatus) ? details.responseStatus : null,
      blockScope: typeof details.blockScope === 'string' ? details.blockScope : null,
      ipBanApplied: typeof details.ipBanApplied === 'boolean' ? details.ipBanApplied : null,
      ipBanPersisted: typeof details.ipBanPersisted === 'boolean' ? details.ipBanPersisted : null,
      anonymousVisitorBlockRequired: typeof details.anonymousVisitorBlockRequired === 'boolean' ? details.anonymousVisitorBlockRequired : null,
      anonymousVisitorBlockPersisted: typeof details.anonymousVisitorBlockPersisted === 'boolean' ? details.anonymousVisitorBlockPersisted : null,
      accountSuspended: typeof details.accountSuspended === 'boolean' ? details.accountSuspended : null,
      identityStatus: typeof details.identityStatus === 'string' ? details.identityStatus : null,
      store: details.store && typeof details.store === 'object' ? {
        id: typeof details.store.id === 'string' ? details.store.id : null,
        name: typeof details.store.name === 'string' ? details.store.name.slice(0, 100) : null,
        verified: details.store.verified === true
      } : null,
      limitReason: typeof details.limitReason === 'string' ? details.limitReason : null,
      limitValue: Number.isFinite(details.limitValue) ? details.limitValue : null,
      learningStatus: typeof details.learningStatus === 'string' ? details.learningStatus : null,
      ruleVersion: typeof details.ruleVersion === 'string' ? details.ruleVersion.slice(0, 32) : null,
      containmentActor: typeof details.containmentActor === 'string' ? details.containmentActor.slice(0, 254) : null,
      containmentAt: typeof details.containmentAt === 'string' ? details.containmentAt : null,
      // La contención manual aísla una identidad anónima firmada; nunca bloquea una IP compartida.
      canContain: Boolean(!row.user_id && details.identityVerified !== true && anonymousVisitorHash && details.anonymousVisitorBlockPersisted !== true)
    }
  };
}

export async function containSentinelaThreat(supabase, id, actor = 'superadmin') {
  const investigation = await getSentinelaThreatDetails(supabase, id);
  if (!investigation.ok) return investigation;
  const { data: row, error } = await supabase.from('security_log')
    .select('id,severity,details,user_id').eq('id', id).maybeSingle();
  if (error) throw error;
  if (!row || !['high', 'critical'].includes(row.severity)) {
    return { ok: false, status: 409, error: 'La alerta cambió y ya no cumple los criterios de contención' };
  }

  const details = parseDetails(row.details);
  if (row.user_id || details.identityVerified === true) {
    return { ok: false, status: 409, error: 'El actor tiene una cuenta verificada; no se aislará como visitante anónimo.' };
  }
  if (details.anonymousVisitorBlockPersisted === true) {
    return { ok: true, alreadyBlocked: true, visitorBlocked: true };
  }
  const visitorHash = typeof details.anonymousVisitorHash === 'string' && /^[a-f0-9]{64}$/i.test(details.anonymousVisitorHash)
    ? details.anonymousVisitorHash.toLowerCase() : null;
  if (!visitorHash) {
    return {
      ok: false,
      status: 409,
      error: 'No existe una identidad anónima firmada para aislar. La solicitud ya fue rechazada; no se bloqueará una IP compartida.'
    };
  }

  const reason = 'Sentinela: ' + investigation.threat.type + ' · ' + investigation.threat.detections.join(', ').slice(0, 120);
  const applied = await blockSentinelaAnonymousVisitor(supabase, visitorHash, reason);
  if (!applied) {
    return { ok: false, status: 409, error: 'La identidad firmada ya no está disponible; no se aplicó ningún bloqueo global.' };
  }

  const updatedDetails = {
    ...details,
    anonymousVisitorBlockRequired: true,
    anonymousVisitorBlockPersisted: true,
    ipBanApplied: false,
    ipBanPersisted: false,
    blockScope: 'request_and_anonymous_visitor_identity',
    containmentActor: typeof actor === 'string' && actor.length <= 254 ? actor : 'superadmin',
    containmentAt: new Date().toISOString()
  };
  const { error: updateError } = await supabase.from('security_log')
    .update({ details: JSON.stringify(updatedDetails) }).eq('id', id);
  if (updateError) throw updateError;
  return { ok: true, blocked: true, visitorBlocked: true, ipBlocked: false };
}
