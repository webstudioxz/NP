// Sentinela: ingestión y consulta de telemetría anónima.
// No almacena IP, user-agent, datos de clientes, tokens ni contenido de formularios.
import { randomUUID } from 'node:crypto';

const ALLOWED_EVENTS = new Set([
  'page_view', 'category_view', 'product_view', 'product_modal',
  'cart_open', 'order_start', 'order_submitted', 'checkout_error'
]);
const SLUG_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const recentBySession = new Map();

function cleanLabel(value, max = 80) {
  if (typeof value !== 'string') return null;
  const clean = value.normalize('NFKC').replace(/[<>\u0000-\u001F\u007F]/g, '').trim();
  return clean ? clean.slice(0, max) : null;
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
  const previous = recentBySession.get(sessionId) || 0;
  if (now - previous < 650) return { ok: true, ignored: true };
  if (recentBySession.size > 12000) {
    for (const [key, ts] of recentBySession) if (now - ts > 30 * 60 * 1000) recentBySession.delete(key);
    if (recentBySession.size > 12000) return { ok: false, status: 429, error: 'Telemetría temporalmente limitada' };
  }
  recentBySession.set(sessionId, now);

  const store = typeof input.store === 'string' && SLUG_RE.test(input.store) ? input.store : null;
  const category = cleanLabel(input.category, 60);
  const productId = typeof input.productId === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(input.productId)
    ? input.productId : null;
  const route = typeof input.route === 'string' && /^\/[a-zA-Z0-9_/-]{0,100}$/.test(input.route)
    ? input.route : '/';

  const details = JSON.stringify({
    session: sessionId,
    route,
    store,
    category,
    productId,
    event_id: randomUUID()
  });

  const { error } = await supabase.from('security_log').insert({
    timestamp: new Date(now).toISOString(),
    ip: null,
    user_agent: null,
    action: event,
    type: 'sentinela_navigation',
    severity: event === 'checkout_error' ? 'high' : 'info',
    details,
    user_id: sessionId,
    blocked: false
  });
  if (error) {
    recentBySession.delete(sessionId);
    throw error;
  }
  return { ok: true };
}

let supabaseLogCache = { until: 0, status: 'token_required', events: [] };

async function getSupabaseSecurityLogs() {
  const now = Date.now();
  if (supabaseLogCache.until > now) return supabaseLogCache;

  const token = process.env.SUPABASE_ACCESS_TOKEN;
  const projectUrl = process.env.SUPABASE_URL;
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
  const sql = `SELECT id, timestamp, source, severity_text, event_message,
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
        severity_text IN ('ERROR','WARN','WARNING','FATAL','PANIC')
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
    ORDER BY timestamp DESC LIMIT 80`;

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
      const attrs = row.log_attributes || {};
      const severityRaw = String(row.severity_text || row.db_severity || 'INFO').toUpperCase();
      const status = Number(row.status_code || 0);
      const source = String(row.source || 'supabase');
      const path = typeof row.request_path === 'string' ? row.request_path : '';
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
        action: (path || source).slice(0, 120),
        source: maskedSource,
        blocked: status === 401 || status === 403 || severityRaw === 'FATAL',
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

  const [countResult, recentResult, activeResult, threatResult] = await Promise.all([
    supabase.from('security_log').select('id', { count: 'exact', head: true })
      .eq('type', 'sentinela_navigation').gte('timestamp', since24h),
    supabase.from('security_log')
      .select('id,timestamp,action,severity,details,user_id')
      .eq('type', 'sentinela_navigation')
      .gte('timestamp', since24h)
      .order('timestamp', { ascending: false }).limit(250),
    supabase.from('security_log').select('user_id')
      .eq('type', 'sentinela_navigation').gte('timestamp', since5m)
      .limit(1000),
    supabase.from('security_log')
      .select('id,timestamp,action,type,severity,ip,blocked')
      .neq('type', 'sentinela_navigation')
      .gte('timestamp', since24h)
      .in('severity', ['critical', 'high'])
      .order('timestamp', { ascending: false }).limit(80)
  ]);

  if (countResult.error) throw countResult.error;
  if (recentResult.error) throw recentResult.error;
  if (activeResult.error) throw activeResult.error;
  if (threatResult.error) throw threatResult.error;

  const recent = (recentResult.data || []).map(row => {
    const details = parseDetails(row.details);
    return {
      id: row.id,
      timestamp: row.timestamp,
      event: row.action,
      severity: row.severity,
      route: details.route || '/',
      store: details.store || null,
      category: details.category || null,
      productId: details.productId || null,
      session: details.session || row.user_id || null
    };
  });

  const activeSessions = new Set((activeResult.data || []).map(row => row.user_id).filter(Boolean));
  const supabaseLogs = await supabaseLogsPromise;
  const eventCounts = {};
  for (const item of recent) eventCounts[item.event] = (eventCounts[item.event] || 0) + 1;

  return {
    status: 'connected',
    activeUsers: activeSessions.size,
    events24h: countResult.count || 0,
    events: recent.slice(0, 80),
    threats: (threatResult.data || []).map(row => ({
      id: row.id,
      timestamp: row.timestamp,
      type: row.type,
      severity: row.severity,
      action: row.action,
      source: typeof row.ip === 'string' ? (row.ip.includes('.') ? row.ip.split('.').slice(0, 3).join('.') + '.x' : row.ip.slice(0, 12) + '…') : 'unknown',
      blocked: row.blocked === true
    })).concat(supabaseLogs.events.filter(item => item.severity !== 'info')),
    supabaseActivity: supabaseLogs.events.slice(0, 40),
    supabaseLogStatus: supabaseLogs.status,
    eventCounts,
    updatedAt: new Date(now).toISOString()
  };
}
