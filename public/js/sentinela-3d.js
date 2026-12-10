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
    const host = canvas.parentElement;
    if (host) host.setAttribute('data-renderer-status', 'webgl-no-disponible');
    return;
  }

  const systems = [
    {id:'customer',label:'CLIENTE / SESIÓN',x:-4.0,y:-1.35,z:.25,color:[.30,.86,.78],keys:/customer|cliente|session|sesion/i},
    {id:'google',label:'GOOGLE LOGIN',x:-3.15,y:1.55,z:.15,color:[.55,.78,1],keys:/google|oauth|login|auth|sign.?in/i},
    {id:'store',label:'TIENDAS',x:-3.55,y:.05,z:.45,color:[.30,.86,.78],keys:/store|tienda|page_view|home/i},
    {id:'products',label:'PRODUCTOS',x:-2.7,y:-1.45,z:.15,color:[.30,.86,.78],keys:/category|categor|product|producto|cart|carrito/i},
    {id:'orders',label:'PEDIDOS',x:-1.1,y:-2.0,z:.35,color:[.96,.75,.39],keys:/order|pedido|checkout|purchase|compra/i},
    {id:'server',label:'SERVIDOR / API',x:1.05,y:-2.0,z:.1,color:[.96,.75,.39],keys:/server|servidor|api|request|route/i},
    {id:'supabase',label:'SUPABASE',x:3.0,y:-1.35,z:.35,color:[.68,.55,.98],keys:/supabase|postgres|postgrest|storage|database|\bdb\b/i},
    {id:'admin',label:'ADMINISTRACIÓN',x:3.55,y:.2,z:.1,color:[.55,.78,1],keys:/admin|superadmin|administracion|panel/i},
    {id:'plans',label:'PLANES / REGISTRO',x:2.8,y:1.65,z:.3,color:[.55,.78,1],keys:/plan|planes|register|registro|subscription|suscripcion/i},
    {id:'approvals',label:'APROBACIONES',x:1.0,y:2.05,z:.1,color:[.96,.75,.39],keys:/approv|aprob|pending/i},
    {id:'staff',label:'PERSONAL',x:-1.2,y:2.0,z:.25,color:[.55,.78,1],keys:/staff|personal|employee|empleado|team/i}
  ];
  const flowEdges = [['customer','store'],['customer','google'],['google','server'],['store','products'],['products','orders'],['orders','server'],['server','supabase'],['server','admin'],['plans','server'],['approvals','server'],['staff','admin']];
  const dynamicStores = new Map();
  const dynamicUsers = new Map();
  const byId = id => systems.find(s => s.id === id);
  const core = {x:0,y:0,z:0};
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
    if (dynamicStores.size >= 100) {
      const oldest = dynamicStores.keys().next().value;
      const oldId = 'store:' + oldest;
      const oldUsers = [...dynamicUsers.entries()].filter(([, value]) => value.storeId === oldId).map(([key]) => key);
      oldUsers.forEach(key => removeUserNode(key));
      const index = systems.findIndex(item => item.id === oldId);
      if (index >= 0) systems.splice(index, 1);
      dynamicStores.delete(oldest);
      for (let i = flowEdges.length - 1; i >= 0; i--) if (flowEdges[i][0] === oldId || flowEdges[i][1] === oldId) flowEdges.splice(i, 1);
    }
    const angle = (stableHash(slug) / 4294967296) * Math.PI * 2;
    node = { id, label: String(name || slug).slice(0, 28), x: Math.cos(angle) * 4.15, y: Math.sin(angle) * 2.45, z: .48, color, kind: 'store', status: resolvedStatus };
    systems.push(node);
    dynamicStores.set(slug, node);
    flowEdges.push([id, 'products']);
    return node;
  }
  function removeUserNode(flowId) {
    const id = 'user:' + flowId;
    const index = systems.findIndex(item => item.id === id);
    if (index >= 0) systems.splice(index, 1);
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
    while (dynamicUsers.size >= 128) removeUserNode(dynamicUsers.keys().next().value);
    const index = dynamicUsers.size;
    const angle = (stableHash(flowId) / 4294967296) * Math.PI * 2;
    const radius = .52 + (index % 3) * .12;
    const userLabel = actorUserId ? 'USUARIO · ' + actorUserId.slice(0, 6).toUpperCase() : 'USUARIO / SESIÓN · ' + sessionId.slice(0, 6).toUpperCase();
    node = { id: 'user:' + flowId, label: userLabel, x: storeNode.x + Math.cos(angle) * radius, y: storeNode.y + Math.sin(angle) * radius, z: storeNode.z + .32, color: [.40,1,.86], kind: 'user', sessionId, flowId };
    systems.push(node);
    dynamicUsers.set(flowId, { storeId: storeNode.id, node });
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
    return;
  }
  gl.useProgram(program);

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
    const rotateY=new Float32Array([c,0,-s,0, 0,1,0,0, s,0,c,0, 0,0,-9.2,1]);
    const rotateX=new Float32Array([1,0,0,0, 0,cx,sx,0, 0,-sx,cx,0, 0,0,0,1]);
    return multiply(rotateX,rotateY);
  }

  const golden=Math.PI*(3-Math.sqrt(5)),neurons=[],edges=[],coreShell=[];
  for(let i=0;i<260;i++){
    const side=i%2===0?-1:1,index=Math.floor(i/2);
    const y=1-(index/129)*2,r=Math.sqrt(Math.max(0,1-y*y)),t=golden*index;
    const fold=1+.075*Math.sin(t*5+y*12)+.035*Math.cos(t*9-y*7);
    const lateral=.16+r*Math.cos(t)*.76*fold;
    const depth=r*Math.sin(t)*.82*fold;
    neurons.push({x:side*lateral,y:y*.96,z:depth,phase:(i%23)/23});
  }
  for(let i=0;i<neurons.length;i++){
    const near=[];
    for(let j=i+1;j<neurons.length;j++){
      const a=neurons[i],b=neurons[j],d=(a.x-b.x)**2+(a.y-b.y)**2+(a.z-b.z)**2;
      if(d<.105) near.push([j,d]);
    }
    near.sort((a,b)=>a[1]-b[1]).slice(0,4).forEach(v=>edges.push([i,v[0]]));
  }
  for(let i=0;i<90;i++){
    const side=i%2===0?-1:1,index=Math.floor(i/2);
    const y=1-(index/44)*2,r=Math.sqrt(Math.max(0,1-y*y)),t=golden*index;
    const fold=1+.05*Math.sin(t*5+y*12);
    coreShell.push({x:side*(.05+r*Math.cos(t)*.27*fold),y:y*.34,z:r*Math.sin(t)*.29*fold});
  }

  let width=1,height=1,dpr=1,rotation=0,lastFrame=0,raf=0,resizeObserver=null;
  let pulses=[],seen=new Set(),sessions=new Map(),latestBySession=new Map(),hitTargets=[],selectedSession=null;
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
    pulses.push({a:{...a},b:{...b},from,to,type:type||'flow',t:0,duration:type==='threat'?2.3:1.7});
    if(pulses.length>180)pulses.splice(0,pulses.length-180);
  }
  function ingest(events,threats,dbEvents,stores){
    for(const store of stores){
      if(store&&typeof store.id==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(store.id))ensureStoreNode(store.id,store.name,store.status);
    }
    for(const item of events.slice().reverse()){
      if(!item?.id)continue;
      const key='event:'+item.id;if(seen.has(key))continue;seen.add(key);
      const sessionId=String(item.session||'');
      const storeSlug=typeof item.store==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(item.store)?item.store:null;
      const storeNode=storeSlug?ensureStoreNode(storeSlug,item.storeName,item.storeStatus):null;
      if(['store_registration_pending','store_approved','store_rejected','store_deleted'].includes(item.event)){
        if(item.event==='store_registration_pending'){
          pulse(storeNode?.id||'plans','approvals','flow');
          pulse('approvals','admin','flow');
        }else{
          pulse('admin','approvals','flow');
          if(storeNode)pulse('approvals',storeNode.id,item.event==='store_approved'?'flow':'threat');
          else pulse('approvals','server',item.event==='store_approved'?'flow':'threat');
        }
        pulse('admin','server','flow');
        pulse('server','supabase','db');
        pulse('supabase','core','db');
        continue;
      }
      const flowId=sessionId?(storeSlug?storeSlug+':'+sessionId:sessionId):'';
      const userNode=sessionId&&storeNode?ensureUserNode(flowId,sessionId,storeNode,item.actorUserId):null;
      let target=null;
      if(storeNode){
        if(item.event==='page_view')target=storeNode.id;
        else if(['category_view','product_view','product_modal','cart_open'].includes(item.event))target='products';
        else if(['order_start','order_submitted','checkout_error'].includes(item.event))target='orders';
        else if(item.origin==='server'&&/^order_/.test(String(item.event||'')))target='server';
      }
      if(!target)target=eventsToSystem([item.event,item.route].filter(Boolean).join(' '));
      if(!target)continue;
      if(sessionId){
        const previous=latestBySession.get(flowId);
        if(previous)pulse(previous,target,'flow');
        else if(userNode&&storeNode){pulse(userNode.id,storeNode.id,'flow');if(target!==storeNode.id)pulse(storeNode.id,target,'flow');}
        // Recorrido real de telemetría: etapa de tienda -> API -> registro Supabase -> Centinela.
        if(target!=='server')pulse(target,'server','flow');
        pulse('server','supabase',item.origin==='server'?'db':'flow');
        pulse('supabase','core','db');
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
        session.category=item.category||null;
        session.productId=item.productId||null;
        session.history.push({event:session.lastEvent,timestamp:item.timestamp,route:session.route,store:session.store,storeName:session.storeName});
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
      if(origin){pulse(origin,'server','threat');pulse('server','core','threat');}
      else pulse('server','core','threat');
    }
    for(const item of dbEvents.slice().reverse()){
      if(!item?.id)continue;
      const key='db:'+item.id;if(seen.has(key))continue;seen.add(key);
      pulse('server','supabase',item.severity==='info'?'db':'threat');
      pulse('supabase','core',item.severity==='info'?'db':'threat');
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
    const projection=perspective(Math.PI/4,Math.max(width/height,1.45),.1,60);
    gl.uniformMatrix4fv(locations.mvp,false,multiply(projection,viewMatrix(0)));
    gl.uniform1f(locations.pixelRatio,dpr);

    const lines=[],points=[];
    // Anillos tridimensionales estructurales del ecosistema.
    for(let ring=0;ring<3;ring++){
      const rx=ring===0?3.9:ring===1?3.15:2.35, ry=ring===0?2.65:ring===1?2.05:1.55;
      const z=(ring-1)*.28;
      for(let i=0;i<128;i++){
        const a=i/128*Math.PI*2,b=(i+1)/128*Math.PI*2;
        addLine(lines,{x:Math.cos(a)*rx,y:Math.sin(a)*ry,z},{x:Math.cos(b)*rx,y:Math.sin(b)*ry,z},[.20,.53,.65],.25,.8);
      }
    }
    for(const [from,to] of flowEdges){
      const a=byId(from),b=byId(to);
      if(a&&b)addLine(lines,a,b,[.22,.55,.65],.34,.95);
    }
    for(const [a,b] of edges)addLine(lines,neurons[a],neurons[b],[.22,.72,.76],.24,.7);

    // Núcleo cerebral y actividad neuronal volumétrica.
    for(let i=0;i<neurons.length;i++){
      const p=neurons[i],f=.55+.45*Math.sin(now/700+p.phase*6.28);
      addPoint(points,p,[.28,.84,.84],1.7+f*1.2,.48+f*.45);
    }
    for(const p of coreShell)addPoint(points,p,[.52,.96,.93],2.5,.68);
    addPoint(points,{x:0,y:0,z:0},[.82,1,1],15,.95);
    addPoint(points,{x:0,y:0,z:0},[.25,.9,.9],30,.18);

    for(const n of systems){
      const active=pulses.some(p=>p.from===n.id||p.to===n.id);
      addPoint(points,n,n.color,active?12:8,active ? .98 : .82);
      if(n.kind!=='user')hitTargets.push({id:n.id,point:n,r:20});
    }
    // Cada nodo dinámico de usuario representa una sesión real asociada a una tienda.
    for(const [flowId,record] of dynamicUsers){
      const session=sessions.get(flowId);
      if(!session||nowTime()-session.lastSeen>5*60*1000){removeUserNode(flowId);continue;}
      hitTargets.push({id:flowId,point:record.node,r:22,session:true});
    }
    // Impulsos interpolados entre sistemas a partir de eventos recibidos.
    for(let i=pulses.length-1;i>=0;i--){
      const p=pulses[i];p.t+=dt/(reducedMotion?p.duration*2:p.duration);
      if(p.t>=1){pulses.splice(i,1);continue;}
      const t=p.t*p.t*(3-2*p.t);
      const point={x:p.a.x+(p.b.x-p.a.x)*t,y:p.a.y+(p.b.y-p.a.y)*t,z:p.a.z+(p.b.z-p.a.z)*t};
      const color=p.type==='threat'?[1,.24,.39]:p.type==='db'?[.72,.57,1]:[.36,1,.88];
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
    const c=1,s=0;
    const x=p.x*c+p.z*s,z=-p.x*s+p.z*c;
    const y=p.y*Math.cos(-.12)-z*Math.sin(-.12);
    const zz=p.y*Math.sin(-.12)+z*Math.cos(-.12)-9.2;
    const f=1/Math.tan(Math.PI/8),aspect=Math.max(width/height,1.45);
    const ndcX=(x*f/aspect)/(-zz),ndcY=(y*f)/(-zz);
    return {x:(ndcX+1)*width/2,y:(1-ndcY)*height/2};
  }
  function drawLabels(){
    const host=canvas.parentElement;
    if(!host)return;
    let layer=host.querySelector('.sentinel-webgl-labels');
    if(!layer){
      layer=document.createElement('div');layer.className='sentinel-webgl-labels';
      layer.setAttribute('aria-hidden','true');
      Object.assign(layer.style,{position:'absolute',inset:'0',pointerEvents:'none',overflow:'hidden'});
      host.appendChild(layer);
    }
    if(layer.childElementCount!==systems.length){
      layer.replaceChildren();
      systems.forEach(n=>{
        const el=document.createElement('span');el.dataset.system=n.id;
        el.textContent=n.label;
        Object.assign(el.style,{position:'absolute',font:'700 8px system-ui',letterSpacing:'.04em',color:'#C8E2EA',whiteSpace:'nowrap',textShadow:'0 1px 5px #061421'});
        layer.appendChild(el);
      });
    }
    for(const el of layer.children){
      const n=byId(el.dataset.system);if(!n)continue;
      const p=projectToScreen(n);
      el.style.transform='translate(-50%, 0)';
      el.style.left=p.x+'px';el.style.top=(p.y+11)+'px';
    }
  }

  function handleCanvasClick(event){
    const rect=canvas.getBoundingClientRect(),x=event.clientX-rect.left,y=event.clientY-rect.top;
    let found=null,best=Infinity;
    for(const hit of hitTargets){
      const p=projectToScreen(hit.point),d=Math.hypot(x-p.x,y-p.y);
      if(d<hit.r&&d<best){found=hit;best=d;}
    }
    if(!found)return;
    if(found.session){
      selectedSession=found.id;
      const session=sessions.get(found.id);
      window.dispatchEvent(new CustomEvent('sentinela:session-select',{detail:{
        sessionId:session?.sessionId||found.id,flowId:found.id,session:session?{...session,history:session.history.slice().reverse()}:null
      }}));
    }else{
      const system=byId(found.id);
      window.dispatchEvent(new CustomEvent('sentinela:system-select',{detail:{systemId:found.id,system:system?.label||found.id}}));
    }
  }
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
    update(events,threats,dbEvents,stores){
      ingest(Array.isArray(events)?events:[],Array.isArray(threats)?threats:[],Array.isArray(dbEvents)?dbEvents:[],Array.isArray(stores)?stores:[]);
      const status=document.getElementById('sentinelMapMeta');
      if(status)status.textContent=(threats||[]).length
        ?'CEREBRO 3D ACTIVO · '+threats.length+' ALERTAS REALES'
        :'CEREBRO 3D · TELEMETRÍA EN TIEMPO REAL';
    },
    reset(){pulses=[];seen.clear();latestBySession.clear();sessions.clear();selectedSession=null;for(const id of [...dynamicUsers.keys()])removeUserNode(id);for(const [slug] of dynamicStores){const id='store:'+slug;const index=systems.findIndex(node=>node.id===id);if(index>=0)systems.splice(index,1);}dynamicStores.clear();for(let i=flowEdges.length-1;i>=0;i--)if(flowEdges[i][0].startsWith('store:')||flowEdges[i][1].startsWith('store:'))flowEdges.splice(i,1);},
    renderer:'webgl-3d'
  };
})();