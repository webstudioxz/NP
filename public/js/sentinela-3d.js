// Sentinela Neural 3D — representación de eventos observados, no tráfico simulado.
(() => {
  'use strict';
  if (window.Sentinela3D) return;
  const canvas = document.getElementById('sentinelNeuralCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) return;
  const nodes = [
    {id:'visitor',label:'VISITANTE',x:-4.3,y:0,z:0,kind:'route'},
    {id:'home',label:'INICIO',x:-3.25,y:1.05,z:.15,kind:'route'},
    {id:'category',label:'CATEGORÍA',x:-2.25,y:.25,z:.45,kind:'route'},
    {id:'product',label:'PRODUCTO',x:-1.15,y:-.8,z:.2,kind:'route'},
    {id:'cart',label:'CARRITO',x:.05,y:.65,z:.4,kind:'route'},
    {id:'order',label:'PEDIDO',x:1.15,y:-.35,z:.2,kind:'route'},
    {id:'server',label:'SERVIDOR',x:2.45,y:.85,z:.1,kind:'infra'},
    {id:'supabase',label:'SUPABASE',x:3.75,y:-.05,z:.2,kind:'db'},
    {id:'attacker',label:'ORIGEN AMENAZA',x:-4.15,y:-1.55,z:-.1,kind:'threat'}
  ];
  const neural=[],golden=Math.PI*(3-Math.sqrt(5));
  for(let i=0;i<116;i++){
    const y=1-(i/115)*2,r=Math.sqrt(Math.max(0,1-y*y)),theta=golden*i;
    neural.push({x:Math.cos(theta)*r*1.65,y:y*1.08,z:Math.sin(theta)*r*.88,phase:(i%13)/13});
  }
  const edges=[];
  for(let i=0;i<neural.length;i++){
    const near=neural.map((p,j)=>({j,d:(p.x-neural[i].x)**2+(p.y-neural[i].y)**2+(p.z-neural[i].z)**2}))
      .filter(v=>v.j!==i).sort((a,b)=>a.d-b.d).slice(0,3);
    for(const v of near)if(i<v.j)edges.push([i,v.j]);
  }
  const routeByEvent={page_view:'home',category_view:'category',product_view:'product',product_modal:'product',cart_open:'cart',order_start:'order',order_submitted:'order',checkout_error:'order'};
  let width=1,height=1,dpr=1,rotation=0,lastFrame=0,particles=[],seen=new Set(),latestBySession=new Map(),sessionStates=new Map(),hitTargets=[],selectedSession=null,resizeObserver;
  function resize(){
    const rect=canvas.getBoundingClientRect();dpr=Math.min(window.devicePixelRatio||1,2);
    width=Math.max(1,rect.width);height=Math.max(1,rect.height);
    canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);ctx.setTransform(dpr,0,0,dpr,0,0);
  }
  function project(p){
    const cos=Math.cos(rotation*.18),sin=Math.sin(rotation*.18),x=p.x*cos-p.z*sin,z=p.x*sin+p.z*cos;
    const camera=9.2,scale=Math.min(width/9.3,height/5),perspective=camera/(camera-z);
    return{x:width*.5+x*scale*perspective,y:height*.51-p.y*scale*perspective,z,scale:perspective};
  }
  function drawLine(a,b,color,alpha=1,lineWidth=1){
    const p=project(a),q=project(b);ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(q.x,q.y);
    ctx.strokeStyle=color;ctx.globalAlpha=alpha;ctx.lineWidth=lineWidth;ctx.stroke();ctx.globalAlpha=1;
  }
  function addParticle(from,to,type='flow'){
    const a=nodes.find(n=>n.id===from),b=nodes.find(n=>n.id===to);if(!a||!b)return;
    particles.push({from:a,to:b,type,t:0,duration:type==='threat'?2.1:1.7});
    if(particles.length>180)particles=particles.slice(-180);
  }
  function ingest(events,threats,dbEvents){
    for(const item of (events||[]).slice().reverse()){
      if(!item.id||seen.has(item.id))continue;seen.add(item.id);
      const stage=routeByEvent[item.event];if(!stage)continue;
      const from=latestBySession.get(item.session)||'visitor';
      addParticle(from,stage,'flow');addParticle(stage,'server','flow');addParticle('server','supabase','flow');
      latestBySession.set(item.session,stage);
      const session=sessionStates.get(item.session)||{id:item.session,history:[]};
      session.stage=stage;session.lastSeen=Date.parse(item.timestamp)||Date.now();session.lastEvent=item.event;
      session.route=item.route||'/';session.store=item.store||null;session.category=item.category||null;session.productId=item.productId||null;
      session.history.push({event:item.event,timestamp:item.timestamp,route:session.route,store:session.store});
      if(session.history.length>24)session.history.shift();sessionStates.set(item.session,session);
    }
    for(const item of (threats||[]).slice().reverse()){
      const id='threat-'+item.id;if(seen.has(id))continue;seen.add(id);
      addParticle('attacker','server','threat');addParticle('server','supabase','threat');
    }
    for(const item of (dbEvents||[]).slice().reverse()){
      const id='dbaccess-'+item.id;if(seen.has(id))continue;seen.add(id);
      addParticle('server','supabase',item.severity==='info'?'db':'threat');
    }
    if(seen.size>6000)seen=new Set([...seen].slice(-3000));
    document.getElementById('sentinelMapEmpty')?.classList.toggle('is-hidden',seen.size>0);
  }
  function drawNode(p,label,color,radius,glow=true){
    const q=project(p),r=Math.max(2,radius*q.scale);
    if(glow){ctx.beginPath();ctx.arc(q.x,q.y,r*3.6,0,Math.PI*2);ctx.fillStyle=color;ctx.globalAlpha=.12;ctx.fill();ctx.globalAlpha=1;}
    ctx.beginPath();ctx.arc(q.x,q.y,r,0,Math.PI*2);ctx.fillStyle=color;ctx.fill();
    ctx.beginPath();ctx.arc(q.x-r*.28,q.y-r*.28,Math.max(1,r*.24),0,Math.PI*2);ctx.fillStyle='rgba(255,255,255,.8)';ctx.fill();
    if(label){ctx.font='700 9px system-ui,sans-serif';ctx.textAlign='center';ctx.fillStyle='#C2DDE7';ctx.globalAlpha=.9;ctx.fillText(label,q.x,q.y+r+14);ctx.globalAlpha=1;}
  }
  function render(now){
    const host=canvas.parentElement;
    if(document.hidden || !host || host.offsetParent===null){lastFrame=now;requestAnimationFrame(render);return;}
    const dt=Math.min(.05,(now-lastFrame)/1000||0);lastFrame=now;rotation+=dt*.22;ctx.clearRect(0,0,width,height);
    for(const [a,b] of edges)drawLine(neural[a],neural[b],'#3C9FB7',.12,.7);
    const ordered=neural.map(p=>({p,z:project(p).z})).sort((a,b)=>a.z-b.z);
    for(const item of ordered){const pulse=.65+.35*Math.sin(now/850+item.p.phase*6.28);drawNode(item.p,'','rgba(84,205,218,'+(.45+.3*pulse)+')',1.35+pulse*.5,false);}
    const routeEdges=[['visitor','home'],['home','category'],['category','product'],['product','cart'],['cart','order'],['order','server'],['server','supabase']];
    for(const [from,to] of routeEdges)drawLine(nodes.find(n=>n.id===from),nodes.find(n=>n.id===to),'#5C9FB7',.34,1.15);
    drawLine(nodes.find(n=>n.id==='attacker'),nodes.find(n=>n.id==='server'),'#E35D78',.3,1.1);
    hitTargets=[];
    for(const n of nodes){
      const color=n.kind==='threat'?'#FF657B':n.kind==='db'?'#A78BFA':n.kind==='infra'?'#F4C56A':'#56D7C8';
      drawNode(n,n.label,color,n.kind==='route'?3.2:4.1,true);
    }
    for(const [sessionId,session] of sessionStates){
      if(Date.now()-session.lastSeen>5*60*1000)continue;
      const base=nodes.find(n=>n.id===session.stage)||nodes[0];
      let hash=0;for(let i=0;i<sessionId.length;i++)hash=(hash*31+sessionId.charCodeAt(i))|0;
      const offset=(Math.abs(hash)%1000)/999-.5;
      const point={x:base.x+.18,y:base.y+offset*.82,z:base.z+.55};
      drawLine(base,point,selectedSession===sessionId?'#FFFFFF':'#65D9D0',.65,selectedSession===sessionId?2:1.2);
      const q=project(point),color=selectedSession===sessionId?'#FFFFFF':'#65E6D8';
      drawNode(point,'U-'+sessionId.slice(0,4),color,selectedSession===sessionId?5.4:4.2,true);
      hitTargets.push({id:sessionId,x:q.x,y:q.y,r:Math.max(13,12*q.scale)});
    }
    for(let i=particles.length-1;i>=0;i--){
      const p=particles[i];p.t+=dt/p.duration;if(p.t>=1){particles.splice(i,1);continue;}
      const t=p.t*p.t*(3-2*p.t),pos={x:p.from.x+(p.to.x-p.from.x)*t,y:p.from.y+(p.to.y-p.from.y)*t,z:p.from.z+(p.to.z-p.from.z)*t};
      const q=project(pos),color=p.type==='threat'?'#FF536F':p.type==='db'?'#B99CFF':'#65E6F1';
      ctx.beginPath();ctx.arc(q.x,q.y,p.type==='threat'?4.2:3.1,0,Math.PI*2);ctx.fillStyle=color;ctx.shadowColor=color;ctx.shadowBlur=18;ctx.fill();ctx.shadowBlur=0;
      ctx.beginPath();ctx.arc(q.x,q.y,p.type==='threat'?10:7,0,Math.PI*2);ctx.strokeStyle=color;ctx.globalAlpha=(1-p.t)*.45;ctx.lineWidth=1.2;ctx.stroke();ctx.globalAlpha=1;
    }
    requestAnimationFrame(render);
  }
  canvas.addEventListener('click',event=>{
    const rect=canvas.getBoundingClientRect(),x=event.clientX-rect.left,y=event.clientY-rect.top;
    let match=null,best=Infinity;
    for(const hit of hitTargets){const d=Math.hypot(x-hit.x,y-hit.y);if(d<hit.r&&d<best){match=hit;best=d;}}
    if(!match)return;
    selectedSession=match.id;
    const session=sessionStates.get(match.id);
    window.dispatchEvent(new CustomEvent('sentinela:session-select',{detail:{sessionId:match.id,session:session?{...session,history:session.history.slice().reverse()}:null}}));
  });
  resize();
  if('ResizeObserver' in window){resizeObserver=new ResizeObserver(resize);resizeObserver.observe(canvas.parentElement);}else window.addEventListener('resize',resize);
  requestAnimationFrame(render);
  window.Sentinela3D={update(events,threats,dbEvents){
    ingest(Array.isArray(events)?events:[],Array.isArray(threats)?threats:[],Array.isArray(dbEvents)?dbEvents:[]);
    const status=document.getElementById('sentinelMapMeta');
    if(status)status.textContent=(threats||[]).length?'RED NEURONAL · '+threats.length+' ALERTAS RECIENTES':'RED NEURONAL · FLUJO EN VIVO';
  },reset(){particles=[];seen.clear();latestBySession.clear();sessionStates.clear();selectedSession=null;}};
})();
