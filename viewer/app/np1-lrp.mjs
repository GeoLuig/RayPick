// Options of the Light-Return Picker (LRP).
// D1  multiple candidates: all hypotheses (layers) along the click ray, computed by the service next to the frozen
//     picker (lrp_layers.py). Light mode: "N layers" badge over the scene, Tab moves through them, Enter confirms.
//     Full mode: small rotatable window with the candidates on the ray, the Gaussian centers that give light, local planes.
// D2  second click from another view: it does not give a point; it selects the hypothesis of the first ray closest to the
//     second ray. The second click is always recorded (camera, pixel, ray) as an "evento" row.
// D3  variant VB "layer center" (experimental): recorded next to the normal measurement, never in its place.
// The main LRP point stays the one of v1.1 until the user chooses another candidate. Each choice is an
// "evento" row of the session (never "clic"). Everything is drawn over the scene (position: fixed): the toolbar and
// the framebuffer do not change between the click and the choice.
import {epsText,surfaceText,SURFACE_TIP} from './np1-ui.mjs';
import {registerOptions,projectT,distanceClass,LRP_NAME} from './np1-ui.mjs';
import {ray,unit,sub,add,dot,mul} from './ray-math.mjs';
import {attachSize} from './np1-experimental.mjs';  // size_px, experimental field, not shown
const $=id=>document.getElementById(id);
const INK='#ff5c8a';
const KEY='Nuovo picker';
const isVec=p=>Array.isArray(p)&&p.length===3&&p.every(Number.isFinite);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;};
const ordinal=k=>['1st','2nd','3rd'][k]||(k+1)+'th';
const name=k=>ordinal(k)+' surface';
export const layerLabel=q=>q?.choice?ordinal(Number.isInteger(q.layerIndex)?q.layerIndex:1):null;

