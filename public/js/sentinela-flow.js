// Sentinela · trazador de ciclo HTTP correlacionado.
(() => {
  'use strict';
  const host = document.getElementById('sentinelFlowTrace');
  const count = document.getElementById('sentinelFlowLiveCount');
  if (!host || window.__sentinelaFlowTraceLoaded) return;
  window.__sentinelaFlowTraceLoaded = true;

  const departmentNames = {
    identity: 'Identidad', admin: 'Administración', store: 'Tiendas',
    products: 'Productos', orders: 'Pedidos', communications: 'Comunicaciones',
    security: 'Seguridad', server: 'Servidor / API'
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
      .filter(item => item && (item.event === 'api_request_started' || item.event === 'api_request'));
    const flows = new Map();
    for (const item of apiEvents) {
      const key = item.flowId || ('event:' + item.id);
      const flow = flows.get(key) || { id:key, start:null, end:null };
      if (item.event === 'api_request_started') flow.start = item;
      else flow.end = item;
      flows.set(key, flow);
    }
    const recent = [...flows.values()].sort((a,b) =>
      (Date.parse(b.end?.timestamp || b.start?.timestamp) || 0) -
      (Date.parse(a.end?.timestamp || a.start?.timestamp) || 0)
    ).slice(0,8);
    const active = recent.filter(flow => flow.start && !flow.end).length;
    if (count) count.textContent = active
      ? active + ' SOLICITUD(ES) EN PROCESO'
      : 'CICLOS REGISTRADOS · SIN SOLICITUD ACTIVA';
    if (!recent.length) {
      host.innerHTML = '<div class="sentinel-flow-empty">No hay ciclos API en la ventana consultada.</div>';
      return;
    }
    host.innerHTML = '<div class="sentinel-flow-list">' + recent.map(flow => {
      const item = flow.end || flow.start;
      const processing = Boolean(flow.start && !flow.end);
      const state = processing ? 'processing' : (flow.end?.flowState || 'completed');
      const department = departmentNames[item.department] || 'Servidor / API';
      const route = safe(item.method || 'HTTP') + ' ' + safe(item.route || '/');
      const identity = flow.end?.identityVerified
        ? safe(flow.end.actorRole || 'Identidad verificada')
        : flow.end ? 'Visitante / identidad no verificada' : 'Verificación pendiente';
      const duration = Number.isFinite(flow.end?.durationMs)
        ? ' · ' + flow.end.durationMs + ' ms' : '';
      const status = flow.end?.httpStatus ? 'HTTP ' + flow.end.httpStatus : 'En curso';
      const stages = [
        {name:'Entrada API',done:true,current:false},
        {name:'Identidad',done:Boolean(flow.end),current:processing},
        {name:department,done:Boolean(flow.end),current:false},
        {name:'Respuesta',done:Boolean(flow.end),current:false}
      ];
      const stageHtml = stages.map((stage,index) => {
        const error = Boolean(flow.end && index === 3 && flow.end.httpStatus >= 400);
        return '<div class="sentinel-flow-step ' +
          (error ? 'is-error' : stage.current ? 'is-current' : stage.done ? 'is-done' : '') +
          '"><b>' + safe(stage.name) + '</b>' +
          (error ? 'Error / rechazo' : stage.current ? 'Procesando' : stage.done ? 'Registrado' : 'Pendiente') +
          '</div>';
      }).join('');
      return '<article class="sentinel-flow-card ' + (processing ? 'is-processing' : 'is-' + safe(state)) + '">' +
        '<div class="sentinel-flow-meta"><strong>' + route + '</strong><span>' + safe(status + duration) + '</span></div>' +
        '<div class="sentinel-flow-meta mt-1"><span>' + safe(identity) + '</span><span>' + safe(formatTime(item.timestamp)) + '</span></div>' +
        '<div class="sentinel-flow-track">' + stageHtml + '</div>' +
        '<div class="sentinel-flow-meta mt-2"><span>Correlación · ' + safe(String(flow.id).slice(0,12)) + '</span><span>' +
        (flow.end?.store ? 'Tienda · ' + safe(flow.end.storeName || flow.end.store) : 'Tienda no atribuida') +
        '</span></div></article>';
    }).join('') + '</div>';
  }

  window.addEventListener('sentinela:flow-update', event => render(event.detail?.events || []));
})();
