// Charts along the click ray.
// One diagnostic chart per active method, plus the comparison, which is always present.
//  - "Methods along the ray": lanes with the point of each active method, its nearest E57 point, the LRP layers
//    (when offered), the E57 point on the ray and the ±T band. Always, for all active methods.
//  - Light-Return Picker: its evidence, i.e. the light returns collected in the picker window (19 × 19 pixels) along
//    the ray, weighted as in the picker, with the mean-shift candidate planes, the distinct layers and the support.
//  - SuperSplat: cumulative opacity along the ray at the clicked pixel, with the point where its rendering depth falls.
//    Available also with the LRP switched off: the camera is rebuilt from the click record.
//  - GS Centers: no chart along the ray; the explanation is the neighbourhood panel.
//  - AutoTriangulate: no chart; its σ stay in the recorded data.
// The service gives the data of the LRP and SuperSplat charts (lrp_profile.py: same Gaussians and DLL as the frozen
// picker, without calling it), on request and after the click; if data are missing, a message, never an endless wait.
// Everything is in project units (those of the scene file), without conversions, with the digits set in Options.
// Presentation only: no recorded data change. Wheel = zoom, drag = pan, double click = reset.
import {epsText} from './np1-ui.mjs';
const SVG='http://www.w3.org/2000/svg';
const sub=(a,b)=>a.map((x,i)=>x-b[i]),dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
const isVec=p=>Array.isArray(p)&&p.length===3&&p.every(Number.isFinite);
function el(tag,attrs={},...children){
  const n=document.createElement(tag);
  for(const [k,v] of Object.entries(attrs)){if(v==null)continue;if(k==='class')n.className=v;else if(k==='text')n.textContent=v;else n.setAttribute(k,v);}
  n.append(...children.filter(Boolean));return n;
}
function svg(tag,attrs={},parent){const n=document.createElementNS(SVG,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,v);parent?.append(n);return n;}
const profiles=new Map();  // scene|click -> {status, data, error}
const METHOD_INK={MedianDepth:'#9aa6ff'};  // same colours as METHODS
const active=(o,key)=>{const q=o.results?.[key];return !!q&&q.status!=='NOT_RUN';};

// click capture for the service: that of the LRP if present, otherwise rebuilt from the record (matrices, pixel, ray)
function captureOf(o){
  if(o.nuovoCapture)return o.nuovoCapture;
  const cam=o.camera,org=o.frame?.origin||[0,0,0];
  if(!Array.isArray(cam?.view)||!Array.isArray(cam?.projection)||!Array.isArray(cam?.model)||!isVec(o.C)||!isVec(o.r)||!Number.isFinite(o.u)||!Number.isFinite(o.v))return null;
  return {job:{id:o.id,dataset:o.name,anchor:'chart'},record:{C:o.C.map((x,i)=>x-org[i]),r:o.r},V:cam.view,P:cam.projection,M:cam.model,
    w:cam.deviceWidth,h:cam.deviceHeight,u:o.u,v:o.v,frame:o.frame};
}
function fetchProfile(view,o){
  const want=[...(active(o,'Nuovo picker')?['window']:[]),...(active(o,'S')?['pixel']:[]),
    ...(active(o,'MedianDepth')?['baselines']:[])];  // baseline pickers on the ray
  if(!want.length)return {status:'none'};
  const key=(o.dataset||'')+'|'+o.id,have=profiles.get(key);
  if(have)return have;
  // the service works on the open scene: a measurement of another scene does not request the profile (no scene change)
  if(o.dataset&&view.state.current?.id&&o.dataset!==view.state.current.id)return {status:'none',error:'this measurement belongs to another scene'};
  // requested after the click has finished: the service must not slow down the measurement
  if(Object.values(o.results||{}).some(q=>q?.status==='PENDING'))return {status:'wait'};
  const cap=captureOf(o);
  if(!cap||!view.state.precision?.profile)return {status:'none',error:'the camera of this click is not in the record (older measurement)'};
  const r={status:'loading'};profiles.set(key,r);
  view.state.precision.profile(o,cap,want).then(d=>{r.status='ok';r.data=d;})
    .catch(e=>{r.status='none';r.error=e.message;}).finally(()=>{if(view.state.records?.current()===o)view.render();});
  return r;
}

