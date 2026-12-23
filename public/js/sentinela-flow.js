// Sentinela · trazador de ciclo HTTP correlacionado.
(() => {
  'use strict';
  const host = document.getElementById('sentinelFlowTrace');
  const count = document.getElementById('sentinelFlowLiveCount');
  if (!host || window.__sentinelaFlowTraceLoaded) return;
  window.__sentinelaFlowTraceLoaded = true;

  const browserEventLabels = {
    page_view:'Vista de página', page_load:'Carga de página', click:'Clic',
    submit:'Envío de formulario', input:'Entrada de datos', change:'Cambio de campo',
    visibilitychange:'Cambio de visibilidad', popstate:'Cambio de navegación',
    hashchange:'Cambio de dirección', online:'Conexión restablecida',
    offline:'Conexión perdida', beforeunload:'Salida de página',
    focus:'Campo seleccionado', blur:'Campo deseleccionado',
    scroll:'Desplazamiento', keydown:'Tecla presionada'
  };
  const eventLabels = {
    url_entry:'Entrada web', url_response:'Respuesta web',
    api_request_started:'Solicitud API iniciada', api_request:'Respuesta API',
    db_operation:'Operación de base de datos', flow_stage:'Etapa del proceso',
    page_view:'Vista de página', page_load:'Carga de página',
    order_created:'Pedido creado', order_received:'Pedido recibido',
    auth_success:'Acceso verificado', auth_failed:'Acceso rechazado',
    session_created:'Sesión iniciada', session_destroyed:'Sesión cerrada'
  };
  const browserEventLabel = value => browserEventLabels[String(value || '').toLowerCase()] || 'Actividad de navegación';
  const eventLabel = value => eventLabels[String(value || '').toLowerCase()] || 'Evento técnico registrado';
  const stageLabels = {
    order_received:'Pedido recibido',
    order_payload_validated:'Datos del pedido validados',
    order_store_verified:'Tienda verificada',
    order_products_loaded:'Productos consultados',
    order_totals_calculated:'Total calculado',
    order_insert_started:'Inserción en base de datos',
    order_persisted:'Pedido guardado',
    order_duplicate_verified:'Solicitud duplicada verificada',
    order_replay_response:'Respuesta recuperada',
    order_response_ready:'Respuesta preparada',
    order_processing_failed:'Error al procesar pedido',
    order_invalid_store:'Tienda inválida',
    order_invalid_request_id:'Identificador de solicitud inválido',
    order_invalid_payment_method:'Método de pago inválido',
    order_invalid_currency:'Moneda inválida',
    order_incomplete_payload:'Datos incompletos',
    order_payload_limit_rejected:'Límite de datos rechazado',
    order_store_not_found:'Tienda no encontrada',
    order_store_unavailable:'Tienda no disponible',
    order_store_reservations_only:'Tienda configurada para reservas',
    order_payment_method_not_allowed:'Pago no permitido',
    order_invalid_product_quantity:'Producto o cantidad inválidos',
    order_quantity_limit:'Límite de cantidad alcanzado',
    order_product_store_mismatch:'Producto de otra tienda',
    order_product_unavailable:'Producto no disponible',
    order_invalid_product_price:'Precio inválido',
    order_idempotency_conflict:'Conflicto de solicitud duplicada',
    api_request_received:'Petición API recibida',
    api_response_completed:'Respuesta API correcta',
    api_response_rejected:'Respuesta API rechazada',
    api_response_failed:'Error de respuesta API',
    admin_session_verified:'Sesión administrativa verificada',
    admin_session_rejected:'Sesión administrativa rechazada',
    admin_session_validation_failed:'Error verificando sesión administrativa',
    user_session_missing:'Sesión de usuario ausente',
    user_session_rejected:'Sesión de usuario rechazada',
    user_session_verified:'Sesión de usuario verificada',
    user_session_validation_failed:'Error verificando sesión de usuario',
    account_security_check_failed:'Error comprobando seguridad de cuenta',
    account_access_blocked:'Acceso bloqueado por seguridad',
    account_security_verified:'Seguridad de cuenta verificada',
    payment_ticket_request_received:'Solicitud de ticket recibida',
    payment_configuration_priced:'Configuración y precio validados',
    payment_ticket_persist_started:'Guardando ticket de pago',
    payment_ticket_created:'Ticket de pago creado',
    payment_ticket_generation_failed:'Error creando ticket de pago',
    store_creation_request_received:'Solicitud de creación de tienda',
    payment_ticket_verified_for_store:'Ticket verificado para la tienda',
    store_atomic_creation_started:'Creación atómica de tienda iniciada',
    store_creation_recovered:'Tienda recuperada de forma idempotente',
    store_created_pending_admin_review:'Tienda creada; pendiente de revisión administrativa',
    store_release_requested:'Solicitud de liberación de tienda',
    store_trial_started:'Prueba gratuita de 30 días iniciada',
    store_released:'Tienda liberada; período previo conservado',
    store_release_failed:'Error al liberar tienda',
    store_creation_failed:'Error creando tienda',
    payment_approval_requested:'Solicitud de aprobación recibida',
    payment_approval_transaction_started:'Validando y aprobando pago',
    payment_approved_store_updated:'Pago aprobado y datos de tienda actualizados',
    payment_approval_failed:'Aprobación rechazada o fallida'
  };
  const safe = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
  }[char]));
  const formatTime = value => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Hora no disponible'
      : date.toLocaleTimeString('es-ES',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
  };

  function render(events) {
    const apiEvents = (Array.isArray(events) ? events : [])
      .filter(item => item && (
        item.event === 'url_entry' || item.event === 'url_response' ||
        item.event === 'api_request_started' || item.event === 'api_request' ||
        item.event === 'db_operation' || item.event === 'flow_stage' || item.browserEvent ||
        ['order_created', 'order_replayed', 'store_registration_pending',
          'store_approved', 'store_rejected', 'store_deleted'].includes(item.event)
      ));

    // Agrupa primero por sesión de visitante y conserva cada petición como
    // subrecorrido independiente. Así no se mezclan sus respuestas ni sus errores.
    const sessions = new Map();
    for (const item of apiEvents) {
      const sessionKey = item.correlationSession || item.session || item.flowId || ('event:' + item.id);
      let session = sessions.get(sessionKey);
      if (!session) {
        session = { id: sessionKey, lastSeen: 0, flows: new Map() };
        sessions.set(sessionKey, session);
      }
      const timestamp = Date.parse(item.timestamp) || 0;
      session.lastSeen = Math.max(session.lastSeen, timestamp);

      const flowKey = item.flowId || ('event:' + item.id);
      const flow = session.flows.get(flowKey) || { id:flowKey, start:null, end:null, steps:[] };
      flow.steps.push(item);
      if (item.event === 'url_entry' || item.event === 'api_request_started' || item.browserEvent || (!flow.start && !flow.end)) flow.start = item;
      if (item.event === 'url_response' || item.event === 'api_request') flow.end = item;
      else if (item.event === 'flow_stage' && item.flowTerminal === true && !flow.end) flow.end = item;
      session.flows.set(flowKey, flow);
    }

    const recentSessions = [...sessions.values()]
      .sort((a,b) => b.lastSeen - a.lastSeen)
      .slice(0,10);

    const isProcessing = flow => {
      if (flow.end) return false;
      const latest = [...flow.steps].sort((a,b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)).at(-1);
      return Boolean(latest && (
        latest.event === 'api_request_started' || latest.event === 'url_entry' ||
        (latest.event === 'flow_stage' && latest.flowState === 'processing')
      ));
    };
    const active = recentSessions.reduce((total, session) =>
      total + [...session.flows.values()].filter(isProcessing).length, 0);

    if (count) count.textContent = active
      ? active + (active === 1 ? ' SOLICITUD EN CURSO' : ' SOLICITUDES EN CURSO')
      : recentSessions.length + (recentSessions.length === 1 ? ' SESIÓN · SIN SOLICITUD ACTIVA' : ' SESIONES · SIN SOLICITUD ACTIVA');

    if (!recentSessions.length) {
      host.innerHTML = '<div class="sentinel-flow-empty">No hay recorridos asociados al ámbito seleccionado en la consulta actual.</div>';
      return;
    }

    function renderFlowCard(flow) {
      const item = flow.end || flow.start || flow.steps[0];
      const sortedSteps = [...flow.steps].sort((a,b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
      const processing = isProcessing(flow);
      const state = processing ? 'processing' : (flow.end?.flowState || 'completed');
      const route = safe(item.method || item.browserEvent || item.event || 'HTTP') + ' ' + safe(item.route || '/');
      const identity = flow.end?.identityVerified
        ? safe(flow.end.actorRole || 'Identidad verificada')
        : (flow.end || item.correlationSession) ? 'Visitante / identidad no verificada' : 'Identidad no atribuida';
      const duration = Number.isFinite(flow.end?.durationMs)
        ? ' · ' + flow.end.durationMs + ' ms' : '';
      const status = flow.end?.httpStatus
        ? 'HTTP ' + flow.end.httpStatus
        : (flow.end ? (flow.end.flowState === 'failed' ? 'Error' : flow.end.flowState === 'rejected' ? 'Rechazada' : 'Completada') : 'En curso');

      const stageItems = sortedSteps.map(step => {
        if (step.event === 'url_entry') return { name:'Entrada URL', detail:step.route || '/', state:'done' };
        if (step.event === 'url_response') return { name:'Respuesta web', detail:'HTTP ' + (step.httpStatus || '—'), state:(step.httpStatus || 0) >= 400 ? 'error' : 'done' };
        if (step.event === 'api_request_started') return { name:'Entrada API', detail:(step.method || 'HTTP') + ' ' + (step.route || '/'), state:'done' };
        if (step.event === 'api_request') return { name:'Respuesta API', detail:'HTTP ' + (step.httpStatus || '—') + (step.durationMs ? ' · ' + step.durationMs + ' ms' : ''), state:(step.httpStatus || 0) >= 400 ? 'error' : 'done' };
        if (step.event === 'db_operation') return { name:(step.operation || 'query').toUpperCase() + ' · ' + (step.table || 'BD'), detail:(step.dbOutcome === 'error' ? 'Error ' + (step.dbErrorCode || '') : 'Confirmada') + (step.dbDurationMs != null ? ' · ' + step.dbDurationMs + ' ms' : ''), state:step.dbOutcome === 'error' ? 'error' : 'done' };
        if (step.event === 'flow_stage') return { name:stageLabels[step.flowStage] || String(step.flowStage || 'Etapa interna').replaceAll('_',' '), detail:step.flowState === 'rejected' ? 'Rechazada' : step.flowState === 'failed' ? 'Error' : step.flowState === 'processing' ? 'En proceso' : 'Completada', state:step.flowState === 'failed' || step.flowState === 'rejected' ? 'error' : 'done' };
        if (step.browserEvent) return { name:'Navegación · ' + browserEventLabel(step.browserEvent), detail:step.category || step.route || '/', state:'done' };
        const labels = {
          order_created:'Pedido creado', order_replayed:'Pedido recuperado',
          store_registration_pending:'Tienda creada · pendiente de revisión',
          store_approved:'Tienda aprobada', store_rejected:'Tienda rechazada',
          store_deleted:'Tienda eliminada'
        };
        return { name:labels[step.event] || eventLabel(step.event), detail:step.route || step.store || '', state:'done' };
      });
      const stageHtml = stageItems.map((stage,index) => {
        const isLast = index === stageItems.length - 1;
        const isCurrent = processing && isLast;
        return '<div class="sentinel-flow-step ' +
          (stage.state === 'error' ? 'is-error' : isCurrent ? 'is-current' : 'is-done') +
          '"><b>' + safe(stage.name) + '</b>' + safe(stage.detail) +
          (isCurrent ? '<span class="sentinel-flow-pulse"> · En curso</span>' : '') +
          '</div>';
      }).join('');

      return '<article class="sentinel-flow-card ' + (processing ? 'is-processing' : 'is-' + safe(state)) + '">' +
        '<div class="sentinel-flow-meta"><strong>' + route + '</strong><span>' + safe(status + duration) + '</span></div>' +
        '<div class="sentinel-flow-meta mt-1"><span>' + safe(identity) + '</span><span>' + safe(formatTime(item.timestamp)) + '</span></div>' +
        '<div class="sentinel-flow-track">' + stageHtml + '</div>' +
        '<div class="sentinel-flow-meta mt-2"><span>Petición · ' + safe(String(flow.id).slice(0,12)) + '</span><span>' +
        (flow.end?.store ? 'Tienda · ' + safe(flow.end.storeName || flow.end.store) : (item.correlationSession ? 'Sesión · ' + safe(String(item.correlationSession).slice(0,12)) : 'Tienda no atribuida')) +
        '</span></div></article>';
    }

    host.innerHTML = '<div class="sentinel-session-list">' + recentSessions.map(session => {
      const flows = [...session.flows.values()].sort((a,b) => {
        const at = Date.parse(b.end?.timestamp || b.start?.timestamp || b.steps.at(-1)?.timestamp) || 0;
        const bt = Date.parse(a.end?.timestamp || a.start?.timestamp || a.steps.at(-1)?.timestamp) || 0;
        return at - bt;
      });
      const activeCount = flows.filter(isProcessing).length;
      return '<section class="sentinel-session-group">' +
        '<div class="sentinel-flow-meta sentinel-session-heading"><strong>Sesión · ' + safe(String(session.id).slice(0,16)) +
        '</strong><span>' + flows.length + ' recorridos · ' + (activeCount ? activeCount + ' en curso' : 'sin actividad pendiente') +
        ' · ' + safe(formatTime(new Date(session.lastSeen).toISOString())) + '</span></div>' +
        '<div class="sentinel-flow-list">' + flows.map(renderFlowCard).join('') + '</div></section>';
    }).join('') + '</div>';
  }

  let latestEvents = [];
  let selectedStore = null;
  let selectedSystem = null;
  let selectedSession = null;
  const systemPatterns = {
    web:/page_view|owner_page_view|admin_page_view|browser|navegador|url/i,
    frontend:/frontend|html|css|javascript|client|page_view|category_view|product_view|product_modal|cart_open|order_start|order_submitted/i,
    customer:/page_view|category_view|product_view|product_modal|cart_open|order_start|order_submitted|checkout_error/i,
    google:/google|oauth|login|signin|sign_in|auth/i,
    staff:/staff|personal|employee|empleado|team/i,
    admin:/admin|superadmin|central|administracion|panel/i,
    plans:/plan|subscription|suscripcion|register|registro|payment|pago/i,
    store:/store|tienda|page_view|home/i,
    products:/category|categor|product|producto|cart|carrito/i,
    orders:/order|pedido|checkout|purchase|compra/i,
    communications:/communication|comunicacion|outbox|order/i,
    agents:/agent_|agente/i,
    server:/api|server|servidor|request|route|checkout_error/i,
    supabase:/supabase|postgres|postgrest|storage|database|db/i,
    approvals:/approval|aprob|pending|store_registration_pending|store_approved|store_rejected|store_deleted/i,
    security:/threat|attack|security|seguridad|blocked|bloqueo|abuse/i
  };
  function scopedEvents() {
    if (selectedSession) {
      // La sesión se filtra junto con su tienda para evitar colisiones entre tenants.
      const belongsToSelectedStore = item =>
        !selectedStore || String(item.store || item.storeId || '') === selectedStore;
      const matchingSession = item =>
        belongsToSelectedStore(item) &&
        String(item.session || item.correlationSession || '') === selectedSession;
      const sessionFlows = new Set(latestEvents
        .filter(matchingSession)
        .map(item => item.flowId)
        .filter(Boolean));
      return latestEvents.filter(item =>
        matchingSession(item) ||
        (belongsToSelectedStore(item) && Boolean(item.flowId && sessionFlows.has(item.flowId)))
      );
    }
    if (selectedStore) {
      // La tienda se atribuye solo con un identificador explícito y exacto.
      const storeFlows = new Set(latestEvents
        .filter(item => String(item.store || item.storeId || '') === selectedStore)
        .map(item => item.flowId)
        .filter(Boolean));
      return latestEvents.filter(item =>
        String(item.store || item.storeId || '') === selectedStore ||
        Boolean(item.flowId && storeFlows.has(item.flowId))
      );
    }
    return latestEvents.filter(item => {
      if (!selectedSystem || selectedSystem === 'global') return true;
      if (selectedSystem === 'customer') return Boolean(item.session || item.correlationSession);
      if (selectedSystem === 'store') return Boolean(item.store || item.storeId);
      const pattern = systemPatterns[selectedSystem];
      const value = [item.event,item.route,item.errorCode,item.department].filter(Boolean).join(' ');
      return Boolean(pattern && pattern.test(value));
    });
  }
  function renderCurrentScope() {
    const events = scopedEvents();
    render(events);
    if (count && !events.length && (selectedStore || selectedSystem || selectedSession)) {
      count.textContent = 'SIN CICLOS EN ESTE ÁMBITO';
    }
  }
  window.addEventListener('sentinela:system-select', event => {
    selectedSystem = event.detail?.systemId || null;
    selectedStore = null;
    selectedSession = null;
    renderCurrentScope();
  });
  window.addEventListener('sentinela:store-select', event => {
    selectedStore = event.detail?.storeId || null;
    selectedSystem = null;
    selectedSession = null;
    renderCurrentScope();
  });
  window.addEventListener('sentinela:session-select', event => {
    const session = event.detail?.session || {};
    selectedSession = session.sessionId || event.detail?.sessionId || null;
    selectedStore = session.store || null;
    selectedSystem = null;
    renderCurrentScope();
  });

  window.addEventListener('sentinela:flow-update', event => {
    latestEvents = Array.isArray(event.detail?.events) ? event.detail.events : [];
    renderCurrentScope();
  });
})();