export function installLrp(state,{message,save,redraw,refresh}){
  const opt={layers:{mode:'off',when:'warning'},secondClick:false,vb:false};  // moving through the layers is off by default
  const sync=()=>{const set=(id,v,prop='value')=>{const n=$(id);if(n)n[prop]=v;};set('np1LrpMode',opt.layers.mode);set('np1LrpWhen',opt.layers.when);set('np1LrpSecond',opt.secondClick,'checked');};
  registerOptions('lrp',{save:()=>({layers:{...opt.layers},secondClick:opt.secondClick,vb:opt.vb}),restore:v=>{
    if(!v||typeof v!=='object')return;
    if(['light','full','off'].includes(v.layers?.mode))opt.layers.mode=v.layers.mode==='off'?'off':'light';  // the extra window («full») is no longer offered
    if(['warning','any'].includes(v.layers?.when))opt.layers.when=v.layers.when;
    // the second click is not in the interface; a saved value is ignored and it stays off
    // the experimental VB center is no longer offered; a value saved by an older version is ignored
    sync();}});

  // ------------------------------------------------------------ data
  const contexts=new WeakMap();   // Gaussian centers for the small window: never in the record (they would make saving heavier)
  const open=new WeakSet();       // clicks whose follow-up (Inspector, "clic" row of the session) is not finished yet
  let pending=null;               // {record,index,tabbed,second}
  const resultOf=record=>record?.results?.[KEY];
  const currentIndex=p=>p?.choice?(Number.isInteger(p.layerIndex)?p.layerIndex:1):0;
  // Candidates of a click, in order of evidence. First and second hypothesis have the values of the frozen picker (v1.1).
  function candidates(record){
    const p=resultOf(record),hs=p?.layers?.hypotheses;if(!Array.isArray(hs)||!hs.length)return [];
    const d=p.first?.diagnostics??p.diagnostics??{};
    return hs.map((h,k)=>{
      const c={index:k,depth:h.depth,xyz:h.xyz,ratio:h.ratio_v11??h.ratio,support:h.support_v11??h.support??null,spread:h.spread_v11??h.spread??null,
        source:h.source,normal:h.normal??null,vb_depth:h.vb_depth??null,vb_xyz:h.vb_xyz??null,vb_left_layer:!!h.vb_left_layer};
      if(k===0){c.xyz=p.first?.xyz??p.xyz;c.depth=p.first?.depth??p.depth;}
      else if(k===1&&h.source==='v1.1'&&isVec(d.alternative_project_xyz)){c.xyz=d.alternative_project_xyz;c.depth=d.alternative_depth;c.ratio=d.alternative_ratio;}
      return c;}).filter(c=>isVec(c.xyz));
  }
  const warned=record=>!!(resultOf(record)?.first?.diagnostics??resultOf(record)?.diagnostics)?.warning;
  // Record option "automatic layer" (or blind acquisition): while recording is active, the clicks taken in this mode do not
  // offer the other layers or the second click; hypotheses and VB are computed and recorded as usual
  // (request() does not change). After Stop the layers of those clicks can be reviewed like the others.
  const silent=record=>!!(record?.acquisition&&(record.acquisition.autoLayer||record.acquisition.blind)&&state.session?.active);
  const eligible=record=>!silent(record)&&opt.layers.mode!=='off'&&candidates(record).length>1&&(opt.layers.when==='any'||warned(record));
  // the option is on and this click may show its second surface (weak ones too)
  const offers=record=>opt.layers.mode!=='off'&&!silent(record);
  // D2 works only with the ambiguity warning (even if the D1 candidates are off)
  const secondWanted=record=>!silent(record)&&opt.secondClick&&warned(record)&&candidates(record).length>1;
  // request to the service for the next click
  // only_on_warning: with threshold (a) the service computes the hypotheses only for clicks with the warning (as D2 needs)
  // Recording with automatic layer (or blind): hypotheses are computed for every click, even with no warning and candidates
  // off, so a later review finds all clicks with several layers; the LRP point does not change (as with threshold b).
  // The hypotheses are computed for every click, because the experimental field size_px (size of the Gaussians of the
  // chosen layer) uses the same light returns; what is OFFERED to the user does not change (eligible and secondWanted
  // still use the options). defer: the service returns the LRP at once and the layers arrive later.
  const request=()=>({layers:true,only_on_warning:false,defer:true,vb:opt.vb,context:opt.layers.mode==='full'?400:0});
  // after the service result: hypotheses and VB go into the LRP result (fields: layers, vb)
  function attach(record,result){
    const p=resultOf(record),L=result?.lrp_layers;if(!p||!L)return;
    if(L.context){contexts.set(record,L.context);delete L.context;}
    p.layers={version:L.version,status:L.status,error:L.error,footprint:L.footprint,check:L.check,returns:L.returns,modes_total:L.modes_total,ms:L.ms,
      files_sha256:L.files_sha256,hypotheses:(L.hypotheses||[]).map(h=>({...h}))};
    // why VB is missing, when it was requested (extra fields, only if present)
    if(L.vb_status)p.layers.vb_status=L.vb_status;if(L.vb_reason)p.layers.vb_reason=L.vb_reason;
    attachSize(record,L);  // results['Nuovo picker'].experimental.size_px (never shown)
    const h0=L.hypotheses?.[0];
    if(h0&&Number.isFinite(h0.vb_depth))p.vb={depth:h0.vb_depth,xyz:h0.vb_xyz,shift:h0.vb_shift,hypothesis:0,left_layer:!!h0.vb_left_layer,reference:null,
      note:'VB layer centre (experimental): recorded next to the normal measurement, never replaces it'};
  }
  // E57 distance of the VB point, together with that of the normal point (Inspector on)
  async function evaluated(record,query,live){
    const p=resultOf(record);if(!p?.vb||!isVec(p.vb.xyz))return;
    try{const ref=await query(p.vb.xyz);if(live()&&p.vb)p.vb.reference={...ref,referenceSHA256:record.referenceSHA256};}catch(e){if(p.vb)p.vb.referenceError=e.message;}
  }

  // ------------------------------------------------------------ "N layers" badge over the scene
  const badge=el('div','np-layers');badge.id='np1Layers';badge.hidden=true;badge.setAttribute('role','status');document.body.append(badge);
  const win=el('div','np-layerwin');win.id='np1LayerWin';win.hidden=true;document.body.append(win);
  function sceneRect(){return state.viewer?.app?.graphicsDevice?.canvas?.getBoundingClientRect?.()||{left:0,top:0,width:innerWidth,height:innerHeight,bottom:innerHeight,right:innerWidth};}
  // below the real edge of the toolbar, which can overlap the scene after the first click
  // badge at top left, small window at right, so they do not cover each other; both can be dragged (np1-panels.mjs)
  state.panels?.register(badge,{key:'layers',zone:'top-left',handle:'.np-layers-head'});
  state.panels?.register(win,{key:'layerWindow',zone:'right',handle:'header'});
  function place(){if(state.panels){state.panels.place();return;}const r=sceneRect(),top=Math.max(r.top,$('toolbar')?.getBoundingClientRect().bottom||0);badge.style.left=(r.left+12)+'px';badge.style.top=(top+(state.drawing?54:12))+'px';  /* below "Finish drawing" while drawing */badge.style.maxWidth=Math.max(220,r.width-24)+'px';
    win.style.left=Math.max(r.left+12,r.right-win.offsetWidth-12)+'px';win.style.top=(top+56)+'px';}
  window.addEventListener('resize',()=>{if(!badge.hidden||!win.hidden)place();});
  const dec=()=>Math.max(0,Math.min(8,Number($('digits')?.value)||4));
  const num=v=>Number.isFinite(v)?v.toFixed(dec()):'—';
  function renderBadge(){
    if(!pending){badge.hidden=true;return;}
    const record=pending.record,cands=candidates(record),p=resultOf(record),cur=currentIndex(p),ready=!open.has(record);
    // with "Layer candidates" = Off (or outside the threshold) the badge is used only for the second click:
    // no list, no Tab
    const offer=eligible(record);
    badge.replaceChildren();badge.hidden=false;
    const head=el('div','np-layers-head');head.append(el('span','np-dot'),el('strong',null,offer?cands.length+' surfaces':'Second click'),el('span','np-muted','click '+record.id+' · '+LRP_NAME));
    // × closes the badge and keeps the current layer (like Esc; if a second click is expected, it skips it)
    const x=el('button','np-float-x','×');x.type='button';x.title='Close: keep the current surface'+(pending.second==='waiting'?' and skip the second click':'');
    x.onclick=()=>{const rec=pending?.record;if(!rec)return;if(pending.second==='waiting'){pending.second=null;rec.secondClickSkipped=new Date().toISOString();state.session?.event?.(rec,{event:'secondo_clic_saltato'});}clearPending();};
    head.append(x);badge.append(head);
    if(pending.second==='waiting'){
      badge.append(el('p','np-layers-ask','Ambiguous point: orbit around the point (move the camera, not only the cursor) and click the same point again. The second click only picks the layer; the point stays on the first ray. Esc to skip.'));
    }
    if(!offer){badge.append(el('p','np-layers-hint',!ready?'Measuring… the second click opens when the click is recorded.':'Orbit around the point first: from the same camera position every layer falls on the same pixel.'));place();return;}
    const list=el('div','np-layers-list');
    // strip along the ray: from the click view the candidates fall on the same pixel
    const lo=Math.min(...cands.map(c=>c.depth)),hi=Math.max(...cands.map(c=>c.depth)),span=Math.max(hi-lo,1e-9);
    cands.forEach(c=>{
      const b=el('button','np-layer'+(c.index===cur?' used':'')+(pending.tabbed&&c.index===pending.index?' preview':''));b.type='button';b.disabled=!ready;
      b.title=name(c.index)+' of '+cands.length+' · depth '+num(c.depth)+' · evidence '+c.ratio.toFixed(2)+' of the first'+(Number.isFinite(c.support)?' · support '+c.support.toFixed(2):'')+(c.index===cur?' · in use':' · click to use');
      const pos=el('span','np-layer-pos');pos.style.setProperty('--at',(8+84*(c.depth-lo)/span)+'%');pos.style.setProperty('--w',Math.max(.25,Math.min(1,c.ratio)));
      b.append(el('span','np-layer-n',String(c.index+1)),el('span',null,num(c.depth)),el('span','np-muted',c.ratio.toFixed(2)),pos);
      b.onclick=()=>choose(record,c.index,'badge');list.append(b);});
    badge.append(list);
    const hint=!ready?'Measuring… the choice opens when the click is recorded.':pending.tabbed?name(pending.index)+' shown · Enter to use it · Esc to keep the current one':'Tab: next surface · Enter: use it · Esc: keep the current one';
    badge.append(el('p','np-layers-hint',hint));
    place();
  }
  function clearPending(){pending=null;badge.hidden=true;closeWindow();redraw?.();}
  function setPending(record){
    pending={record,index:currentIndex(resultOf(record)),tabbed:false,second:null};
    renderBadge();
    if(opt.layers.mode==='full'&&eligible(record))openWindow(record);
    redraw?.();
  }

  // ------------------------------------------------------------ click cycle (called by metrology.mjs and precision-picker.mjs)
  function beginClick(){if(pending)clearPending();}
  // if the user selects another measurement, the badge of the previous click closes (it does not stay on an old click)
  function syncCurrent(o){if(pending&&o&&pending.record!==o&&!open.has(pending.record))clearPending();}                 // a new measurement click closes the pending choice
  function picked(record){open.add(record);if(eligible(record)||secondWanted(record))setPending(record);}
  function clickDone(record){                                        // the "clic" row has been written: now the user can choose
    open.delete(record);
    if(pending?.record!==record)return;
    if(record.invalidated||resultOf(record)?.status!=='VALID'){clearPending();return;}   // click cancelled (e.g. the view changed)
    if(secondWanted(record))pending.second='waiting';
    renderBadge();drawWindow();
  }

  // ------------------------------------------------------------ choice of a candidate
  async function choose(record,k,via){
    const p=resultOf(record),cands=candidates(record),c=cands[k];
    if(!p?.id||!c)return false;
    if(open.has(record)){message('Wait until '+record.id+' is recorded, then choose the surface.');return false;}
    const cur=currentIndex(p);
    if(k!==cur){
      const first=p.first??{xyz:p.xyz,depth:p.depth,reference:p.reference??null,fixedDisplacement:p.fixedDisplacement??null,diagnostics:p.diagnostics,vb:p.vb??null};
      if(k===0){
        Object.assign(p,{xyz:first.xyz,depth:first.depth,reference:first.reference,fixedDisplacement:first.fixedDisplacement,diagnostics:first.diagnostics});
        if(first.vb)p.vb=first.vb;
        delete p.choice;delete p.first;delete p.layerIndex;delete p.referenceError;
      }else{
        p.first=first;
        Object.assign(p,{xyz:c.xyz,depth:c.depth,choice:k===1?'seconda ipotesi':'ipotesi '+(k+1),layerIndex:k,reference:null,fixedDisplacement:null,
          diagnostics:{...first.diagnostics,indicators_refer_to:'first surface',selected_surface:k===1?'second':'layer '+(k+1),
            selected_layer:{index:k,depth:c.depth,evidence_ratio:c.ratio,support:c.support,spread:c.spread,source:c.source}}});
        delete p.referenceError;
        // VB computed again on the chosen hypothesis: next to the point, never in its place
        if(Number.isFinite(c.vb_depth)&&isVec(c.vb_xyz))p.vb={depth:c.vb_depth,xyz:c.vb_xyz,shift:c.vb_depth-(p.layers?.hypotheses?.[k]?.replica_depth??c.depth),hypothesis:k,left_layer:c.vb_left_layer,reference:null,note:first.vb?.note};
        else if(first.vb)delete p.vb;
        // E57 distance of the chosen surface, measured at once, before the event is recorded
        if(state.nearestReference&&state.sameReference?.(record)){
          try{const ref=await state.nearestReference(p.xyz);if(p.layerIndex===k)p.reference=ref;}catch(e){p.referenceError=e.message;}
          if(p.vb&&p.layerIndex===k){try{p.vb.reference=await state.nearestReference(p.vb.xyz);}catch(e){p.vb.referenceError=e.message;}}
        }
      }
      const point=state.points.find(o=>o.id===p.id&&o.dataset===record.dataset);
      if(point)Object.assign(point,{xyz:p.xyz,depth:p.depth,choice:p.choice??null,reference:p.reference});
      state.draw?.syncShapes?.();   // the vertices of the drawings follow the chosen candidate
    }
    const first=p.first??p;
    // "evento" row: chosen candidate, E57 distance measured at once, hypothesis the indicators refer to, with and without VB
    state.session?.event?.(record,{event:'candidato_scelto',candidate:{index:k,of:cands.length,via,changed:k!==cur,previous_index:cur,
      depth:c.depth,xyz:c.xyz,evidence_ratio:c.ratio,support:c.support,spread:c.spread,source:c.source,
      e57_distance:p.reference?.distance??null,
      without_vb:{depth:p.depth,xyz:p.xyz,e57_distance:p.reference?.distance??null},
      with_vb:p.vb&&p.vb.hypothesis===k?{depth:p.vb.depth,xyz:p.vb.xyz,e57_distance:p.vb.reference?.distance??null,left_layer:!!p.vb.left_layer}:null,
      first:{depth:first.depth,xyz:first.xyz,e57_distance:first.reference?.distance??null,vb_depth:first.vb?.depth??null,vb_e57_distance:first.vb?.reference?.distance??null}},
      indicators_refer_to:{support:'first surface (v1.1)',spread:'first surface (v1.1)',warning:'first surface (v1.1)',
        candidate:'candidate.support and candidate.spread refer to the chosen layer (computed next to the frozen picker)'}});
    if(pending?.record===record)clearPending();
    if(state.viewer)state.viewer.app.renderNextFrame=true;
    save?.();refresh?.();state.records?.refresh();redraw?.();
    const dist=p.reference?.distance;
    message(record.id+' · '+name(k)+(k===cur?' confirmed.':' in use'+(Number.isFinite(dist)&&projectT()?' · E57 '+epsText(dist/projectT()):'')+'.'));
    return true;
  }

  // ------------------------------------------------------------ D2: second click from another view
  // Returns true if the click was used as the second click (it does not become a measurement).
  function pointerClick(x,y){
    if(!pending||pending.second!=='waiting'||state.busy)return false;
    const record=pending.record,v=state.viewer,gd=v.app.graphicsDevice,rect=gd.canvas.getBoundingClientRect(),u=x/rect.width,w=y/rect.height;
    const R=ray(v,u,w),C2=state.toSource(R.origin),r2=unit(sub(state.toSource(add(R.origin,R.direction)),C2)),cam=v.metrology.global.camera.camera;
    const cands=candidates(record);
    // distance of each hypothesis of the first ray from the second ray; footprint of a second-view pixel at that depth
    const fy=cam.projectionMatrix.data[5]*gd.height/2;
    const dist=cands.map(c=>{const d=sub(c.xyz,C2),t=dot(d,r2);return t>0?{index:c.index,distance:Math.hypot(...sub(d,mul(r2,t))),along:t,footprint:t/fy}:{index:c.index,distance:null,along:t,footprint:null};});
    const ok=dist.filter(d=>d.distance!=null).sort((a,b)=>a.distance-b.distance);
    // The second view must see the two hypotheses it chooses between as separate. From the same projection center
    // all layers of the first ray fall on the same pixel (zero parallax), and the distance rule would always choose the
    // shallowest one for any click far from the first. Parallax = angle under which the second camera sees the two
    // hypotheses closest to the second ray, in pixels of the second view (same unit as the rule below).
    const byIndex=i=>cands.find(c=>c.index===i);
    let parallax=null;
    if(ok.length>=2){const a=unit(sub(byIndex(ok[0].index).xyz,C2)),b=unit(sub(byIndex(ok[1].index).xyz,C2));parallax=Math.atan2(Math.hypot(...cross(a,b)),dot(a,b))*fy;}
    let chosen=null,reason=null;
    if(ok.length<2)reason='the layers are behind the second view';
    else if(!(parallax>1))reason='from this view the layers fall on the same pixel (move the camera around the point, not only the cursor)';
    // physical criterion: the two hypotheses closest to the second ray must be more than one second-view pixel apart
    else if(!(ok[1].distance-ok[0].distance>ok[0].footprint))reason='the second view does not separate the layers (turn the view more)';
    else chosen=ok[0].index;
    record.secondClick={created:new Date().toISOString(),pixel:[x,y],u,v:w,framebufferPixel:[u*gd.width,w*gd.height],C:C2,r:r2,
      camera:{width:rect.width,height:rect.height,deviceWidth:gd.width,deviceHeight:gd.height,model:[...v.app.root.findOne(n=>!!n.gsplat).getWorldTransform().data],view:[...cam.viewMatrix.data],projection:[...cam.projectionMatrix.data]},
      angle_deg:Math.acos(Math.max(-1,Math.min(1,dot(r2,record.r))))*180/Math.PI,distances:dist,accepted:chosen!=null,chosen,reason,
      parallax_px:parallax,baseline:Array.isArray(record.C)?Math.hypot(...sub(C2,record.C)):null,
      rule:'among the hypotheses of the first ray, the one nearest to the second ray, if the second view sees the two nearest hypotheses more than one pixel apart (parallax) and the second ray is nearer to one of them by more than one pixel; the point stays on the first ray; no triangulation'};
    state.session?.event?.(record,{event:'secondo_clic'});
    if(chosen==null){message('Second click not used for '+record.id+': '+reason+'. Click again from another view, or Esc to skip.');save?.();return true;}
    pending.second=null;
    void choose(record,chosen,'second_click');
    return true;
  }

  // ------------------------------------------------------------ keys: Tab goes on, Enter confirms, Esc leaves
  // Called first by the key handler of metrology.mjs. true = key used (preventDefault is done there).
  function key(e){
    if(!pending||e.ctrlKey||e.metaKey||e.altKey)return false;
    if(e.target?.closest?.('input,select,textarea,dialog,[contenteditable=true]'))return false;
    const cands=candidates(pending.record);
    if(e.key==='Tab'){
      if(cands.length<2||!eligible(pending.record))return false;   // with candidates off, Tab is left to the browser
      const n=cands.length;pending.index=((pending.tabbed?pending.index:currentIndex(resultOf(pending.record)))+(e.shiftKey?n-1:1))%n;pending.tabbed=true;
      renderBadge();drawWindow();redraw?.();return true;
    }
    if(e.key==='Enter'&&pending.tabbed){void choose(pending.record,pending.index,'tab');return true;}
    if(e.key==='Escape'&&(pending.tabbed||pending.second==='waiting')){
      const record=pending.record;
      if(pending.second==='waiting'){pending.second=null;record.secondClickSkipped=new Date().toISOString();state.session?.event?.(record,{event:'secondo_clic_saltato'});if(eligible(record))renderBadge();else clearPending();}
      else clearPending();
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------ 3D markers of the candidates (marker canvas)
  function draw(ctx,screen,cam){
    const record=pending?.record??state.records?.current?.();if(!record||record.dataset!==state.current?.id)return;
    if(!badge.hidden)place();   // follows the scene if the side panel or the window changes
    if(!eligible(record))return;   // with candidates off, no layer markers
    // the other surfaces of the selected click, an empty circle joined to the LRP point, with name and distance
    const cands=candidates(record),p=resultOf(record),cur=currentIndex(p),T=projectT()??Number(record.settings?.T),from=isVec(p?.xyz)?screen(p.xyz):null;
    for(const c of cands){
      const [x,y,z]=screen(c.xyz);if(z<=cam.near)continue;
      const preview=pending?.record===record&&pending.tabbed&&c.index===pending.index;
      if(c.index===cur&&!preview)continue;
      ctx.save();ctx.globalAlpha=preview?1:Math.max(.6,Math.min(1,c.ratio));
      if(from&&from[2]>cam.near&&Math.hypot(from[0]-x,from[1]-y)>8){ctx.beginPath();ctx.moveTo(from[0],from[1]);ctx.lineTo(x,y);ctx.lineWidth=1.2;ctx.strokeStyle=INK;ctx.stroke();}
      ctx.beginPath();ctx.arc(x,y,preview?9:5,0,2*Math.PI);ctx.lineWidth=preview?2.5:1.8;ctx.strokeStyle=preview?'#ffffff':INK;ctx.stroke();
      // names only for the 2nd surface and for the one chosen with Tab: from the view of the click they fall on the same pixel
      if(!preview&&c.index!==(cur===1?0:1)){ctx.restore();continue;}
      const label=name(c.index)+' · '+epsText(Math.abs(c.depth-p.depth)/T)+(c.depth<p.depth?' in front':' behind'),ly=y+(preview?34:20);
      ctx.font='600 11px "Segoe UI",system-ui,sans-serif';ctx.lineWidth=3;ctx.strokeStyle='#0b0e12';ctx.fillStyle='#ffd3de';ctx.strokeText(label,x+9,ly);ctx.fillText(label,x+9,ly);
      ctx.restore();
    }
  }

  // ------------------------------------------------------------ full mode: small window that can be rotated
  // Schematic view, not a second GS render: it does not touch the renderer or the framebuffer. It shows the click ray, the
  // candidates (transparency = evidence), the local plane of each candidate and the centers of the Gaussians that give the
  // most light in the picker window.
  let view=null;
  function openWindow(record){
    win.replaceChildren();win.hidden=false;
    const head=el('header');head.append(el('strong',null,'Layers on the ray · '+record.id));const close=el('button',null,'×');close.type='button';close.title='Close (keeps the current layer)';close.onclick=()=>closeWindow();head.append(close);
    const canvas=document.createElement('canvas');canvas.width=340;canvas.height=260;canvas.id='np1LayerCanvas';canvas.tabIndex=-1;
    const note=el('p','np-muted','Drag to rotate · wheel to zoom · click a dot to use that surface. Dots: surfaces (opacity = evidence); discs: local planes; gray: Gaussian centers returning light.');
    win.append(head,canvas,note);
    // basis: x along the ray, z towards the up direction of the click camera
    const ex=unit(record.r),V=record.camera?.view;let up=[0,0,1];
    try{const o=state.toWorld(record.C),uw=[V[1],V[5],V[9]];up=unit(sub(state.toSource(add(o,uw)),record.C));}catch{}
    let ez=sub(up,mul(ex,dot(up,ex)));ez=Math.hypot(...ez)>1e-6?unit(ez):unit(cross(ex,[1,0,0]));
    const ey=cross(ez,ex),cands=candidates(record),o=cands[0].xyz;
    const foot=resultOf(record)?.layers?.footprint||(cands[0].depth/1500);
    const span=Math.max(...cands.map(c=>Math.abs(c.depth-cands[0].depth)),20*foot);
    view={record,canvas,ex,ey,ez,o,foot,yaw:0.5,pitch:0.35,scale:canvas.width*0.36/span,drag:null};
    canvas.addEventListener('pointerdown',e=>{view.drag={x:e.clientX,y:e.clientY,moved:0};try{canvas.setPointerCapture(e.pointerId);}catch{}});
    canvas.addEventListener('pointermove',e=>{if(!view?.drag)return;const dx=e.clientX-view.drag.x,dy=e.clientY-view.drag.y;view.drag.moved+=Math.abs(dx)+Math.abs(dy);view.drag.x=e.clientX;view.drag.y=e.clientY;view.yaw+=dx*.01;view.pitch=Math.max(-1.5,Math.min(1.5,view.pitch+dy*.01));drawWindow();});
    canvas.addEventListener('pointerup',e=>{const d=view?.drag;if(!view)return;view.drag=null;if(d&&d.moved<4){const b=canvas.getBoundingClientRect(),px=(e.clientX-b.left)*canvas.width/b.width,py=(e.clientY-b.top)*canvas.height/b.height;
      let best=null,bd=14;for(const h of view.hits||[]){const q=Math.hypot(h.x-px,h.y-py);if(q<bd){bd=q;best=h;}}if(best)void choose(view.record,best.index,'window');}});
    canvas.addEventListener('wheel',e=>{e.preventDefault();view.scale*=e.deltaY>0?.8:1.25;drawWindow();},{passive:false});
    place();drawWindow();
  }
  function closeWindow(){win.hidden=true;win.replaceChildren();view=null;}
  function drawWindow(){
    if(!view||win.hidden)return;
    const {record,canvas,ex,ey,ez,o}=view,ctx=canvas.getContext('2d'),W=canvas.width,H=canvas.height,cy=Math.cos(view.yaw),sy=Math.sin(view.yaw),cp=Math.cos(view.pitch),sp=Math.sin(view.pitch);
    const proj=p=>{const d=sub(p,o),a=[dot(d,ex),dot(d,ey),dot(d,ez)],x=a[0]*cy-a[1]*sy,y=a[0]*sy+a[1]*cy,z=a[2];return {x:W/2+x*view.scale,y:H/2-(y*sp+z*cp)*view.scale,depth:y*cp-z*sp};};
    ctx.clearRect(0,0,W,H);ctx.fillStyle='#0c0f13';ctx.fillRect(0,0,W,H);
    const cands=candidates(record),cur=currentIndex(resultOf(record)),ready=!open.has(record),context=contexts.get(record);
    if(context?.xyz)context.xyz.forEach((p,i)=>{const q=proj(p);if(q.x<-5||q.y<-5||q.x>W+5||q.y>H+5)return;ctx.globalAlpha=.25+.6*(context.weight?.[i]??.5);ctx.fillStyle='#aeb9c4';ctx.beginPath();ctx.arc(q.x,q.y,1.6,0,7);ctx.fill();});
    ctx.globalAlpha=1;
    // click ray: from the camera (at left in the initial view) to the scene
    const half=Math.max(W,H)/view.scale,a=proj(sub(o,mul(ex,half))),b=proj(add(o,mul(ex,half)));
    ctx.strokeStyle='#ffffff66';ctx.lineWidth=1;ctx.setLineDash([5,4]);ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke();ctx.setLineDash([]);
    const tip=proj(sub(o,mul(ex,half*.3)));ctx.fillStyle='#93a0ad';ctx.font='11px "Segoe UI",system-ui,sans-serif';ctx.fillText('camera ←',Math.max(4,Math.min(W-60,tip.x)),Math.max(12,Math.min(H-4,tip.y-6)));
    view.hits=[];
    const rho=9*view.foot;   // radius of the picker window (9 px) at the click depth
    for(const c of cands){
      const q=proj(c.xyz),preview=pending?.tabbed&&pending.record===record&&c.index===pending.index,alpha=Math.max(.3,Math.min(1,c.ratio));
      if(isVec(c.normal)){const n=unit(c.normal);let t1=cross(n,ex);t1=Math.hypot(...t1)>1e-6?unit(t1):unit(cross(n,ez));const t2=cross(n,t1);
        ctx.beginPath();for(let i=0;i<=48;i++){const f=i/48*2*Math.PI,s=proj(add(c.xyz,add(mul(t1,rho*Math.cos(f)),mul(t2,rho*Math.sin(f)))));if(i)ctx.lineTo(s.x,s.y);else ctx.moveTo(s.x,s.y);}
        ctx.globalAlpha=alpha*.22;ctx.fillStyle=INK;ctx.fill();ctx.globalAlpha=alpha*.8;ctx.strokeStyle=INK;ctx.lineWidth=1;ctx.stroke();}
      ctx.globalAlpha=alpha;ctx.fillStyle=INK;ctx.beginPath();ctx.arc(q.x,q.y,c.index===cur?7:5.5,0,7);ctx.fill();
      ctx.globalAlpha=1;ctx.lineWidth=c.index===cur||preview?2.5:1.2;ctx.strokeStyle=preview?'#ffffff':c.index===cur?'#ffffff':'#0b0e12';ctx.beginPath();ctx.arc(q.x,q.y,(c.index===cur?7:5.5)+(preview?4:0),0,7);ctx.stroke();
      ctx.fillStyle='#ffffff';ctx.font='600 11px "Segoe UI",system-ui,sans-serif';ctx.lineWidth=3;ctx.strokeStyle='#0c0f13';const label=(c.index+1)+' · '+c.ratio.toFixed(2)+(c.index===cur?' · in use':''),ly=q.y-10-13*(c.index%4);ctx.strokeText(label,q.x+12,ly);ctx.fillText(label,q.x+12,ly);
      view.hits.push({index:c.index,x:q.x,y:q.y});
    }
    // scale
    const bar=60/view.scale;  // scale in the project units
    ctx.strokeStyle='#ffffffaa';ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(12,H-12);ctx.lineTo(72,H-12);ctx.stroke();ctx.fillStyle='#e8edf3';ctx.font='11px "Segoe UI",system-ui,sans-serif';ctx.fillText(Number(bar.toPrecision(2))+' units',80,H-8);
    if(!ready)ctx.fillText('Measuring…',W-80,H-8);
  }

  // ------------------------------------------------------------ LRP card: list of candidates and VB
  // true if it drew the list (in place of the "Use second surface" block)
  function card(record,host,verified){
    const p=resultOf(record),cands=candidates(record);
    const T=projectT()??Number(record.settings?.T);
    let drawn=false;
    // the list follows the options (mode and threshold), like the badge, because the layers can be computed
    // even without a warning
    if(eligible(record)){
      const cur=currentIndex(p),box=el('div','np-layerbox');
      box.append(el('div','np-layerbox-head','Surfaces along the ray'));
      for(const c of cands){
        const row=el('div','np-layerrow'+(c.index===cur?' used':''));
        row.append(el('span','np-v',name(c.index)),el('span','np-muted',c.index===cur?'':surfaceText(c.depth-p.depth,c.ratio,T)));row.title=SURFACE_TIP;
        const b=el('button','useLayer',c.index===cur?'In use':'Use');b.type='button';b.disabled=c.index===cur;b.dataset.layer=String(c.index);
        b.title=c.index===cur?'This surface gives the point':'Use this surface: the point moves along the clicked ray; the choice is recorded as an event';
        b.onclick=()=>choose(record,c.index,'panel');row.append(b);box.append(row);
      }
      host.append(box);drawn=true;
    }
    return drawn;
  }

  // ------------------------------------------------------------ options (side panel; the Options panel collects them)
  const section=document.createElement('details');section.className='np-section np-lrp-options';section.id='np1LrpOptions';
  section.innerHTML=`<summary>LRP options</summary>
<label class="np-field">Alternative surfaces along the ray <select id="np1LrpMode"><option value="off">Off (first surface only)</option><option value="light">Show and switch with Tab</option></select></label>
<label class="np-field">Offer them <select id="np1LrpWhen"><option value="warning">only when the ambiguity warning appears</option><option value="any">always</option></select></label>`;
  // if the side panel has no insertion point, the (hidden) section is still added to the document,
  // because the Options panel acts on these controls
  function placeSection(){const before=$('np1Drawings')?.isConnected?$('np1Drawings'):$('np1Profile');const host=before?.parentElement;if(section.isConnected)return;if(host)host.insertBefore(section,before);else document.body.append(section);}
  setTimeout(()=>{placeSection();sync();
    const on=(id,fn)=>{const n=$(id);if(n)n.onchange=()=>{fn(n);
      // the pending choice follows the new options at once (it stays only if offered or if the second click is expected)
      if(pending){const r=pending.record;if(!eligible(r)){closeWindow();if(!(secondWanted(r)&&(pending.second==='waiting'||open.has(r))))clearPending();else renderBadge();}else renderBadge();}
      save?.();state.records?.refresh();
      {const cur=state.records?.current?.();if(cur)state.precision?.show?.(cur);}   // the LRP card follows the options at once
    };};
    on('np1LrpMode',n=>{opt.layers.mode=n.value;if(n.value!=='full')closeWindow();});on('np1LrpWhen',n=>{opt.layers.when=n.value;});
    on('np1LrpSecond',n=>{opt.secondClick=n.checked;if(!n.checked&&pending)pending.second=null;});
  },0);

  return {request,attach,evaluated,picked,clickDone,beginClick,syncCurrent,pointerClick,key,draw,card,choose,candidates,eligible,offers,get windowHits(){return view?.hits||null;},
    get options(){return opt;},get pending(){return pending;},ready:record=>!open.has(record)};
}