// common marks, in project units from zero (LRP point, otherwise the E57 point on the ray)
function model(view,o,rows,T){
  const C=o.C,r=o.r,depthOf=x=>isVec(x)&&isVec(C)&&isVec(r)?dot(sub(x,C),r):null;
  const valid=rows.filter(x=>Number.isFinite(x.depth));
  const lrp=valid.find(x=>x.m.key==='Nuovo picker');
  const fixed=view.state.useE57?.()!==false&&view.state.sameReference?.(o)?o.precisionClick?.fixed_inspector?.xyz:null;
  const e57Ray=depthOf(fixed)??(Number.isFinite(lrp?.refDepth)?lrp.refDepth:null);
  const zero=lrp?.depth??e57Ray??valid[0]?.depth??null;
  if(!Number.isFinite(zero))return null;
  const rel=d=>d-zero;
  const p=o.results?.['Nuovo picker'],lrpApi=view.state.lrp,offered=!!(lrpApi&&p&&lrpApi.eligible?.(o));
  const cur=p?.choice?(Number.isInteger(p.layerIndex)?p.layerIndex:1):0;
  const layers=(offered?lrpApi.candidates(o):[]).map(c=>({index:c.index,depth:depthOf(c.xyz),ratio:c.ratio,used:c.index===cur})).filter(c=>Number.isFinite(c.depth));
  if(!offered&&p?.choice&&isVec(p.first?.xyz))layers.push({index:0,depth:depthOf(p.first.xyz),ratio:1,used:false});
  const zeroLabel=lrp?'the Light-Return Picker point':Number.isFinite(e57Ray)?'the E57 point on the ray':'the '+valid[0].m.name+' point';
  return {zero,rel,valid,lrp,e57Ray,layers,offered,T,zeroLabel};
}
const surface=i=>(['1st','2nd','3rd'][i]||(i+1)+'th')+' surface';
function niceTicks(a,b,n){
  const span=b-a,step0=span/Math.max(1,n),p=Math.pow(10,Math.floor(Math.log10(step0))),step=[1,2,2.5,5,10].map(k=>k*p).find(k=>span/k<=n+.5)||10*p;
  const out=[];for(let t=Math.ceil(a/step)*step;t<=b+1e-9*step;t+=step)out.push(Math.abs(t)<step*1e-9?0:t);
  return {ticks:out,dec:Math.max(0,-Math.floor(Math.log10(step)+1e-9)+(step/p===2.5?1:0))};
}

