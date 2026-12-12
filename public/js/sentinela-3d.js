// Centinela — renderizador 3D WebGL con telemetría real.
// Los nodos representan sistemas existentes; solo eventos recibidos generan impulsos.
(() => {
  'use strict';
  if (window.Sentinela3D) return;
  const canvas = document.getElementById('sentinelNeuralCanvas');
  if (!canvas) return;

  const gl = canvas.getContext('webgl', {
    alpha: true, antialias: true, depth: true, powerPreference: 'low-power'
  });
  if (!gl) {
    const ctx = canvas.getContext('2d');
    const host = canvas.parentElement;
    if (host) host.setAttribute('data-renderer-status', ctx ? 'canvas-2d-fallback' : 'renderer-unavailable');
    if (ctx) {
      const nodes = [
        { id:'web', label:'URL / NAVEGADOR', x:0, y:0 },
        { id:'frontend', label:'FRONTEND', x:1, y:0 },
        { id:'api', label:'API / RUTAS', x:2, y:0 },
        { id:'server', label:'SERVIDOR', x:3, y:0 },
        { id:'validation', label:'VALIDACIONES', x:4, y:0 },
        { id:'supabase', label:'SUPABASE / DATOS', x:4, y:1 },
        { id:'response', label:'RESPUESTA HTTP', x:2, y:1 },
        { id:'store', label:'TIENDAS', x:0, y:1 },
        { id:'products', label:'PRODUCTOS', x:1, y:2 },
        { id:'orders', label:'PEDIDOS', x:2, y:2 },
        { id:'communications', label:'COMUNICACIONES', x:3, y:2 },
        { id:'security', label:'SEGURIDAD', x:4, y:2 }
      ];
      const edges = [['web','frontend'],['frontend','api'],['api','server'],['server','validation'],['validation','supabase'],['supabase','response'],['response','frontend'],['server','store'],['store','products'],['products','orders'],['orders','communications'],['server','security']];
      let selected = null, frame = 0, width = 0, height = 0, dpr = 1;
      const positions = new Map();
      function draw() {
        const rect = canvas.getBoundingClientRect();
        if (!rect.width || !rect.height) { frame = requestAnimationFrame(draw); return; }
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = Math.round(rect.width * dpr), h = Math.round(rect.height * dpr);
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        width = rect.width; height = rect.height;
        ctx.setTransform(dpr,0,0,dpr,0,0);
        ctx.clearRect(0,0,width,height);
        const mobile = width < 620;
        const cols = mobile ? 3 : 4;
        const rows = Math.ceil(nodes.length / cols);
        const padX = mobile ? 36 : 64, padY = 48;
        const cellW = (width - padX * 2) / Math.max(1, cols - 1);
        const cellH = (height - padY * 2) / Math.max(1, rows - 1);
        positions.clear();
        nodes.forEach((node,index) => {
          const col = mobile ? index % cols : node.x;
          const row = mobile ? Math.floor(index / cols) : node.y;
          positions.set(node.id,{x:padX+col*cellW,y:padY+row*cellH});
        });
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = 'rgba(76,190,224,.55)';
        edges.forEach(([from,to]) => {
          const p=positions.get(from),q=positions.get(to);
          if(!p||!q)return;
          ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(q.x,q.y);ctx.stroke();
        });
        nodes.forEach(node => {
          const p=positions.get(node.id),active=selected===node.id;
          ctx.beginPath();ctx.arc(p.x,p.y,active?8:6,0,Math.PI*2);
          ctx.fillStyle=active?'#37E7C0':'#49BFEA';ctx.fill();
          ctx.strokeStyle=active?'#E0FFF8':'rgba(168,229,255,.8)';ctx.lineWidth=active?2.5:1;ctx.stroke();
          ctx.font='700 '+(mobile?'9':'11')+'px Inter,Arial,sans-serif';
          ctx.textAlign='center';ctx.textBaseline='top';ctx.fillStyle=active?'#FFFFFF':'#D9F2FF';
          ctx.fillText(node.label,p.x,p.y+12,Math.max(70,cellW-8));
        });
        frame=requestAnimationFrame(draw);
      }
      const resize = () => { if(frame)cancelAnimationFrame(frame);frame=requestAnimationFrame(draw); };
      canvas.addEventListener('click',event=>{
        const rect=canvas.getBoundingClientRect(),x=event.clientX-rect.left,y=event.clientY-rect.top;
        let best=null,distance=Infinity;
        for(const node of nodes){const p=positions.get(node.id);if(!p)continue;const d=Math.hypot(x-p.x,y-p.y);if(d<22&&d<distance){best=node;distance=d;}}
        if(best){selected=best.id;window.dispatchEvent(new CustomEvent('sentinela:system-select',{detail:{systemId:best.id,system:best.label}}));}
      });
      window.addEventListener('resize',resize,{passive:true});
      window.addEventListener('orientationchange',resize,{passive:true});
      if('ResizeObserver'in window){const observer=new ResizeObserver(resize);observer.observe(host);}
      resize();
      window.Sentinela3D={selectGlobal(){selected=null;return true;},selectSystem(id){if(!nodes.some(n=>n.id===id))return false;selected=id;return true;},selectStore(){return false;},selectSession(){return false;},update(){},reset(){selected=null;},refreshLayout:resize,renderer:'canvas-2d-fallback'};
    } else {
      const notice = document.createElement('div');
      notice.className = 'sentinel-renderer-error';
      notice.textContent = 'No se pudo iniciar el mapa visual en este navegador.';
      host?.appendChild(notice);
    }
    return;
  }

  // Arquitectura por capas: cada nodo identifica un componente o etapa del sistema.
  const systems = [
    // Hemisferio izquierdo: navegación y operación comercial.
    {id:'web',label:'URL / NAVEGADOR',x:-3,y:2.2,z:.12,color:[.32,.82,.96],keys:/url|browser|navegador|web/i},
    {id:'frontend',label:'FRONTEND',x:-1.5,y:2.2,z:.12,color:[.32,.82,.96],keys:/frontend|html|css|javascript|client/i},
    {id:'api',label:'API / RUTAS',x:0,y:2.2,z:.12,color:[.32,.82,.96],keys:/api|endpoint|request|route/i},
    {id:'customer',label:'SESIONES',x:-2.05,y:1.05,z:.18,color:[.30,.86,.78],keys:/customer|cliente|session|sesion/i},
    {id:'google',label:'ACCESO GOOGLE',x:-1.12,y:2.48,z:.08,color:[.55,.78,1],keys:/google|oauth|login|auth|sign.?in/i},
    {id:'staff',label:'PERSONAL',x:-.92,y:1.38,z:.12,color:[.55,.78,1],keys:/staff|personal|employee|empleado|team/i},
    // Hemisferio derecho: gobierno, datos, inspección y contención.
    {id:'admin',label:'ADMIN CENTRAL',x:1.18,y:1.42,z:.18,color:[.55,.78,1],keys:/admin|superadmin|administracion|panel/i},
    {id:'agents',label:'AGENTES POR TIENDA',x:3.18,y:.48,z:.18,color:[.68,.55,.98],keys:/agent_|agente|chat|conversation|whatsapp/i},
    {id:'plans',label:'PLANES',x:2.05,y:2.42,z:.08,color:[.55,.78,1],keys:/plan|planes|register|registro|subscription|suscripcion/i},
    {id:'store',label:'TIENDAS',x:-2.05,y:-.48,z:.24,color:[.30,.86,.78],keys:/store|tienda|page_view|home/i},
    {id:'products',label:'PRODUCTOS',x:-3.12,y:-1.62,z:.12,color:[.30,.86,.78],keys:/category|categor|product|producto|cart|carrito|form/i},
    {id:'orders',label:'PEDIDOS',x:-1.95,y:-2.48,z:.22,color:[.96,.75,.39],keys:/order|pedido|checkout|purchase|compra/i},
    {id:'communications',label:'COMUNICACIONES',x:3.12,y:-1.72,z:.18,color:[.32,.82,.96],keys:/outbox|communication|comunicacion|orchestrator|distribution/i},
    {id:'server',label:'SERVIDOR',x:1.5,y:2.2,z:.16,color:[.96,.75,.39],keys:/server|servidor/i},
    {id:'validation',label:'VALIDACIONES',x:3,y:2.2,z:.16,color:[1,.68,.36],keys:/validation|validacion|middleware|authorization|autorizacion/i},
    {id:'supabase',label:'SUPABASE · BASE DE DATOS',x:1.5,y:.85,z:.18,color:[.68,.55,.98],layer:'datos',keys:/supabase|postgres|postgrest|storage|database|db/i},
    {id:'response',label:'RESPUESTA HTTP',x:0,y:.85,z:.16,color:[.32,.82,.96],keys:/response|respuesta|http.?response/i},
    {id:'approvals',label:'APROBACIONES',x:2.02,y:-2.48,z:.22,color:[.96,.75,.39],keys:/approv|aprob|pending/i},
    {id:'security',label:'SEGURIDAD',x:.12,y:-2.82,z:.38,color:[1,.28,.40],keys:/threat|attack|security|seguridad|blocked|bloqueo|sentinela|abuse/i}
  ];
  // La topología base es arquitectura definida; los pulsos dependen de telemetría recibida.
  const flowEdges = [
    ['web','frontend'],['frontend','api'],['api','server'],['server','validation'],['validation','supabase'],['supabase','response'],['response','frontend'],
    ['server','customer'],['customer','google'],['server','staff'],['server','admin'],['admin','plans'],
    ['server','store'],['server','agents'],['agents','communications'],['store','products'],['products','orders'],['orders','communications'],
    ['communications','server'],['server','approvals'],['server','security'],['core','server'],['core','api'],['core','supabase']
  ];
  // Estilos por dominio: las rutas son arquitectura conocida; solo los pulsos indican eventos reales.
  function connectionStyle(from,to){
    if(from==='security'||to==='security')return {color:[1,.28,.40],alpha:.58,width:1.65};
    if(to==='supabase'||from==='supabase')return {color:[.72,.58,1],alpha:.52,width:1.55};
    if(from==='communications'&&to==='server')return {color:[.34,.68,1],alpha:.48,width:1.45};
    if(from==='admin'||to==='admin'||from==='plans'||to==='plans'||from==='approvals'||to==='approvals'||from==='staff'||to==='staff')
      return {color:[1,.72,.36],alpha:.43,width:1.3};
    if(from==='store'||to==='store'||from==='products'||to==='products'||from==='orders'||to==='orders')
      return {color:[.30,.92,.78],alpha:.48,width:1.4};
    return {color:[.28,.68,.82],alpha:.38,width:1.15};
  }
  const dynamicStores = new Map();
  const dynamicTables = new Map();
  const dynamicUsers = new Map();
  const sessionSlotsByStore = new Map();
  const byId = id => systems.find(s => s.id === id);
  const core = {x:0,y:-.65,z:.12};
  const desktopPositions={web:[-3,2.2],frontend:[-1.5,2.2],api:[0,2.2],server:[1.5,2.2],validation:[3,2.2],response:[0,.85],supabase:[1.5,.85],customer:[-3,.85],google:[-1.5,.85],staff:[3,.85],admin:[-3,-.5],agents:[-1.5,-.5],plans:[0,-.5],store:[1.5,-.5],products:[-3,-1.85],orders:[-1.5,-1.85],communications:[0,-1.85],approvals:[1.5,-1.85],security:[3,-1.85]};
  for(const node of systems){const pos=desktopPositions[node.id];if(pos){node.x=pos[0];node.y=pos[1];node.z=.12;}}
  const mobileOrder=['web','frontend','api','server','validation','supabase','response','customer','google','staff','admin','agents','plans','store','products','orders','communications','approvals','security'];
  const mobileGridSlots=Array.from({length:21},(_,index)=>index).filter(index=>index!==10);
  const eventsToSystem = value => {
    const raw = String(value || '');
    const node = systems.find(s => s.keys && s.keys.test(raw));
    return node ? node.id : null;
  };
  function stableHash(value) {
    let hash = 2166136261;
    for (const char of String(value)) { hash ^= char.charCodeAt(0); hash = Math.imul(hash, 16777619); }
    return hash >>> 0;
  }
  function ensureStoreNode(slug, name, status) {
    const id = 'store:' + slug;
    let node = byId(id);
    const resolvedStatus = status || node?.status || 'active';
    const color = resolvedStatus === 'pending' ? [.96,.75,.39]
      : (resolvedStatus === 'rejected' || resolvedStatus === 'deleted') ? [.62,.65,.70] : [.30,.86,.78];
    if (node) {
      if (name) node.label = String(name).slice(0, 28);
      node.status = resolvedStatus;
      node.color = color;
      return node;
    }
    // La posición depende del identificador de la tienda, no del orden de llegada.
    // Así no cambia al recargar ni cuando la telemetría llega antes que el catálogo.
    const storeHash = stableHash(slug);
    const angle = (storeHash / 4294967296) * Math.PI * 2;
    const lane = (storeHash >>> 8) % 3;
    const radialOffset = ((storeHash >>> 16) % 12) * .012;
    const radius = 3.12 + lane * .43 + radialOffset;
    node = {
      id, label: String(name || slug).slice(0, 24),
      x: Math.cos(angle) * radius,
      y: Math.sin(angle) * radius * .72,
      z: .48 + lane * .07,
      color, kind: 'store', status: resolvedStatus, storeIndex: storeHash
    };
    systems.push(node);
    dynamicStores.set(slug, node);
    flowEdges.push(['store', id], [id, 'products']);
    return node;
  }
  function ensureDatabaseTableNode(table) {
    const safeTable = typeof table === 'string' && /^[a-zA-Z0-9_.-]{1,100}$/.test(table) ? table : 'unknown';
    const id = 'dbtable:' + safeTable;
    let node = byId(id);
    if (node) return node;
    const index = dynamicTables.size;
    const angle = (stableHash(safeTable) / 4294967296) * Math.PI * 2;
    const radius = .62 + (index % 3) * .16;
    const database = byId('supabase');
    node = {
      id, label: safeTable.slice(0, 22),
      x: (database?.x || 3.05) + Math.cos(angle) * radius,
      y: (database?.y || -1.25) + Math.sin(angle) * radius,
      z: .52 + (index % 4) * .035,
      color: [.68,.62,1], kind: 'database_table', table: safeTable
    };
    systems.push(node);
    dynamicTables.set(safeTable, node);
    flowEdges.push(['supabase', id]);
    return node;
  }
  function removeUserNode(flowId) {
    const id = 'user:' + flowId;
    const index = systems.findIndex(item => item.id === id);
    if (index >= 0) systems.splice(index, 1);
    const record = dynamicUsers.get(flowId);
    if (record) {
      const slots = sessionSlotsByStore.get(record.storeId);
      slots?.delete(record.slot);
      if (slots && slots.size === 0) sessionSlotsByStore.delete(record.storeId);
    }
    dynamicUsers.delete(flowId);
    for (let i = flowEdges.length - 1; i >= 0; i--) if (flowEdges[i][0] === id || flowEdges[i][1] === id) flowEdges.splice(i, 1);
    sessions.delete(flowId);
    latestBySession.delete(flowId);
  }
  function ensureUserNode(flowId, sessionId, storeNode, actorUserId) {
    let node = byId('user:' + flowId);
    if (node) {
      if (actorUserId) node.label = 'USUARIO · ' + actorUserId.slice(0, 6).toUpperCase();
      return node;
    }
    for (const [key] of dynamicUsers) {
      const session = sessions.get(key);
      if (!session || nowTime() - session.lastSeen > 5 * 60 * 1000) removeUserNode(key);
    }
    // Conservar sesiones independientes; la selección visual no debe borrar su identidad.
    // El límite es de protección de memoria, no una sustitución silenciosa de sesiones.
    if (dynamicUsers.size >= 2000) return null;
    // Cada tienda mantiene sus propios espacios activos. Al cerrar una sesión,
    // su posición queda libre y puede reutilizarse sin hacer crecer la espiral.
    const slots = sessionSlotsByStore.get(storeNode.id) || new Set();
    sessionSlotsByStore.set(storeNode.id, slots);
    let index = 0;
    while (slots.has(index)) index++;
    slots.add(index);
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    const angle = index * goldenAngle + (stableHash(flowId) / 4294967296) * .012;
    const radius = .42 + Math.sqrt(index) * .032;
    const userLabel = actorUserId ? 'USUARIO · ' + actorUserId.slice(0, 6).toUpperCase() : 'USUARIO / SESIÓN · ' + sessionId.slice(0, 6).toUpperCase();
    node = { id: 'user:' + flowId, label: userLabel, x: storeNode.x + Math.cos(angle) * radius, y: storeNode.y + Math.sin(angle) * radius, z: storeNode.z + .25 + (index % 7) * .008, color: [.40,1,.86], kind: 'user', sessionId, flowId };
    systems.push(node);
    dynamicUsers.set(flowId, { storeId: storeNode.id, node, slot: index });
    flowEdges.push([node.id, storeNode.id]);
    return node;
  }

  const vertexSource = [
    'attribute vec3 aPosition;',
    'attribute vec4 aColor;',
    'attribute float aSize;',
    'uniform mat4 uMvp;',
    'uniform float uPixelRatio;',
    'varying vec4 vColor;',
    'void main(){',
    '  gl_Position = uMvp * vec4(aPosition, 1.0);',
    '  gl_PointSize = clamp(aSize * uPixelRatio, 1.0, 48.0);',
    '  vColor = aColor;',
    '}'
  ].join('\n');
  const fragmentSource = [
    'precision mediump float;',
    'varying vec4 vColor;',
    'uniform float uPointMode;',
    'void main(){',
    '  float alpha = 1.0;',
    '  if(uPointMode > 0.5){ vec2 p = gl_PointCoord - vec2(0.5); float d = length(p); alpha = 1.0 - smoothstep(0.28, 0.5, d); }',
    '  if(alpha < 0.02) discard;',
    '  gl_FragColor = vec4(vColor.rgb, vColor.a * alpha);',
    '}'
  ].join('\n');

  function compile(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const error = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error(error || 'No se pudo compilar el shader WebGL');
    }
    return shader;
  }
  let program;
  try {
    program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, vertexSource));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragmentSource));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  } catch (error) {
    console.error('[Sentinela 3D] WebGL:', error);
    canvas.parentElement?.setAttribute('data-renderer-status', 'webgl-initialization-error');
    return;
  }
  gl.useProgram(program);
  canvas.parentElement?.setAttribute('data-renderer-status', 'webgl-3d');

  const locations = {
    position:gl.getAttribLocation(program,'aPosition'),
    color:gl.getAttribLocation(program,'aColor'),
    size:gl.getAttribLocation(program,'aSize'),
    mvp:gl.getUniformLocation(program,'uMvp'),
    pixelRatio:gl.getUniformLocation(program,'uPixelRatio'),
    pointMode:gl.getUniformLocation(program,'uPointMode')
  };
  const lineBuffer = gl.createBuffer();
  const pointBuffer = gl.createBuffer();
  const stride = 8 * Float32Array.BYTES_PER_ELEMENT;
  function bindBuffer(buffer, data) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(locations.position);
    gl.vertexAttribPointer(locations.position,3,gl.FLOAT,false,stride,0);
    gl.enableVertexAttribArray(locations.color);
    gl.vertexAttribPointer(locations.color,4,gl.FLOAT,false,stride,3*4);
    gl.enableVertexAttribArray(locations.size);
    gl.vertexAttribPointer(locations.size,1,gl.FLOAT,false,stride,7*4);
  }
  function pushVertex(out,p,color,size=1,alpha=1) {
    out.push(p.x,p.y,p.z,color[0],color[1],color[2],alpha,size);
  }
  function addLine(out,a,b,color,alpha=.25,size=1) {
    pushVertex(out,a,color,size,alpha);
    pushVertex(out,b,color,size,alpha);
  }
  function addPoint(out,p,color,size=3,alpha=1) { pushVertex(out,p,color,size,alpha); }
  // En teléfono vertical se usa una retícula de tres columnas para mantener
  // toda la arquitectura dentro del mapa sin exigir girar el dispositivo.
  const isPortraitLayout=()=>window.innerHeight>window.innerWidth;
  function systemDisplayPoint(p){
    if(isPortraitLayout()){
      // Reservar la celda central para el núcleo evita que se superponga
      // con una función del sistema en la distribución vertical.
      if(p===core)return {x:0,y:0,z:p.z||.12};
      if(p?.id){
        const index=mobileOrder.indexOf(p.id);
        if(index>=0){
          const slot=mobileGridSlots[index];
          const columns=[-1.18,0,1.18];
          return {x:columns[slot%3],y:2.34-Math.floor(slot/3)*.78,z:p.z||.12};
        }
      }
      return {x:p.x*.45,y:p.y*.55,z:p.z};
    }
    return p;
  }

  function multiply(a,b) {
    const o = new Float32Array(16);
    for(let c=0;c<4;c++) for(let r=0;r<4;r++)
      o[c*4+r]=a[r]*b[c*4]+a[4+r]*b[c*4+1]+a[8+r]*b[c*4+2]+a[12+r]*b[c*4+3];
    return o;
  }
  function perspective(fov,aspect,near,far) {
    const f=1/Math.tan(fov/2),nf=1/(near-far);
    return new Float32Array([f/aspect,0,0,0, 0,f,0,0, 0,0,(far+near)*nf,-1, 0,0,2*far*near*nf,0]);
  }
  function viewMatrix(angle) {
    const c=Math.cos(angle),s=Math.sin(angle),cx=Math.cos(-.12),sx=Math.sin(-.12);
    const rotateY=new Float32Array([c,0,-s,0, 0,1,0,0, s,0,c,0, 0,0,-cameraDistance(),1]);
    const rotateX=new Float32Array([1,0,0,0, 0,cx,sx,0, 0,-sx,cx,0, 0,0,0,1]);
    return multiply(rotateX,rotateY);
  }

  // Núcleo coordinador compacto, sin hemisferios ni superficie anatómica.
  const coreShell=[];
  for(let i=0;i<48;i++){const angle=i/48*Math.PI*2;coreShell.push({x:Math.cos(angle)*.27,y:core.y+Math.sin(angle)*.27,z:.04*Math.sin(angle*2)});}

  let width=1,height=1,dpr=1,lastFrame=0,raf=0,resizeObserver=null;
  // La distancia se adapta al formato real del mapa; evita recortes en tarjetas estrechas.
  const cameraDistance=()=>width<640?10.1:width<1000?8.9:7.8;
  let pulses=[],seen=new Set(),sessions=new Map(),latestBySession=new Map(),activeDepartmentFlows=new Map(),activeDepartmentCounts=new Map(),hitTargets=[],selectedSession=null,selectedStoreId=null,selectedSystemId=null,storeFocusAt=0;
  const reducedMotion=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  const nowTime=()=>Date.now();
  function resize(){
    const rect=canvas.getBoundingClientRect();
    width=Math.max(1,rect.width);height=Math.max(1,rect.height);
    dpr=Math.min(window.devicePixelRatio||1,1.75);
    canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);
    gl.viewport(0,0,canvas.width,canvas.height);
  }
  function pulse(from,to,type){
    const a=from==='core'?core:byId(from),b=to==='core'?core:byId(to);
    if(!a||!b)return;
    const signalType=type||'flow';
    pulses.push({a:{...systemDisplayPoint(a)},b:{...systemDisplayPoint(b)},from,to,type:signalType,t:0,duration:signalType==='threat'?3.1:2.45});
    if(pulses.length>180)pulses.splice(0,pulses.length-180);
  }
  function setActiveDepartmentFlow(flowKey, departmentId, active) {
    const previous = activeDepartmentFlows.get(flowKey);
    if (previous) {
      const remaining = Math.max(0, (activeDepartmentCounts.get(previous) || 0) - 1);
      if (remaining) activeDepartmentCounts.set(previous, remaining);
      else activeDepartmentCounts.delete(previous);
      activeDepartmentFlows.delete(flowKey);
    }
    if (active) {
      activeDepartmentFlows.set(flowKey, departmentId);
      activeDepartmentCounts.set(departmentId, (activeDepartmentCounts.get(departmentId) || 0) + 1);
    }
  }
  function ingest(events,threats,dbEvents,stores,communicationEvents,deliveryEvents){
    for(const store of stores){
      if(store&&typeof store.id==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(store.id))ensureStoreNode(store.id,store.name,store.status);
    }
    for(const item of events.slice().reverse()){
      if(!item?.id)continue;
      const key='event:'+item.id;if(seen.has(key))continue;seen.add(key);
      const sessionId=String(item.correlationSession||item.session||'');
      const storeSlug=typeof item.store==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(item.store)?item.store:null;
      const storeNode=storeSlug?ensureStoreNode(storeSlug,item.storeName,item.storeStatus):null;
      if(['store_registration_pending','store_approved','store_rejected','store_deleted'].includes(item.event)){
        if(item.event==='store_registration_pending'){
          pulse(storeNode?.id||'plans','approvals','flow');
          pulse('approvals','admin','flow');
        }else{
          pulse('admin','approvals','flow');
          if(storeNode)pulse('approvals',storeNode.id,item.event==='store_approved'?'flow':'warning');
          else pulse('approvals','server',item.event==='store_approved'?'flow':'warning');
        }
        continue;
      }
      const flowId=sessionId?(storeSlug?storeSlug+':'+sessionId:sessionId):'';
      const userNode=sessionId&&storeNode?ensureUserNode(flowId,sessionId,storeNode,item.actorUserId):null;
      let target=null;
      if (item.event === 'admin_page_view' || item.event === 'admin_section_view') {
        target = 'admin';
      } else if (item.event === 'owner_page_view' || item.event === 'owner_section_view') {
        target = storeNode?.id || 'store';
      }
      if(!target && storeNode){
        if(item.event==='page_view')target=storeNode.id;
        else if(['category_view','product_view','product_modal','cart_open'].includes(item.event))target='products';
        else if(['order_start','order_submitted','checkout_error'].includes(item.event))target='orders';
        else if(item.origin==='server'&&/^order_/.test(String(item.event||'')))target='server';
      }
      if(!target)target=eventsToSystem([item.event,item.route].filter(Boolean).join(' '));
      if(item.event==='flow_stage') target = ({orders:'orders',products:'products',stores:'store',identity:'customer',communications:'communications',plans:'plans',security:'security',admin:'admin'})[item.department] || target;
      if(!target && !['db_operation','url_entry','url_response','api_request_started','api_request','flow_stage'].includes(item.event))continue;
      // Las transiciones de infraestructura se dibujan incluso cuando el visitante
      // es anónimo y todavía no hay identidad correlacionada.
      if(item.event==='flow_stage'){
        const departmentNode = ({orders:'orders',products:'products',stores:'store',identity:'customer',communications:'communications',plans:'plans',security:'security',admin:'admin'})[item.department] || 'server';
        const activeFlowKey = item.flowId || String(item.id);
        if(item.flowState==='processing') {
          setActiveDepartmentFlow(activeFlowKey,departmentNode,true);
          pulse('server',departmentNode,'flow');
        } else {
          if(item.flowTerminal===true||item.flowState==='rejected'||item.flowState==='failed') {
            setActiveDepartmentFlow(activeFlowKey,departmentNode,false);
          }
          pulse(departmentNode,'server',item.flowState==='rejected'||item.flowState==='failed'?'warning':'return');
        }
        continue;
      }
      if(item.event==='db_operation'){
        const tableNode=ensureDatabaseTableNode(item.table);
        pulse('server','supabase','db');
        pulse('supabase',tableNode.id,'db');
        if(item.dbOutcome==='error'){
          pulse(tableNode.id,'supabase','warning');
          pulse('supabase','server','warning');
        }else{
          pulse(tableNode.id,'supabase','return');
          pulse('supabase','server','return');
        }
        continue;
      }
      if(item.event==='url_entry'){pulse('web','frontend','flow');continue;}
      if(item.event==='url_response'){pulse('response','frontend','return');pulse('frontend','web','return');continue;}
      if(item.event==='api_request_started'){pulse('frontend','api','flow');pulse('api','server','flow');continue;}
      if(item.event==='api_request'){setActiveDepartmentFlow(item.flowId||String(item.id),'server',false);pulse('server','response','return');continue;}
      if(sessionId){
        const previous=latestBySession.get(flowId);
        // Solo los eventos de navegador activan el recorrido usuario -> módulo.
        if(item.origin==='server'){
          // Un evento del servidor sin transición instrumentada no genera pulsos.
        }else{
          // La navegación cambia el módulo visible; no se dibuja una petición de red
          // hasta que el backend registre api_request_started.
          if(previous)pulse(previous,target,'flow');
          else if(userNode&&storeNode)pulse(userNode.id,storeNode.id,'flow');
          else if(storeNode)pulse(storeNode.id,target,'flow');
          else pulse('web',target,'flow');
        }
        latestBySession.set(flowId,target);
        const session=sessions.get(flowId)||{id:flowId,sessionId,history:[]};
        session.stage=target;
        session.lastSeen=Date.parse(item.timestamp)||nowTime();
        session.lastEvent=String(item.event||'event');
        session.route=typeof item.route==='string'?item.route:'/';
        session.sessionId=sessionId;
        session.store=storeSlug;
        session.storeName=item.storeName||storeSlug||null;
        session.actorUserId=item.identityVerified===true?item.actorUserId||null:null;
        session.identityVerified=item.identityVerified===true;
        session.actorRole=typeof item.actorRole==='string'?item.actorRole:null;
        session.category=item.category||null;
        session.productId=item.productId||null;
        session.history.push({event:session.lastEvent,timestamp:item.timestamp,route:session.route,store:session.store,storeName:session.storeName,stage:target});
        if(session.history.length>40)session.history.shift();
        sessions.set(flowId,session);
      }else{
        pulse(target,'core','flow');
      }
    }
    for(const item of threats.slice().reverse()){
      if(!item?.id)continue;
      const key='threat:'+item.id;if(seen.has(key))continue;seen.add(key);
      const origin=eventsToSystem([item.action,item.route,item.origin,item.type].filter(Boolean).join(' '));
      if(origin){pulse(origin,'server','threat');pulse('server','security','threat');}
      else pulse('server','security','threat');
      pulse('core','security','threat');
    }
    for(const item of dbEvents.slice().reverse()){
      if(!item?.id)continue;
      const key='db:'+item.id;if(seen.has(key))continue;seen.add(key);
      const route=String(item.route||item.action||'');
      const origin=eventsToSystem(route);
      const signal=item.severity==='info'?'db':'threat';
      // Las trazas de Supabase incluyen lecturas/escrituras exitosas, no solo errores.
      // El origen se deriva de la ruta observada; nunca se inventa una sesión o tienda.
      if(origin&&origin!=='server'&&origin!=='supabase')pulse(origin,'server',signal);
      pulse('server','supabase',signal);
      pulse('supabase','core',signal);
      if(item.severity!=='info')pulse('core','security','threat');
    }
    // La cola representa el procesamiento interno; no equivale a entrega externa.
    const outboxById=new Map();
    for(const item of communicationEvents.slice().reverse()){
      if(!item?.id||!item.storeId)continue;
      outboxById.set(String(item.id),item);
      if(selectedStoreId&&item.storeId!==selectedStoreId)continue;
      const key='outbox:'+item.id+':'+item.status+':'+String(item.updatedAt||item.createdAt||'');
      if(seen.has(key))continue;
      seen.add(key);
      const knownStore=byId('store:'+item.storeId);
      ensureStoreNode(item.storeId,item.storeName||knownStore?.label||item.storeId);
      if(item.status==='pending')pulse('orders','communications','flow');
      else if(item.status==='processing')pulse('communications','server','flow');
      else if(item.status==='completed'){pulse('server','communications','return');pulse('communications','core','return');}
      else if(item.status==='failed')pulse('communications','orders','warning');
    }
    // Las confirmaciones por canal se representan aparte del estado de la cola.
    // Solo se usa el resultado persistido de la entrega; nunca se infiere desde "completed".
    for(const delivery of deliveryEvents.slice().reverse()){
      if(!delivery?.outboxId)continue;
      const outbox=outboxById.get(String(delivery.outboxId));
      if(!outbox?.storeId)continue;
      if(selectedStoreId&&outbox.storeId!==selectedStoreId)continue;
      const stamp=String(delivery.updatedAt||delivery.createdAt||'');
      const key='delivery:'+delivery.outboxId+':'+String(delivery.channel||'')+':'+String(delivery.status||'')+':'+stamp;
      if(seen.has(key))continue;
      seen.add(key);
      const delivered=Number(delivery.delivered||0);
      const targets=Number(delivery.targets||0);
      if(delivery.status==='failed'||delivery.status==='uncertain'||delivery.status==='partial'||(targets>0&&delivered<targets&&delivered>0)){
        pulse('communications','server','warning');
      }else if(delivery.status==='sent'||delivery.status==='delivered'||(targets>0&&delivered>=targets)){
        pulse('server','communications','return');
        pulse('communications','core','return');
      }
    }
    if(seen.size>16000)seen=new Set(Array.from(seen).slice(-8000));
    const empty=document.getElementById('sentinelMapEmpty');
    if(empty)empty.classList.toggle('is-hidden',seen.size>0);
  }

  function render(now){
    raf=0;
    if(document.hidden||!canvas.isConnected)return;
    // El panel de administración inicia oculto: no detener el bucle si el canvas aún mide 0.
    if(canvas.getBoundingClientRect().width===0){raf=requestAnimationFrame(render);return;}
    const dt=Math.min(.05,(now-lastFrame)/1000||0);lastFrame=now;hitTargets=[];
    // Cámara fija: el movimiento lo producen únicamente los impulsos de telemetría real.
    gl.clearColor(0,0,0,0);
    gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA,gl.ONE);
    const projection=perspective(Math.PI/4,Math.max(.45,width/height),.1,60);
    gl.uniformMatrix4fv(locations.mvp,false,multiply(projection,viewMatrix(0)));
    gl.uniform1f(locations.pixelRatio,dpr);

    const lines=[],points=[];
    // Vista global: arquitectura completa. Vista de tienda: solo su rama y sus usuarios.
    const storeBranchEdges = [
      ['core','store:'+selectedStoreId],
      ['store:'+selectedStoreId,'products'],
      ['products','orders'],
      ['orders','communications'],
      ['communications','server'],
      ['server','supabase']
    ];
    if(selectedStoreId){
      const branchProgress=Math.min(1,Math.max(0,(now-storeFocusAt)/900));
      const branchAlpha=.24+.58*(1-Math.pow(1-branchProgress,3));
      for(const [from,to] of storeBranchEdges){
        const a=from==='core'?core:byId(from),b=to==='core'?core:byId(to);
        if(a&&b){
          const style=connectionStyle(from,to);
          addLine(lines,systemDisplayPoint(a),systemDisplayPoint(b),style.color,Math.min(.96,branchAlpha*(.9+style.alpha*.12)),style.width+branchProgress*.55);
        }
      }
      // El usuario se conecta exclusivamente con la tienda a la que pertenece.
      for(const [flowId,record] of dynamicUsers){
        if(record.storeId!=='store:'+selectedStoreId)continue;
        const store=byId(record.storeId);
        if(store)addLine(lines,systemDisplayPoint(record.node),systemDisplayPoint(store),[.30,1,.83],.82,1.7);
      }
      // Al inspeccionar una sesión, resaltar únicamente las etapas que constan en su historial.
      if(selectedSession){
        const session=sessions.get(selectedSession);
        const record=dynamicUsers.get(selectedSession);
        const stages=(session?.history||[]).map(entry=>entry.stage).filter((stage,index,array)=>stage&&array.indexOf(stage)===index);
        let previous=record?.node||null;
        for(const stageId of stages){
          const current=byId(stageId);
          if(current&&previous){
            addLine(lines,systemDisplayPoint(previous),systemDisplayPoint(current),[.42,.98,.88],.92,2.35);
          }
          if(current)previous=current;
        }
      }
    }else{
      for(const [from,to] of flowEdges){
        const a=from==='core'?core:byId(from),b=to==='core'?core:byId(to);
        if(a&&b){
          const style=connectionStyle(from,to);
          addLine(lines,systemDisplayPoint(a),systemDisplayPoint(b),style.color,style.alpha,style.width);
        }
      }
    }
    // El núcleo es un coordinador visual; no simula actividad por sí mismo.
    const coreGlow=reducedMotion?.78:.78+.22*Math.sin(now/1450);
    for(const point of coreShell)addPoint(points,point,[.48,.82,1],2.2+coreGlow,.42+coreGlow*.12);
    addPoint(points,core,[.88,.97,1],10+coreGlow*2,.96);
    addPoint(points,core,[.30,.72,1],24+coreGlow*5,.16);

    const selectedBranchSystems=new Set(['products','orders','communications','server','api','validation','response','supabase']);
    for(const n of systems){
      // La vista global prioriza la topología y las tiendas; las sesiones se
      // despliegan al entrar en una tienda para evitar solapamientos entre comercios.
      if(!selectedStoreId && n.kind==='user')continue;
      if(selectedStoreId){
        if(n.kind==='store'&&n.id!=='store:'+selectedStoreId)continue;
        if(n.kind==='user'&&(dynamicUsers.get(n.flowId)?.storeId!=='store:'+selectedStoreId||(selectedSession&&n.flowId!==selectedSession)))continue;
        if(!n.kind&&!selectedBranchSystems.has(n.id))continue;
      }
      const activeFlowCount=activeDepartmentCounts.get(n.id)||0;
      const active=pulses.some(p=>p.from===n.id||p.to===n.id)||activeFlowCount>0;
      const focused=n.id==='store:'+selectedStoreId;
      const focusedSystem=n.id===selectedSystemId;
      const selectedUser=n.kind==='user'&&n.flowId===selectedSession;
      const nodeColor=(focused||focusedSystem||selectedUser)?[.55,1,.94]:activeFlowCount>0?[.34,1,.78]:n.color;
      const nodeSize=focused?17:focusedSystem?15:selectedUser?15:activeFlowCount>0?13:active?12:8;
      const nodeAlpha=(focused||focusedSystem||selectedUser||activeFlowCount>0) ? .99 : active ? .98 : .82;
      // Halo discreto para distinguir nodos de arquitectura sin convertirlos en focos saturados.
      addPoint(points,systemDisplayPoint(n),nodeColor,nodeSize*2.05,(focused||focusedSystem||selectedUser) ? .24 : active ? .20 : .12);
      addPoint(points,systemDisplayPoint(n),nodeColor,nodeSize,nodeAlpha);
      if(n.kind!=='user')hitTargets.push({id:n.id,point:n,r:focused?28:20});
    }
    // Cada nodo dinámico de usuario representa una sesión real asociada a una tienda.
    for(const [flowId,record] of dynamicUsers){
      if(!selectedStoreId)continue;
      const session=sessions.get(flowId);
      if(!session||nowTime()-session.lastSeen>5*60*1000){removeUserNode(flowId);continue;}
      if(selectedStoreId&&record.storeId!=='store:'+selectedStoreId)continue;
      hitTargets.push({id:flowId,point:record.node,r:22,session:true});
    }
    // Impulsos interpolados entre sistemas a partir de eventos recibidos.
    for(let i=pulses.length-1;i>=0;i--){
      const p=pulses[i];p.t+=dt/(reducedMotion?p.duration*2:p.duration);
      if(p.t>=1){pulses.splice(i,1);continue;}
      const t=p.t*p.t*(3-2*p.t);
      const point={x:p.a.x+(p.b.x-p.a.x)*t,y:p.a.y+(p.b.y-p.a.y)*t,z:p.a.z+(p.b.z-p.a.z)*t};
      const color=p.type==='threat'?[1,.24,.39]:p.type==='warning'?[1,.68,.24]:p.type==='db'?[.72,.57,1]:p.type==='return'?[.30,.68,1]:[.36,1,.88];
      addPoint(points,point,color,p.type==='threat'?13:10,1);
    }

    bindBuffer(lineBuffer,lines);
    gl.uniform1f(locations.pointMode,0);
    gl.drawArrays(gl.LINES,0,lines.length/8);
    bindBuffer(pointBuffer,points);
    gl.uniform1f(locations.pointMode,1);
    gl.drawArrays(gl.POINTS,0,points.length/8);
    gl.disable(gl.BLEND);
    // Etiquetas HTML permanecen accesibles y no dependen del shader.
    drawLabels();
    raf=requestAnimationFrame(render);
  }
  function projectToScreen(p){
    const display=systemDisplayPoint(p);
    const c=1,s=0;
    const x=display.x*c+display.z*s,z=-display.x*s+display.z*c;
    const y=display.y*Math.cos(-.12)-z*Math.sin(-.12);
    const zz=display.y*Math.sin(-.12)+z*Math.cos(-.12)-cameraDistance();
    const f=1/Math.tan(Math.PI/8),aspect=Math.max(.45,width/height);
    const ndcX=(x*f/aspect)/(-zz),ndcY=(y*f)/(-zz);
    return {x:(ndcX+1)*width/2,y:(1-ndcY)*height/2};
  }
  function drawLabels(){
    const host=canvas.parentElement;
    if(!host)return;
    let layer=host.querySelector('.sentinel-webgl-labels');
    if(!layer){
      layer=document.createElement('div');
      layer.className='sentinel-webgl-labels';
      layer.setAttribute('aria-label','Nodos identificados del mapa neuronal');
      Object.assign(layer.style,{position:'absolute',inset:'0',zIndex:'3',pointerEvents:'none',overflow:'hidden'});
      layer.addEventListener('click',event=>{
        const button=event.target.closest('[data-sentinel-node]');
        if(!button)return;
        event.preventDefault();
        selectNode(button.getAttribute('data-sentinel-node'));
      });
      host.appendChild(layer);
    }
    if(layer.childElementCount!==systems.length){
      layer.replaceChildren();
      systems.forEach(n=>{
        const el=document.createElement('button');
        el.type='button';
        el.dataset.system=n.id;
        el.dataset.sentinelNode=n.id;
        el.setAttribute('aria-label','Inspeccionar '+n.label);
        el.title=n.label;
        Object.assign(el.style,{
          position:'absolute',appearance:'none',cursor:'pointer',pointerEvents:'auto',
          touchAction:'manipulation',minWidth:'0',height:'auto',
          padding:'4px 7px',borderRadius:'6px',transform:'translate(8px,-50%)',
          background:n.x<0?'rgba(3,35,43,.88)':'rgba(5,29,53,.9)',
          border:n.x<0?'1px solid rgba(67,224,208,.55)':'1px solid rgba(100,171,255,.55)',
          boxShadow:n.x<0?'0 2px 9px rgba(0,0,0,.28)':'0 2px 9px rgba(0,0,0,.3)',
          color:'#E9F8FF',fontSize:'9px',fontWeight:'750',lineHeight:'1.15',
          letterSpacing:'.015em',textAlign:'left',whiteSpace:'nowrap',
          maxWidth:width<640?'112px':'148px',overflow:'hidden',textOverflow:'ellipsis'
        });
        el.addEventListener('focus',()=>{el.style.transform='translate(8px,-50%) scale(1.06)';el.style.borderColor='#A5FFF1';el.style.zIndex='5';});
        el.addEventListener('blur',()=>{el.style.transform='translate(8px,-50%)';el.style.zIndex='1';});
        layer.appendChild(el);
      });
    }
    for(const el of layer.children){
      const n=byId(el.dataset.system);
      if(!n)continue;
      el.textContent=n.label||n.id;
      el.title=n.label||n.id;
      el.setAttribute('aria-label','Inspeccionar '+(n.label||n.id));
      if(n.kind==='user'&&selectedStoreId&&(dynamicUsers.get(n.flowId)?.storeId!=='store:'+selectedStoreId||(selectedSession&&n.flowId!==selectedSession))){el.style.display='none';continue;}
      if(n.kind==='user'&&!selectedStoreId&&n.flowId!==selectedSession){el.style.display='none';continue;}
      if(selectedStoreId&&!n.kind&&!['store:'+selectedStoreId,'products','orders','communications','server','api','validation','response','supabase'].includes(n.id)){el.style.display='none';continue;}
      if(selectedStoreId&&n.kind==='store'&&n.id!=='store:'+selectedStoreId){el.style.display='none';continue;}
      el.style.display='';
      const p=projectToScreen(n);
      const mobileLayout=isPortraitLayout();
      const maxLabelWidth=mobileLayout?Math.min(104,Math.max(70,width/3-6)):(width<640?92:148);
      const placeLeft=p.x>width-maxLabelWidth-18;
      el.style.left=Math.max(5,Math.min(width-5,p.x))+'px';
      el.style.top=Math.max(12,Math.min(height-12,p.y))+'px';
      el.style.maxWidth=maxLabelWidth+'px';
      const selected=selectedSystemId===n.id||(n.kind==='store'&&selectedStoreId&&n.id==='store:'+selectedStoreId)||(n.kind==='user'&&selectedSession===n.flowId);
      el.style.transform=mobileLayout
        ?(selected?'translate(-50%,-50%) scale(1.04)':'translate(-50%,-50%)')
        :(selected
          ?(placeLeft?'translate(calc(-100% - 8px),-50%) scale(1.06)':'translate(8px,-50%) scale(1.06)')
          :(placeLeft?'translate(calc(-100% - 8px),-50%)':'translate(8px,-50%)'));
      el.style.background=selected?'rgba(7,66,72,.96)':(n.x<0?'rgba(3,35,43,.88)':'rgba(5,29,53,.9)');
      el.style.borderColor=selected?'#A5FFF1':(n.x<0?'rgba(67,224,208,.55)':'rgba(100,171,255,.55)');
      el.style.zIndex=selected?'4':'1';
    }
  }
  function selectNode(nodeId){
    const system=byId(nodeId);
    if(!system)return false;
    if(system.kind==='user')return window.Sentinela3D?.selectSession(system.flowId)===true;
    if(system.kind==='store'){
      selectedSystemId=null;
      selectedStoreId=system.id.slice(6);
      selectedSession=null;
      storeFocusAt=performance.now();
      window.dispatchEvent(new CustomEvent('sentinela:store-select',{detail:{storeId:selectedStoreId,store:system.label}}));
    }else{
      selectedStoreId=null;
      selectedSession=null;
      selectedSystemId=system.id;
      window.dispatchEvent(new CustomEvent('sentinela:system-select',{detail:{systemId:system.id,system:system.label||system.id}}));
    }
    setBrainExpanded(true);
    if(!document.hidden&&!raf){lastFrame=0;raf=requestAnimationFrame(render);}
    return true;
  }
  function handleCanvasClick(event){
    const rect=canvas.getBoundingClientRect(),x=event.clientX-rect.left,y=event.clientY-rect.top;
    let found=null,best=Infinity;
    for(const hit of hitTargets){
      const p=projectToScreen(hit.point),d=Math.hypot(x-p.x,y-p.y);
      if(d<hit.r&&d<best){found=hit;best=d;}
    }
    if(found)selectNode(found.id);
  }
  // Reactiva el render cuando el Panel Central revela una sección que estaba oculta.
  // Evita conservar el tamaño cero calculado durante el arranque inicial.
  function refreshVisibleLayout(){
    requestAnimationFrame(()=>{
      resize();
      if(!document.hidden && width>0 && height>0 && !raf){
        lastFrame=0;
        raf=requestAnimationFrame(render);
      }
    });
  }
  window.addEventListener('sentinela:activate',refreshVisibleLayout);
  window.addEventListener('orientationchange',refreshVisibleLayout,{passive:true});
  window.addEventListener('resize',refreshVisibleLayout,{passive:true});
  window.Sentinela3DRefreshLayout=refreshVisibleLayout;

  canvas.addEventListener('click',handleCanvasClick);
  canvas.addEventListener('webglcontextlost',event=>{event.preventDefault();if(raf)cancelAnimationFrame(raf);raf=0;});
  canvas.addEventListener('webglcontextrestored',()=>{lastFrame=0;if(!raf)raf=requestAnimationFrame(render);});
  resize();
  if('ResizeObserver'in window){resizeObserver=new ResizeObserver(()=>{resize();if(width>1&&!document.hidden&&!raf){lastFrame=0;raf=requestAnimationFrame(render);}});resizeObserver.observe(canvas.parentElement);}
  else window.addEventListener('resize',resize);
  document.addEventListener('visibilitychange',()=>{if(document.hidden){if(raf)cancelAnimationFrame(raf);raf=0;}else if(!raf){lastFrame=0;raf=requestAnimationFrame(render);}});
  raf=requestAnimationFrame(render);

  const brainModule=document.getElementById('sentinelBrainModule');
  const expandButton=document.getElementById('sentinelExpandBtn');
  function setBrainExpanded(expanded){
    if(!brainModule||!expandButton)return;
    brainModule.classList.toggle('is-expanded',expanded);
    expandButton.setAttribute('aria-expanded',String(expanded));
    expandButton.innerHTML=expanded
      ? '<i class="fas fa-compress"></i> Reducir vista'
      : '<i class="fas fa-expand"></i> Ampliar vista';
    requestAnimationFrame(()=>{
      resize();
      if(!document.hidden&&!raf){lastFrame=0;raf=requestAnimationFrame(render);}
    });
  }
  expandButton?.addEventListener('click',()=>setBrainExpanded(!brainModule.classList.contains('is-expanded')));
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&brainModule?.classList.contains('is-expanded'))setBrainExpanded(false);
  });

  window.Sentinela3D={
    selectGlobal(){
      selectedStoreId=null;selectedSession=null;selectedSystemId=null;
      if(!document.hidden&&!raf){lastFrame=0;raf=requestAnimationFrame(render);}
      return true;
    },
    selectSystem(id){
      const system=typeof id==='string'?byId(id):null;
      if(!system||system.kind)return false;
      selectedStoreId=null;selectedSession=null;selectedSystemId=system.id;
      if(!document.hidden&&!raf){lastFrame=0;raf=requestAnimationFrame(render);}
      window.dispatchEvent(new CustomEvent('sentinela:system-select',{detail:{systemId:system.id,system:system.label}}));
      return true;
    },
    selectStore(slug){
      const nextStore=slug&&/^[a-zA-Z0-9_-]{1,80}$/.test(slug)?slug:null;
      if(nextStore!==selectedStoreId)storeFocusAt=performance.now();
      selectedStoreId=nextStore;selectedSystemId=null;
      selectedSession=null;
      if(!document.hidden&&!raf){lastFrame=0;raf=requestAnimationFrame(render);}
      return selectedStoreId;
    },
    selectSession(flowId){
      const session=sessions.get(flowId);
      if(!session)return false;
      selectedStoreId=session.store||null;
      selectedSystemId=null;
      selectedSession=flowId;
      storeFocusAt=performance.now();
      window.dispatchEvent(new CustomEvent('sentinela:session-select',{detail:{
        sessionId:session.sessionId||flowId,flowId,session:{...session,history:session.history.slice().reverse()}
      }}));
      if(!document.hidden&&!raf){lastFrame=0;raf=requestAnimationFrame(render);}
      return true;
    },
    update(events,threats,dbEvents,stores,communicationEvents,deliveryEvents){
      ingest(Array.isArray(events)?events:[],Array.isArray(threats)?threats:[],Array.isArray(dbEvents)?dbEvents:[],Array.isArray(stores)?stores:[],Array.isArray(communicationEvents)?communicationEvents:[],Array.isArray(deliveryEvents)?deliveryEvents:[]);
      const status=document.getElementById('sentinelMapMeta');
      if(status)status.textContent=(threats||[]).length
        ?'ARQUITECTURA ACTIVA · '+threats.length+' ALERTAS REALES'
        :'ARQUITECTURA · TELEMETRÍA EN TIEMPO REAL';
    },
    reset(){pulses=[];seen.clear();latestBySession.clear();sessions.clear();selectedSession=null;selectedStoreId=null;selectedSystemId=null;for(const id of [...dynamicUsers.keys()])removeUserNode(id);for(const [slug] of dynamicStores){const id='store:'+slug;const index=systems.findIndex(node=>node.id===id);if(index>=0)systems.splice(index,1);}dynamicStores.clear();sessionSlotsByStore.clear();for(let i=flowEdges.length-1;i>=0;i--)if(flowEdges[i][0].startsWith('store:')||flowEdges[i][1].startsWith('store:'))flowEdges.splice(i,1);},
    refreshLayout:refreshVisibleLayout,
    renderer:'webgl-architecture-layers'
  };
})();