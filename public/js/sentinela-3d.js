// Centinela — cerebro neuronal central con órbitas de sistemas reales.
// Las órbitas son componentes del ecosistema; solo los eventos recibidos generan impulsos.
(() => {
  'use strict';
  if (window.Sentinela3D) return;
  const canvas = document.getElementById('sentinelNeuralCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) return;

  const systems = [
    { id:'google', label:'GOOGLE LOGIN', x:-3.25, y:1.55, z:.15, color:'#8CC7FF', kind:'auth', keys:['google','oauth','login','auth','sign_in','signin'] },
    { id:'store', label:'TIENDAS', x:-3.65, y:.05, z:.5, color:'#59D8C9', kind:'store', keys:['store','tienda','page_view','home'] },
    { id:'products', label:'PRODUCTOS', x:-2.8, y:-1.45, z:.15, color:'#59D8C9', kind:'store', keys:['product','producto','category','categoria','cart','carrito'] },
    { id:'orders', label:'PEDIDOS', x:-1.15, y:-2.05, z:.35, color:'#F4C56A', kind:'orders', keys:['order','pedido','checkout','purchase','compra'] },
    { id:'server', label:'SERVIDOR', x:1.05, y:-2.0, z:.1, color:'#F4C56A', kind:'infra', keys:['server','servidor','api','request','route'] },
    { id:'supabase', label:'SUPABASE', x:3.0, y:-1.35, z:.35, color:'#A78BFA', kind:'db', keys:['supabase','postgres','postgrest','storage','database','db'] },
    { id:'admin', label:'ADMINISTRACIÓN', x:3.55, y:.2, z:.1, color:'#8CC7FF', kind:'admin', keys:['admin','superadmin','administracion','panel'] },
    { id:'plans', label:'PLANES / REGISTRO', x:2.8, y:1.65, z:.3, color:'#8CC7FF', kind:'account', keys:['plan','planes','register','registro','subscription','suscripcion'] },
    { id:'approvals', label:'APROBACIONES', x:1.0, y:2.05, z:.1, color:'#F4C56A', kind:'admin', keys:['approval','aprobacion','approve','approved','pending'] },
    { id:'staff', label:'PERSONAL', x:-1.2, y:2.0, z:.25, color:'#8CC7FF', kind:'admin', keys:['staff','personal','employee','empleado','team'] }
  ];
  const core = { x:0, y:0, z:0 };
  const neural = [], edges = [], golden = Math.PI * (3 - Math.sqrt(5));
  for (let i=0;i<210;i++) {
    const y=1-(i/209)*2, r=Math.sqrt(Math.max(0,1-y*y)), theta=golden*i;
    neural.push({x:Math.cos(theta)*r*1.12,y:y*.9,z:Math.sin(theta)*r*.78,phase:(i%19)/19});
  }
  for (let i=0;i<neural.length;i++) {
    const near=neural.map((p,j)=>({j,d:(p.x-neural[i].x)**2+(p.y-neural[i].y)**2+(p.z-neural[i].z)**2}))
      .filter(v=>v.j!==i).sort((a,b)=>a.d-b.d).slice(0,4);
    for (const v of near) if(i<v.j) edges.push([i,v.j]);
  }
  const eventTargets = [
    [/category|categor|product|producto|cart|carrito/i,'products'],
    [/order|pedido|checkout|purchase|compra/i,'orders'],
    [/google|oauth|login|auth|sign.?in/i,'google'],
    [/register|registro|plan|subscription|suscrip/i,'plans'],
    [/approv|aprob|pending/i,'approvals'],
    [/staff|personal|employee|empleado/i,'staff'],
    [/admin|panel/i,'admin'],
    [/supabase|postgres|postgrest|storage|database|\bdb\b/i,'supabase'],
    [/server|servidor|api|request|route/i,'server'],
    [/store|tienda|page_view|home/i,'store']
  ];
  const targetFor = value => {
    const raw=String(value||'');
    const hit=eventTargets.find(([re])=>re.test(raw));
    return hit ? hit[1] : null;
  };
  let width=1,height=1,dpr=1,rotation=0,lastFrame=0,particles=[],seen=new Set();
  let sessions=new Map(),latestBySession=new Map(),hitTargets=[],selectedSession=null,resizeObserver,raf=0;
  const nodeById=id=>systems.find(n=>n.id===id);
  function resize(){
    const rect=canvas.getBoundingClientRect(); dpr=Math.min(window.devicePixelRatio||1,2);
    width=Math.max(1,rect.width);height=Math.max(1,rect.height);
    canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);
    ctx.setTransform(dpr,0,0,dpr,0,0);
  }
  function project(p){
    const c=Math.cos(rotation*.12),s=Math.sin(rotation*.12),x=p.x*c-p.z*s,z=p.x*s+p.z*c;
    const camera=10.5,scale=Math.min(width/9.7,height/6.3),perspective=camera/(camera-z);
    return {x:width*.5+x*scale*perspective,y:height*.5-p.y*scale*perspective,z,scale:perspective};
  }
  function line(a,b,color,alpha=1,w=1){
    const p=project(a),q=project(b);ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(q.x,q.y);
    ctx.strokeStyle=color;ctx.globalAlpha=alpha;ctx.lineWidth=w;ctx.stroke();ctx.globalAlpha=1;
  }
  function pulse(from,to,type='flow'){
    const a=from==='core'?core:nodeById(from),b=to==='core'?core:nodeById(to);
    if(!a||!b)return;
    particles.push({a,b,type,t:0,duration:type==='threat'?2.25:1.65,phase:.12});
    if(particles.length>240)particles.splice(0,particles.length-240);
  }
  function ingest(events=[],threats=[],dbEvents=[]){
    for(const item of [...events].reverse()){
      if(!item?.id||seen.has('e-'+item.id))continue;seen.add('e-'+item.id);
      const target=targetFor(item.event),sessionId=String(item.session||'');
      if(!target)continue;
      pulse(latestBySession.get(sessionId)||'store',target,'flow');pulse(target,'core','flow');
      pulse('core','server','flow');
      if(sessionId){
        latestBySession.set(sessionId,target);
        const session=sessions.get(sessionId)||{id:sessionId,history:[]};
        session.stage=target;session.lastSeen=Date.parse(item.timestamp)||Date.now();
        session.lastEvent=String(item.event||'event');session.route=item.route||'/';
        session.store=item.store||null;session.category=item.category||null;session.productId=item.productId||null;
        session.history.push({event:session.lastEvent,timestamp:item.timestamp,route:session.route,store:session.store});
        if(session.history.length>30)session.history.shift();sessions.set(sessionId,session);
      }
    }
    for(const item of [...threats].reverse()){
      if(!item?.id||seen.has('t-'+item.id))continue;seen.add('t-'+item.id);
      pulse('admin','core','threat');pulse('core','server','threat');
      if(item.origin==='supabase'||/supabase|postgres|postgrest|storage/i.test(String(item.type||'')))pulse('core','supabase','threat');
    }
    for(const item of [...dbEvents].reverse()){
      if(!item?.id||seen.has('d-'+item.id))continue;seen.add('d-'+item.id);
      pulse('core','supabase',item.severity==='info'?'db':'threat');
    }
    if(seen.size>7000)seen=new Set([...seen].slice(-3500));
    document.getElementById('sentinelMapEmpty')?.classList.toggle('is-hidden',seen.size>0);
  }
  function glow(x,y,r,color,alpha=.16){
    const g=ctx.createRadialGradient(x,y,0,x,y,r);g.addColorStop(0,color.replace(')',','+alpha+')').replace('rgb','rgba'));g.addColorStop(1,'rgba(0,0,0,0)');
    ctx.fillStyle=g;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();
  }
  function drawSphere(now){
    const ordered=neural.map((p,i)=>({p,i,z:project(p).z})).sort((a,b)=>a.z-b.z);
    for(const {p} of ordered){
      const q=project(p),v=.55+.45*Math.sin(now/680+p.phase*6.28);
      ctx.beginPath();ctx.arc(q.x,q.y,1.05+v*.8,0,Math.PI*2);
      ctx.fillStyle='rgba(91,220,220,'+(.38+v*.48)+')';ctx.fill();
    }
    for(const [a,b] of edges){
      const p=project(neural[a]),q=project(neural[b]);
      ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(q.x,q.y);
      ctx.strokeStyle='rgba(71,185,201,.16)';ctx.lineWidth=.65;ctx.stroke();
    }
    const c=project(core);
    glow(c.x,c.y,95,'rgb(70,220,225)',.22);
    ctx.beginPath();ctx.ellipse(c.x,c.y,43,32,Math.sin(now/4000)*.08,0,Math.PI*2);
    ctx.fillStyle='rgba(25,111,135,.34)';ctx.fill();ctx.strokeStyle='rgba(142,239,236,.8)';ctx.lineWidth=1.3;ctx.stroke();
    ctx.beginPath();ctx.arc(c.x,c.y,20+Math.sin(now/420)*2,0,Math.PI*2);
    ctx.fillStyle='rgba(100,231,226,.23)';ctx.fill();ctx.strokeStyle='rgba(185,255,250,.9)';ctx.stroke();
    ctx.font='800 9px system-ui';ctx.textAlign='center';ctx.fillStyle='#D8FFFF';ctx.fillText('CENTINELA',c.x,c.y+58);
  }
  function drawSystem(n,now){
    const q=project(n),active=particles.some(p=>p.a===n||p.b===n),r=(n.kind==='db'||n.kind==='infra'?5.5:4.8)*q.scale;
    glow(q.x,q.y,r*5,n.color,active?.22:.09);
    ctx.beginPath();ctx.arc(q.x,q.y,r,0,Math.PI*2);ctx.fillStyle=n.color;ctx.fill();
    ctx.beginPath();ctx.arc(q.x-r*.25,q.y-r*.25,Math.max(1,r*.22),0,Math.PI*2);ctx.fillStyle='#fff';ctx.fill();
    ctx.font='700 8px system-ui';ctx.textAlign='center';ctx.fillStyle='#C8E2EA';ctx.fillText(n.label,q.x,q.y+r+13);
    hitTargets.push({id:n.id,x:q.x,y:q.y,r:Math.max(14,r*2)});
  }
  function render(now){
    const host=canvas.parentElement;
    if(document.hidden||!host||host.offsetParent===null){lastFrame=now;raf=requestAnimationFrame(render);return;}
    const dt=Math.min(.05,(now-lastFrame)/1000||0);lastFrame=now;rotation+=dt*.16;
    ctx.clearRect(0,0,width,height);hitTargets=[];
    // Orbitas estructurales: no representan tráfico hasta que llega telemetría.
    const orbitA=project({x:0,y:0,z:0}),orbitB=project({x:0,y:0,z:0});
    ctx.beginPath();ctx.ellipse(orbitA.x,orbitA.y,Math.min(width*.39,Math.min(width/9.7,height/6.3)*3.85),Math.min(height*.39,Math.min(width/9.7,height/6.3)*2.55),-.12,0,Math.PI*2);
    ctx.strokeStyle='rgba(91,180,202,.22)';ctx.setLineDash([3,7]);ctx.lineWidth=1;ctx.stroke();ctx.setLineDash([]);
    for(const n of systems)line(core,n,'rgba(85,174,194,.25)',.8,.85);
    drawSphere(now);
    for(const n of systems)drawSystem(n,now);
    for(const [id,s] of sessions){
      if(Date.now()-s.lastSeen>5*60*1000)continue;
      const base=nodeById(s.stage)||nodeById('store');
      const point={x:base.x*.91,y:base.y*.91,z:base.z+.48};
      line(base,point,'rgba(105,244,221,.8)',1,1.4);
      const q=project(point),active=id===selectedSession;
      glow(q.x,q.y,25,'rgb(100,244,220)',.2);
      ctx.beginPath();ctx.arc(q.x,q.y,active?5.5:4,0,Math.PI*2);ctx.fillStyle=active?'#fff':'#70F2DD';ctx.fill();
      ctx.font='700 8px system-ui';ctx.textAlign='center';ctx.fillStyle='#D6FFF7';ctx.fillText('SES '+id.slice(0,4),q.x,q.y-10);
      hitTargets.push({id,x:q.x,y:q.y,r:Math.max(14,14*project(point).scale),session:true});
    }
    for(let i=particles.length-1;i>=0;i--){
      const p=particles[i];p.t+=dt/p.duration;if(p.t>=1){particles.splice(i,1);continue;}
      const t=p.t*p.t*(3-2*p.t),pos={x:p.a.x+(p.b.x-p.a.x)*t,y:p.a.y+(p.b.y-p.a.y)*t,z:p.a.z+(p.b.z-p.a.z)*t};
      const q=project(pos),color=p.type==='threat'?'#FF536F':p.type==='db'?'#B99CFF':'#78F5E5';
      glow(q.x,q.y,15,color,.18);
      ctx.beginPath();ctx.arc(q.x,q.y,p.type==='threat'?4.1:3.2,0,Math.PI*2);
      ctx.fillStyle=color;ctx.shadowColor=color;ctx.shadowBlur=17;ctx.fill();ctx.shadowBlur=0;
      ctx.beginPath();ctx.arc(q.x,q.y,7+(1-p.t)*5,0,Math.PI*2);ctx.strokeStyle=color;
      ctx.globalAlpha=(1-p.t)*.48;ctx.lineWidth=1;ctx.stroke();ctx.globalAlpha=1;
    }
    raf=requestAnimationFrame(render);
  }
  canvas.addEventListener('click',event=>{
    const rect=canvas.getBoundingClientRect(),x=event.clientX-rect.left,y=event.clientY-rect.top;
    let match=null,best=Infinity;
    for(const hit of hitTargets){const d=Math.hypot(x-hit.x,y-hit.y);if(d<hit.r&&d<best){match=hit;best=d;}}
    if(!match)return;
    if(match.session){
      selectedSession=match.id;const s=sessions.get(match.id);
      window.dispatchEvent(new CustomEvent('sentinela:session-select',{detail:{sessionId:match.id,session:s?{...s,history:s.history.slice().reverse()}:null}}));
    } else {
      window.dispatchEvent(new CustomEvent('sentinela:system-select',{detail:{systemId:match.id,system:nodeById(match.id)?.label||match.id}}));
    }
  });
  resize();
  if('ResizeObserver'in window){resizeObserver=new ResizeObserver(resize);resizeObserver.observe(canvas.parentElement);}
  else window.addEventListener('resize',resize);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&raf===0){lastFrame=0;raf=requestAnimationFrame(render);}});
  raf=requestAnimationFrame(render);
  window.Sentinela3D={
    update(events,threats,dbEvents){
      ingest(Array.isArray(events)?events:[],Array.isArray(threats)?threats:[],Array.isArray(dbEvents)?dbEvents:[]);
      const status=document.getElementById('sentinelMapMeta');
      if(status)status.textContent=(threats||[]).length?'CEREBRO ACTIVO · '+threats.length+' ALERTAS REALES':'CEREBRO NEURONAL · ESPERANDO SEÑALES REALES';
    },
    reset(){particles=[];seen.clear();latestBySession.clear();sessions.clear();selectedSession=null;}
  };
})();
