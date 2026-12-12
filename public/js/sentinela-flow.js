// Sentinela · trazador de ciclo HTTP correlacionado.
(() => {
  'use strict';
  const host = document.getElementById('sentinelFlowTrace');
  const count = document.getElementById('sentinelFlowLiveCount');
  if (!host || window.__sentinelaFlowTraceLoaded) return;
  window.__sentinelaFlowTraceLoaded = true;

  const departmentNames = {
    identity: 'Identidad', admin: 'Administración', store: 'Tiendas', stores: 'Tiendas',
    products: 'Productos', orders: 'Pedidos', communications: 'Comunicaciones',
    security: 'Seguridad', server: 'Servidor / API', web: 'Entrada web', data: 'Datos', plans: 'Planes'
  };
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
    account_security_verified:'Seguridad de cuenta verificada'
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
        item.event === 'db_operation' || item.event === 'flow_stage' || item.browserEvent
      ));
    const flows = new Map();
    for (const item of apiEvents) {
      const key = item.flowId || ('event:' + item.id);
      const flow = flows.get(key) || { id:key, start:null, end:null, steps:[] };
      flow.steps.push(item);
      if (item.event === 'url_entry' || item.event === 'api_request_started' || item.browserEvent || (!flow.start && !flow.end)) flow.start = item;
      // La respuesta API enriquecida tiene prioridad sobre la etapa genérica.
      // Si solo existe una etapa terminal instrumentada, también cierra el ciclo.
      if (item.event === 'url_response' || item.event === 'api_request') flow.end = item;
      else if (item.event === 'flow_stage' && item.flowTerminal === true && !flow.end) flow.end = item;
      flows.set(key, flow);
    }
    const recent = [...flows.values()].sort((a,b) =>
      (Date.parse(b.end?.timestamp || b.start?.timestamp || b.steps[0]?.timestamp) || 0) -
      (Date.parse(a.end?.timestamp || a.start?.timestamp || a.steps[0]?.timestamp) || 0)
    ).slice(0,10);
    const active = recent.filter(flow => {
      if (flow.end) return false;
      const latest = [...flow.steps].sort((a,b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)).at(-1);
      return Boolean(latest && (
        latest.event === 'api_request_started' || latest.event === 'url_entry' ||
        (latest.event === 'flow_stage' && latest.flowState === 'processing')
      ));
    }).length;
    if (count) count.textContent = active
      ? active + (active === 1 ? ' SOLICITUD EN CURSO' : ' SOLICITUDES EN CURSO')
      : 'CICLOS REGISTRADOS · SIN SOLICITUD ACTIVA';
    if (!recent.length) {
      host.innerHTML = '<div class="sentinel-flow-empty">No hay ciclos API asociados al ámbito seleccionado en la consulta actual.</div>';
      return;
    }
    host.innerHTML = '<div class="sentinel-flow-list">' + recent.map(flow => {
      const item = flow.end || flow.start;
      const latestStep = [...flow.steps].sort((a,b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)).at(-1);
      const processing = Boolean(!flow.end && latestStep && (
        latestStep.event === 'api_request_started' || latestStep.event === 'url_entry' ||
        (latestStep.event === 'flow_stage' && latestStep.flowState === 'processing')
      ));
      const state = processing ? 'processing' : (flow.end?.flowState || 'completed');
      const department = departmentNames[item.department] || (item.event === 'url_entry' || item.event === 'url_response' ? 'Entrada web' : 'Servidor / API');
      const route = safe(item.method || item.browserEvent || item.event || 'HTTP') + ' ' + safe(item.route || '/');
      const identity = flow.end?.identityVerified
        ? safe(flow.end.actorRole || 'Identidad verificada')
        : (flow.end || item.correlationSession) ? 'Visitante / identidad no verificada' : 'Identidad no atribuida';
      const duration = Number.isFinite(flow.end?.durationMs)
        ? ' · ' + flow.end.durationMs + ' ms' : '';
      const status = flow.end?.httpStatus ? 'HTTP ' + flow.end.httpStatus : item.flowState === 'completed' ? 'Evento registrado' : 'En curso';
      const sortedSteps = [...flow.steps].sort((a,b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
      const stageItems = sortedSteps.map(step => {
        if (step.event === 'url_entry') return { name:'Entrada URL', detail:step.route || '/', state:'done' };
        if (step.event === 'url_response') return { name:'Respuesta web', detail:'HTTP ' + (step.httpStatus || '—'), state:(step.httpStatus || 0) >= 400 ? 'error' : 'done' };
        if (step.event === 'api_request_started') return { name:'Entrada API', detail:(step.method || 'HTTP') + ' ' + (step.route || '/'), state:'done' };
        if (step.event === 'api_request') return { name:'Respuesta API', detail:'HTTP ' + (step.httpStatus || '—') + (step.durationMs ? ' · ' + step.durationMs + ' ms' : ''), state:(step.httpStatus || 0) >= 400 ? 'error' : 'done' };
        if (step.event === 'db_operation') return { name:(step.operation || 'query').toUpperCase() + ' · ' + (step.table || 'BD'), detail:(step.dbOutcome === 'error' ? 'Error ' + (step.dbErrorCode || '') : 'Confirmada') + (step.dbDurationMs != null ? ' · ' + step.dbDurationMs + ' ms' : ''), state:step.dbOutcome === 'error' ? 'error' : 'done' };
        if (step.event === 'flow_stage') return { name:stageLabels[step.flowStage] || String(step.flowStage || 'Etapa interna').replaceAll('_',' '), detail:step.flowState === 'rejected' ? 'Rechazada' : step.flowState === 'failed' ? 'Error' : step.flowState === 'processing' ? 'En proceso' : 'Completada', state:step.flowState === 'failed' || step.flowState === 'rejected' ? 'error' : 'done' };
        if (step.browserEvent) return { name:'Navegación · ' + browserEventLabel(step.browserEvent), detail:step.category || step.route || '/', state:'done' };
        return { name:eventLabel(step.event), detail:step.route || '', state:'done' };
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
        '<div class="sentinel-flow-meta mt-2"><span>Correlación · ' + safe(String(flow.id).slice(0,12)) + '</span><span>' +
        (flow.end?.store ? 'Tienda · ' + safe(flow.end.storeName || flow.end.store) : (item.correlationSession ? 'Sesión · ' + safe(String(item.correlationSession).slice(0,12)) : 'Tienda no atribuida')) +
        '</span></div></article>';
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