// draws the charts in `host` (width of the container); big = large panel
function draw(view,o,rows,T,host,{big=false}={}){
  const M=model(view,o,rows,T);
  if(!M){host.append(el('p',{class:'np-muted',text:'The ray charts appear when a method returns a point.'}));return;}
  const prof=fetchProfile(view,o);
  const dig=view.digits(),fu=v=>(v>=0?'+':'')+v.toFixed(dig);
  const W=Math.max(300,(host.clientWidth||view.host.clientWidth||360)-2),left=big?128:96,right=14;
  const lane=big?44:30,chartH=big?240:118;
  // automatic range: points, E57 diamonds, layers, E57 on the ray, ±T band; recomputed until the user zooms
  if(!view.range||view.rangeAuto){view.rangeAuto=true;
    const all=[0,...M.valid.flatMap(v=>[M.rel(v.depth),Number.isFinite(v.refDepth)?M.rel(v.refDepth):null]),
      Number.isFinite(M.e57Ray)?M.rel(M.e57Ray):null].filter(Number.isFinite);
    let lo=Math.min(...all),hi=Math.max(...all);
    // the other surfaces enter the default range only if near; otherwise an arrow at the edge points to them
    const reach=2*Math.max(hi-lo,Number.isFinite(T)?2*T:0);
    for(const l of M.layers){const v=M.rel(l.depth);if(v>=lo-reach&&v<=hi+reach){lo=Math.min(lo,v);hi=Math.max(hi,v);}}
    const pad=Math.max(Number.isFinite(T)?T*1.5:0,(hi-lo)*.15,Math.abs(M.zero)*1e-4,1e-9);
    view.range=[lo-pad,hi+pad];
  }
  const [a,b]=view.range,X=v=>left+(W-left-right)*(v-a)/(b-a),inv=px=>a+(px-left)/(W-left-right)*(b-a);
  const {ticks,dec}=niceTicks(a,b,big?10:5);
  const bandC=Number.isFinite(M.e57Ray)?M.rel(M.e57Ray):0,band=Number.isFinite(T)?[bandC-T,bandC+T]:null;
  const wrap=el('div',{class:'np-rayview'+(big?' big':'')});
  const tip=el('div',{class:'np-tip',hidden:''});
  // the charts of the LRP and of SSV have their depth axis in ε
  const inEps=Number.isFinite(T)&&T>0,E=inEps?niceTicks(a/T,b/T,big?10:5):{ticks,dec},fe=v=>inEps?(v>=0?'+':'−')+Math.abs(v/T).toFixed(1)+' ε':fu(v);
  const common=(s,y0,y1,labels,eps=false)=>{
    svg('rect',{x:left,y:y0,width:W-left-right,height:y1-y0,class:'np-plot'},s);
    if(band){const x0=Math.max(left,X(band[0])),x1=Math.min(W-right,X(band[1]));if(x1>x0)svg('rect',{x:x0,y:y0,width:x1-x0,height:y1-y0,class:'np-band'},s);}
    for(const t0 of eps?E.ticks:ticks){const t=eps&&inEps?t0*T:t0,px=X(t);svg('line',{x1:px,x2:px,y1:y0,y2:y1,class:'np-grid'+(t===0?' zero':'')},s);
      if(labels){const tx=svg('text',{x:px,y:y1+14,class:'np-tick','text-anchor':'middle'},s);tx.textContent=(t>0?'+':'')+(eps?t0.toFixed(E.dec):t.toFixed(dec));}}
    if(eps){const ax=svg('text',{x:(left+W-right)/2,y:y1+27,class:'np-axis','text-anchor':'middle'},s);ax.textContent='depth from '+(M.lrp?'the LRP point':'the first point')+(inEps?' (ε)':' (project units)')+' →';}
    if(Number.isFinite(M.e57Ray)){const v=M.rel(M.e57Ray);if(v>=a&&v<=b)svg('line',{x1:X(v),x2:X(v),y1:y0,y2:y1,class:'np-e57ray'},s);}
  };
  // common interaction: reading, zoom and pan (shared by all charts along the ray)
  const interact=(s,marks,yr,laneSelect)=>{
    const cross=svg('line',{y1:yr[0],y2:yr[1],class:'np-cross',visibility:'hidden'},s);
    s.addEventListener('pointermove',e=>{
      const box=s.getBoundingClientRect(),px=(e.clientX-box.left)*W/box.width,py=(e.clientY-box.top)*s.viewBox.baseVal.height/box.height;
      if(view.drag){view.drag.moved=Math.max(view.drag.moved,Math.abs(e.clientX-view.drag.cx));s.style.cursor='grabbing';return;}
      if(px<left||px>W-right){cross.setAttribute('visibility','hidden');tip.hidden=true;return;}
      cross.setAttribute('x1',px);cross.setAttribute('x2',px);cross.setAttribute('visibility','visible');
      let best=null,bd=10;for(const k of marks){const dx=Math.abs(X(k.v)-px),dy=k.y==null?0:Math.abs(k.y-py)*.5;if(dx+dy<bd){bd=dx+dy;best=k;}}
      const lines=best?best.say():[fe(inv(px))+' from '+M.zeroLabel,'depth '+view.num(M.zero+inv(px))];
      tip.replaceChildren(...lines.map((t,i)=>el(i?'div':'strong',{text:t})));
      const hb=wrap.getBoundingClientRect();tip.hidden=false;tip.style.left=Math.min(e.clientX-hb.left+12,hb.width-200)+'px';tip.style.top=(e.clientY-hb.top+14)+'px';
    });
    s.addEventListener('pointerleave',()=>{cross.setAttribute('visibility','hidden');tip.hidden=true;});
    s.addEventListener('wheel',e=>{e.preventDefault();const box=s.getBoundingClientRect(),c=inv((e.clientX-box.left)*W/box.width),k=e.deltaY>0?1.25:0.8;view.rangeAuto=false;view.range=view.range.map(r=>c+(r-c)*k);view.renderAll();},{passive:false});
    s.addEventListener('pointerdown',e=>{view.drag={cx:e.clientX,range:[...view.range],moved:0};try{s.setPointerCapture(e.pointerId);}catch{}});
    s.addEventListener('pointerup',e=>{
      const drag=view.drag;view.drag=null;s.style.cursor='';if(!drag)return;
      const box=s.getBoundingClientRect();
      if(drag.moved>3){const d=(drag.cx-e.clientX)/box.width*W/(W-left-right)*(b-a);view.rangeAuto=false;view.range=drag.range.map(r=>r+d);view.renderAll();return;}
      laneSelect?.((e.clientY-box.top)*s.viewBox.baseVal.height/box.height);
    });
    s.addEventListener('dblclick',()=>{view.range=null;view.renderAll();});
  };
  const head=title=>el('div',{class:'np-ray-head'},el('strong',{text:title}));  // no subtitles
  const note=(text,cls='')=>el('p',{class:'np-muted np-ray-note '+cls,text});

  // ------------------------------------------------ 1. comparison: methods along the ray (always; last chart)
  let methodsChart=[];
  {
    const laneH=lane*M.valid.length+(big?44:36),s=svg('svg',{width:W,height:laneH,viewBox:`0 0 ${W} ${laneH}`,class:'np-ray np-lanes','aria-label':'Depth along the clicked ray for each active method'});
    const l0=6,l1=6+lane*M.valid.length,marks=[];
    common(s,l0,l1,true);
    const ax=svg('text',{x:(left+W-right)/2,y:laneH-4,class:'np-axis','text-anchor':'middle'},s);ax.textContent='depth · 0 = '+String(M.zeroLabel).replace(/^the /,'').replace('Light-Return Picker point','LRP')+' →';
    const R=big?7:5.5,r2=big?4.5:3.5;
    M.valid.forEach((v,i)=>{
      const y=l0+lane*i+lane/2,g=svg('g',{class:'np-lane'+(o.primary===v.m.key?' sel':'')},s);g.style.setProperty('--ink',v.m.color);
      const name=svg('text',{x:8,y:y+4,class:'np-lane-name'},g);name.textContent=v.m.short;
      svg('line',{x1:left,x2:W-right,y1:y,y2:y,class:'np-lane-line'},g);
      const cls=view.cls(v.e57,T);if(cls)g.style.setProperty('--cls',cls.color);
      const px=M.rel(v.depth);
      if(Number.isFinite(v.refDepth)){const rx=M.rel(v.refDepth);
        if(rx>=a&&rx<=b){if(px>=a&&px<=b)svg('line',{x1:X(px),x2:X(rx),y1:y,y2:y,class:'np-err'+(cls?' cls':'')},g);
          svg('path',{d:`M${X(rx)} ${y-4.5}L${X(rx)+4.5} ${y}L${X(rx)} ${y+4.5}L${X(rx)-4.5} ${y}Z`,class:'np-refmark'+(cls?' cls':'')},g);
          marks.push({v:rx,y,say:()=>[v.m.name+' · nearest E57 point','depth '+view.num(v.refDepth)+' · '+fe(rx)]});}}
      if(v.m.key==='Nuovo picker')for(const L of M.layers){if(L.used)continue;const lx=M.rel(L.depth);
        if(lx<a||lx>b){const s0=lx<a?-1:1,ex=lx<a?left+3:W-right-3;svg('path',{d:`M${ex-5*s0} ${y-5}L${ex} ${y}L${ex-5*s0} ${y+5}`,class:'np-layer-mark rp-out'},g);
          const lt=svg('text',{x:ex-9*s0,y:y-6,class:'np-layer-lab','text-anchor':lx<a?'start':'end'},g);lt.textContent=L.index===1?surface(1)+' '+fe(lx):'';continue;}
        svg('circle',{cx:X(lx),cy:y,r:r2,class:'np-layer-mark'},g);
        const near=X(lx)>W-right-40?'end':X(lx)<left+40?'start':'middle',lt=svg('text',{x:X(lx),y:y-r2-3,class:'np-layer-lab','text-anchor':near},g);const second=M.layers.find(k=>k.index===1&&!k.used),sx=second?M.rel(second.depth):NaN;lt.textContent=L.index===1?surface(1):sx>=a&&sx<=b&&Math.abs(X(sx)-X(lx))<46?'':String(L.index+1);
        marks.push({v:lx,y,say:()=>['LRP · '+surface(L.index),'depth '+view.num(L.depth)+' · '+fe(lx),'evidence '+(Number.isFinite(L.ratio)?L.ratio.toFixed(2):'—')+' of the first surface']});}
      if(px>=a&&px<=b){svg('circle',{cx:X(px),cy:y,r:v.offRay?R-1:R,class:'np-mark'},g);
        marks.push({v:px,y,say:()=>{const c=view.cls(v.e57,T),out=[v.m.name,'depth '+view.num(v.depth)+' · '+fe(px)];
          if(Number.isFinite(v.e57))out.push('E57 distance '+view.num(v.e57)+(c?' ('+epsText(c.ratio)+' · '+c.label+')':''));
          if(Number.isFinite(v.lateral)&&v.lateral>0)out.push('off the ray by '+view.num(v.lateral));return out;}});
      }
      else{const ex=px<a?left+5:W-right-5;svg('path',{d:`M${ex} ${y-5}L${ex+(px<a?-5:5)} ${y}L${ex} ${y+5}Z`,class:'np-mark'},g);}
    });
    if(Number.isFinite(M.e57Ray)){const v=M.rel(M.e57Ray);marks.push({v,y:null,say:()=>['E57 point on the ray (at the clicked pixel)','depth '+view.num(M.e57Ray)+' · '+fe(v),'±T band around it']});}
    interact(s,marks,[l0,l1],py=>{const i=Math.floor((py-l0)/lane);if(i>=0&&i<M.valid.length)view.select(M.valid[i].m.key);});
    methodsChart=[head('Methods along the ray'),s];
  }
  // ------------------------------------------------ charts of the single methods (only if the method is active)
  const msg=what=>prof.status==='loading'||prof.status==='wait'?'Computing '+what+'…':what[0].toUpperCase()+what.slice(1)+' not available: '+(prof.error||'no data');
  const T0=6,T1=chartH-20,Y=v=>T1-(T1-T0)*v;
  const yaxis=(s,label,ticks01)=>{for(const v of ticks01){svg('line',{x1:left-4,x2:W-right,y1:Y(v),y2:Y(v),class:'np-grid h'},s);const tx=svg('text',{x:left-7,y:Y(v)+3.5,class:'np-tick','text-anchor':'end'},s);tx.textContent=String(v);}
    const yl=svg('text',{x:12,y:(T0+T1)/2,class:'np-axis','text-anchor':'middle',transform:`rotate(-90 12 ${(T0+T1)/2})`},s);yl.textContent=label;};
  const vline=(s,v,cls,ink)=>{if(v<a||v>b)return;const l=svg('line',{x1:X(v),x2:X(v),y1:T0,y2:T1,class:cls},s);if(ink)l.style.stroke=ink;};
  // one line of legend under each chart, and the point of the method as a marker on the depth axis
  const legend1=(row,extra)=>el('p',{class:'rp-legend'},...[band?el('span',{class:'k-band'},el('i'),Number.isFinite(M.e57Ray)?'±ε around E57':'±ε around the point'):null,
    Number.isFinite(M.e57Ray)?el('span',{class:'k-ray'},el('i'),'E57 on the ray'):null,row?(()=>{const n=el('span',{class:'k-pt'},el('i'),row.m.short+' point');n.style.setProperty('--ink',row.m.color);return n;})():null,extra?el('span',{class:'k-x'},extra):null]);
  const pointMark=(s,row)=>{const v=M.rel(row.depth);if(v<a||v>b)return;vline(s,v,'np-vline',row.m.color);const c=svg('circle',{cx:X(v),cy:T1,r:big?6:4.5,class:'rp-ptmark'},s);c.style.fill=row.m.color;};
  const lrpRow=M.valid.find(v=>v.m.key==='Nuovo picker'),ssRow=M.valid.find(v=>v.m.key==='S');
  // ---- Light-Return Picker: evidence in its window
  // Record option "automatic layer": during recording the chart (with the other layers) is shown after Stop
  const autoLayer=!!(o.acquisition&&(o.acquisition.autoLayer||o.acquisition.blind)&&view.state.session?.active);
  if(active(o,'Nuovo picker')&&autoLayer)wrap.append(head('LRP · evidence',''),
    el('p',{class:'np-muted',text:'Surfaces shown after Stop.'}));
  else if(active(o,'Nuovo picker')){
    const p=o.results['Nuovo picker'],d=p?.first?.diagnostics??p?.diagnostics??{},ev=prof.status==='ok'?prof.data?.window:null;
    const sub=ev?.status==='OK'?`light returns in its 19 × 19 pixel window, weighted as in the picker · ${ev.returns} returns · ${ev.starts} mean-shift starts · support ${Number.isFinite(d.support)?d.support.toFixed(2):'—'}`:'';
    wrap.append(head('LRP · evidence',sub));
    if(ev?.status==='OK'){
      const s=svg('svg',{width:W,height:chartH+12,viewBox:`0 0 ${W} ${chartH+12}`,class:'np-ray np-evid','aria-label':'Evidence of the Light-Return Picker in its window along the ray'}),marks=[];
      common(s,T0,T1,true,true);yaxis(s,'evidence (0–1)',big?[0,.25,.5,.75,1]:[0,.5,1]);
      // histogram of the weighted returns (normalised to the maximum): light area
      let path='M'+left+','+Y(0);const e=ev.edges,w=ev.weight;
      for(let i=0;i<w.length;i++){const x0=Math.min(W-right,Math.max(left,X(M.rel(e[i])))),x1=Math.min(W-right,Math.max(left,X(M.rel(e[i+1]))));path+=`L${x0.toFixed(1)},${Y(w[i]).toFixed(1)}L${x1.toFixed(1)},${Y(w[i]).toFixed(1)}`;}
      path+=`L${W-right},${Y(0)}Z`;svg('path',{d:path,class:'np-evid-area'},s);
      // candidate planes: all the starts (grey), the distinct layers (pink, with the number), the one in use thicker
      const cur=p?.choice?(Number.isInteger(p.layerIndex)?p.layerIndex:1):0;
      for(const md of ev.modes){const v=M.rel(md.depth);if(v<a||v>b)continue;const isL=md.layer!=null;
        svg('line',{x1:X(v),x2:X(v),y1:Y(Math.max(.04,md.evidence)),y2:T1,class:isL?'np-mode layer'+(md.layer===cur?' used':''):'np-mode'},s);
        if(isL){const y0=Y(Math.max(.04,md.evidence))-3,high=y0<Y(1)+9;  // a number at the top goes beside its line, not over the frame
          const t=svg('text',{x:X(v)+(high?4:0),y:high?Y(1)+9:y0,class:'np-layer-lab'+(md.layer===cur?' used':''),'text-anchor':high?'start':'middle'},s);t.textContent=String(md.layer+1);}
        marks.push({v,y:Y(md.evidence),say:()=>[isL?'LRP · '+surface(md.layer)+(md.layer===cur?' (in use)':''):'Candidate plane (merged into a nearby surface)','depth '+view.num(md.depth)+' · '+fe(v),'evidence '+md.evidence.toFixed(2)+' of the strongest plane']});}
      if(lrpRow)pointMark(s,lrpRow);
      interact(s,marks,[T0,T1]);wrap.append(s,legend1(lrpRow));
      if(ev.inside<0.98)wrap.append(note(`${Math.round(100*(1-ev.inside))}% of the evidence lies outside the plotted depth range.`));
    }else wrap.append(note(ev?.status?'No light returns.':msg('the evidence of the Light-Return Picker')));
  }
  // ---- SuperSplat: opacity at the clicked pixel
  if(active(o,'S')){
    const px=prof.status==='ok'?prof.data?.pixel:null;
    wrap.append(head('SSV · opacity',px?.status==='OK'?`where the Gaussians stop the light of the clicked pixel · ${px.gaussians} Gaussians, ${(px.total*100).toFixed(0)}% of the light stopped · bars scaled: tallest = ${Math.max(...px.light).toFixed(3)} of the light`:''));
    if(px?.status==='OK'){
      const s=svg('svg',{width:W,height:chartH+12,viewBox:`0 0 ${W} ${chartH+12}`,class:'np-ray np-opac','aria-label':'Light stopped by each Gaussian along the clicked pixel and cumulative opacity'}),marks=[];
      common(s,T0,T1,true,true);yaxis(s,'opacity (0–1)',big?[0,.25,.5,.75,1]:[0,.5,1]);
      const bw=big?3:2,kb=0.9/Math.max(1e-9,...px.light),clamp=v=>Math.min(W-right,Math.max(left,v)).toFixed(1);
      let prev=0,path='M'+left+','+Y(0).toFixed(1);
      px.depth.forEach((z,i)=>{const v=M.rel(z),xx=X(v);
        if(v>=a&&v<=b&&px.light[i]>0){const h=Math.max(1,(T1-T0)*px.light[i]*kb);svg('rect',{x:xx-bw/2,y:T1-h,width:bw,height:h,class:'np-bar'},s);marks.push({v,y:T1-h,say:()=>['Light stopped by one Gaussian','depth '+view.num(z)+' · '+fe(v),'light '+px.light[i].toFixed(3)+' of the pixel · cumulative '+px.cumulative[i].toFixed(3)]});}
        const cx=clamp(xx);path+='L'+cx+','+Y(prev).toFixed(1)+'L'+cx+','+Y(px.cumulative[i]).toFixed(1);prev=px.cumulative[i];});
      path+='L'+(W-right)+','+Y(prev).toFixed(1);svg('path',{d:path,class:'np-cum'},s);
      if(ssRow){const v=M.rel(ssRow.depth);pointMark(s,ssRow);marks.push({v,y:null,say:()=>['SSV point','depth '+view.num(ssRow.depth)+' · '+fe(v)]});}
      interact(s,marks,[T0,T1]);wrap.append(s,legend1(ssRow));
    }else wrap.append(note(px?.status?'No Gaussian on the pixel.':msg('the opacity along the clicked pixel')));
  }
  // ---- Median depth, from the fragments of the clicked pixel IN THE COMPOSITING ORDER
  // of the rendering (by center depth): the depth of each fragment is its densest point along the ray, so along
  // the axis the order can go back slightly. Data computed on request (ray_baselines.chart), never recorded.
  // Median depth has no transmittance chart; its point stays in the card and in the view
  // the σ of AutoTriangulate stay in the recorded data, no chart
  // ---- GS Centers: no chart along the ray
  // GS Centers has no chart, and nothing is shown
  wrap.append(...methodsChart,tip);host.append(wrap);
}

// The small box (side panel) and the large panel share the scale (view.range)
export function renderRayView(view,o,rows,T,host){
  view.renderAll??=()=>{view.render();if(view.bigOpen)view.renderBig?.();};
  const bar=el('div',{class:'np-ray-bar'});
  const reset=el('button',{type:'button',class:'np-ray-btn',title:'Back to the default range (also: double-click a chart)',text:'Reset zoom'});reset.onclick=()=>{view.range=null;view.renderAll();};
  const big=el('button',{type:'button',class:'np-ray-btn',title:'Open the charts in a large panel over the scene (close it with ×)',text:view.bigOpen?'Large view open':'Enlarge ⤢'});
  big.onclick=()=>openBig(view);
  bar.append(reset,big);host.append(bar);
  draw(view,o,rows,T,host);
  if(view.bigOpen&&!view.bigQueued){view.bigQueued=true;requestAnimationFrame(()=>{view.bigQueued=false;view.renderBig?.();});}  // outside the size observers
}
function openBig(view){
  view.bigOpen=true;
  let panel=document.getElementById('np1RayBig');
  if(!panel){
    panel=el('section',{id:'np1RayBig',class:'np-floating np-raybig',role:'dialog','aria-label':'Along the clicked ray, large view'});
    const head=el('header',{class:'np-float-head'},el('strong',{text:'Along the clicked ray'}),el('span',{class:'np-muted',id:'np1RayBigFor'}));
    const close=el('button',{type:'button',class:'np-float-x',title:'Close the large view',text:'×'});head.append(close);
    const body=el('div',{class:'np-raybig-body'});panel.append(head,body);document.body.append(panel);
    close.onclick=()=>{view.bigOpen=false;panel.hidden=true;view.render();};
    view.state.panels?.register?.(panel,{key:'rayBig',zone:'centre',handle:head});
  }
  panel.hidden=false;
  view.renderBig=()=>{
    const o=view.state.records?.current(),body=panel.querySelector('.np-raybig-body');body.replaceChildren();
    panel.querySelector('#np1RayBigFor').textContent=o?o.id+' · '+(o.name||''):'';
    if(!o){body.append(el('p',{class:'np-muted',text:'Ctrl + click to measure.'}));return;}
    const {rows,T}=view.rows(o);draw(view,o,rows,T,body,{big:true});
  };
  view.state.panels?.place?.(panel);
  view.render();
}
