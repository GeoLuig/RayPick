import {pointName} from './method-names.mjs';
import {analyse} from './depth-groups.mjs';
import {comparison, precisionMethods, modes, vector, localXYZ, sessionCsv, formatCoordinates} from './precision-data.mjs';
import {LRP_NAME,LRP_TIP,displayText,distanceClass,projectT,CLASS_LEGEND,BEYOND_TEXT,tDigits,epsText,SUPPORT_TIP,SURFACE_TIP,surfaceText} from './np1-ui.mjs';
import {agreement} from './agreement.mjs';

import {failureOf} from './service-guard.mjs';

const $=id=>document.getElementById(id);
const fmt=value=>Number.isFinite(value)?String(Number(value.toPrecision(10))):'Not available';
const xyz=formatCoordinates;
let basePromise;
async function endpoint(){
  if(!basePromise)basePromise=fetch('/probe-endpoint.json').then(r=>r.json()).then(j=>j.url+'/precision/').catch(e=>{basePromise=null;throw e});
  return basePromise;
}
export async function post(route,body){
  const response=await fetch(await endpoint()+route,{method:'POST',body:JSON.stringify(body)});
  const data=await response.json();
  if(!response.ok||data.error)throw Object.assign(Error(data.error||'Precision service unavailable.'),{kind:data.kind});
  return data;
}
async function progressivePick(body,onProgress){
  const response=await fetch(await endpoint()+'pick-progress',{method:'POST',body:JSON.stringify(body)});
  if(!response.ok)throw Error((await response.json()).error||'Precision service unavailable.');
  const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer='',result;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      buffer+=value;
      for(let newline=buffer.indexOf('\n');newline>=0;newline=buffer.indexOf('\n')){
        const event=JSON.parse(buffer.slice(0,newline));buffer=buffer.slice(newline+1);
        if(event.error)throw Object.assign(Error(event.error),{kind:event.kind});
        if(event.plane)onProgress('plane',event.plane);
        if(event.anchor)onProgress('r18',event.anchor);
        if(event.result)result=event.result;
      }
    }
    if(!result)throw Error('Precision service closed before the final result.');
    return result;
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
export function indexProgress(label,done,total){
  const wrapper=$('indexJob'),bar=$('indexProgress');
  wrapper.hidden=!label;
  if(!label)return;
  $('indexPhase').textContent=label;
  if(Number.isFinite(done)&&Number.isFinite(total)&&total>0){bar.max=total;bar.value=done;}
  else bar.removeAttribute('value');
}
// PLY recognized from the name or from the served file: catalog scenes can have a free name ("My scene (share.ply)")
export const isPly=scene=>/\.ply$/i.test(scene?.name||'')||/\.ply$/i.test(String(scene?.url||'').split(/[?#]/)[0]);
export async function prepareFrame(scene){
  if(!isPly(scene))return {frame:{origin:[0,0,0]},render_url:null};
  indexProgress('Preparing Gaussian geometry');
  let stopped=false;
  const poll=async()=>{
    try{
      const job=await post('progress',{scene:scene.id});
      if(!stopped&&job.phase)indexProgress(job.phase,job.completed,job.total);
    }catch{/* The frame response carries the result or error. */}
    if(!stopped)setTimeout(poll,200);
  };
  try{
    await post('prepare',{scene:scene.id});
    void poll();
    const prepared=await post('frame',{scene:scene.id});
    if(!vector(prepared.frame?.origin))throw Error('Gaussian frame origin unavailable.');
    return prepared;
  }finally{stopped=true;indexProgress(null);}
}
function download(name,body,type){
  const url=URL.createObjectURL(body instanceof Blob?body:new Blob([body],{type}));
  const a=document.createElement('a');a.href=url;a.download=name;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
export function installPrecision({state:m,message,save,refresh}){
  const button=document.createElement('button');button.id='method-Precision';button.textContent='Precision Picker';
  button.setAttribute('aria-pressed','true');$('method-Complete').after(button);
  const select=document.createElement('select');select.id='precisionMode';select.setAttribute('aria-label','Precision method');
  for(const [key,label] of Object.entries(modes))select.add(new Option(label,key));
  select.value='nuovo';button.after(select);
  const toleranceLabel=document.createElement('label');toleranceLabel.textContent='Tolerance ';
  toleranceLabel.append($('projectT'));select.after(toleranceLabel);
  const settings=document.createElement('fieldset');settings.id='precisionSettings';
  settings.innerHTML='<legend>Precision Picker</legend><label><input id="showFrozen" type="checkbox"> Show Frozen R6b marker</label><div class="r7actions"><button id="recordPrecision" type="button" aria-pressed="false">Record clicks</button><button id="exportPrecision" type="button" disabled>Download recordings (0)</button></div><div class="r7actions"><button id="precisionCSV" type="button">Export session CSV</button><button id="precisionJSON" type="button">Export session JSON</button></div><p id="precisionStatus" role="status"></p><div id="precisionNumbers"></div>';
  $('ri').querySelector('header').after(settings);
  $('projectT').min='0.000000001';$('projectT').style.width='56px';  /* narrower field, two rows even in a narrow window */
  const syncThreshold=()=>{};
  for(const id of ['projectT','greenQ','yellowQ']){$(id).min='0.0001';$(id).step='any';$(id).onchange=save;}
  let enabled=true,recording=false;
  const tokens=new Set();
  const status=s=>{$('precisionStatus').textContent=s};
  const syncTokens=()=>{$('exportPrecision').disabled=tokens.size===0;$('exportPrecision').textContent='Download recordings ('+tokens.size+')'};
  function enable(on,activate=true){
    enabled=!!on;button.setAttribute('aria-pressed',String(enabled));
    if(enabled&&activate){$('ri').hidden=false;$('picker').setAttribute('aria-pressed','true');if(m.viewer)m.viewer.metrology.global.metrologyMeasurement=true;}
  }
  button.onclick=()=>{if(!m.busy&&!m.drawing){enable(!enabled);save();}};
  select.onchange=()=>{enable(true);save();};
  $('showFrozen').onchange=save;
  $('recordPrecision').onclick=()=>{
    if(m.busy)return;
    recording=!recording;$('recordPrecision').setAttribute('aria-pressed',String(recording));
    $('recordPrecision').textContent=recording?'Stop recording':'Record clicks';
    if(recording){$('picker').setAttribute('aria-pressed','true');if(m.viewer)m.viewer.metrology.global.metrologyMeasurement=true;}
    status(recording?'Recording each click, view, Gaussian evidence and result.':'Recording stopped.');
  };
  post('list',{}).then(q=>{for(const t of q.tokens)tokens.add(t);syncTokens()}).catch(e=>status('Recordings unavailable. '+e.message));
  $('exportPrecision').onclick=async()=>{
    try{const r=await fetch(await endpoint()+'export',{method:'POST',body:JSON.stringify({tokens:[...tokens]})});
      if(!r.ok)throw Error((await r.json()).error);download('precision-recordings.zip',await r.blob());
      status('Recording archive ready.');
    }catch(e){status(e.message);}
  };
  $('precisionCSV').onclick=()=>download('precision-session.csv',sessionCsv(m.records.save().records,m.points,m.shapes),'text/csv;charset=utf-8');
  $('precisionJSON').onclick=()=>download('RayPick-session.json',JSON.stringify({...m.records.save(),format:'Precision Picker session',version:2,points:m.points,drawings:m.shapes??[]},(_,x)=>pointName(x),2),'application/json');
  // compact card of the LRP (key numbers, second surface, collapsible details)
  function show(record){
    const host=$('precisionNumbers');host.replaceChildren();
    const click=record?.precisionClick;if(!click)return;
    const verified=m.referenceVerified() && record.dataset===m.current.id && record.referenceSHA256===m.reference.sourceSHA256;
    if(click.mode==='nuovo')return showNuovo(record,click,verified,host);
    const row=(parent,title,text)=>{const p=document.createElement('div');p.textContent=title+' '+text;parent.append(p)};
    const heading=document.createElement('strong');heading.textContent=record.id+' · '+(modes[click.mode]||click.mode);host.append(heading);
    if(click.error){row(host,'Measurement unavailable.',click.error);return;}
    row(host,'Clicked pixel',click.methods?.[click.displayed[0]]?.reprojection?.clicked_pixel?.join(' / ')??'Not available');
    row(host,'Tolerance',fmt(click.tolerance));
    row(host,'Camera XYZ',xyz(click.ray?.project_C??record.C));
    row(host,'Ray direction',xyz(click.ray?.r??record.r));
    if(verified)row(host,'Fixed Inspector XYZ',xyz(click.fixed_inspector?.xyz));
    if(verified && click.fixed_inspector?.row!=null)row(host,'E57 row',String(click.fixed_inspector.row));
    if(click.fixed_inspector?.reason)row(host,'Inspector',click.fixed_inspector.reason);
    for(const key of click.displayed){
      const q=click.methods[key];if(!q)continue;
      const section=document.createElement('section'),title=document.createElement('strong');
      title.textContent=q.label;title.style.color=precisionMethods[key].color;section.append(title);
      row(section,'XYZ',xyz(q.xyz));row(section,'Depth',fmt(q.depth));
      const d=q.diagnostics;
      if(key==='nuovo'){
        // LRP indicators and selectable second hypothesis
        const p=record.results[q.label];
        row(section,'Support / thickness',fmt(d.support)+' / '+fmt(d.spread));
        if(p?.choice)row(section,'Choice',(Number.isInteger(p.layerIndex)&&p.layerIndex>1?'surface '+(p.layerIndex+1):'second surface')+' (first surface '+xyz(p.first?.xyz)+')');
        if(vector(d.alternative_project_xyz)){
          row(section,'Second surface',xyz(d.alternative_project_xyz)+' · evidence '+fmt(d.alternative_ratio)+' of the first');
          const b=document.createElement('button');b.type='button';b.className='useAlternative';
          b.textContent=p?.choice?'Back to the first surface':'Use the second surface';
          b.onclick=()=>useAlternative(record,q,!p?.choice);section.append(b);
        }
      }
      row(section,'Local geometry',d.geometry??q.model??'Not available');
      if(d.proposed_model)row(section,'Local proposal',d.proposed_model+' / '+String(d.proposed_depth));
      if(d.decision_reason)row(section,'Selection decision',d.decision_reason);
      if(q.model)row(section,'Selected model',String(q.model).replaceAll('_',' '));
      if(q.rule)row(section,'Decision',String(q.rule).replaceAll('_',' '));
      if(d.optical_vote?.mass)row(section,'Visible support at the five sampled pixels',d.optical_vote.mass.map(value=>fmt(value)).join(' / '));
      row(section,d.fallback?'Internal stability at retained depth':'Internal precision indicator',fmt(d.indicator_m??d.sigma_D));
      row(section,'Neighbourhood scales',d.active_scales?.join(' / ')??'Not available');
      row(section,'Scales supporting the proposal',d.scales?.map(v=>v.k).join(' / ')||'Not available');
      row(section,'Depth ambiguity',d.depth_ambiguity==null?'Not available':d.depth_ambiguity?'Competing depth evidence':'No conflict detected');
      if(Number.isFinite(d.shared_fit_ms))row(section,'Shared fitting time',fmt(d.shared_fit_ms)+' ms');
      if(Number.isFinite(d.method_selection_ms))row(section,'Method decision time',fmt(d.method_selection_ms)+' ms');
      row(section,'Reprojection',q.reprojection?'Passed; residual '+fmt(q.reprojection.residual_px)+' px':'Not available');
      if(d.optical_vote)row(section,'Optical support for proposed depth',d.optical_vote.agreement?'Confirmed by centre and adjacent pixels':'Unconfirmed');
      row(section,'Fit residual / stability',fmt(d.residual_m)+' / '+fmt(d.stability_m));
      row(section,'Incidence / effective support',fmt(d.incidence)+' / '+fmt(d.effective_support));
      if(d.warning){row(section,'Warning',d.warning_text||'Inspect local support.');}
      else row(section,'Warning',d.warning===false?'None flagged by the internal checks.':'Not available');
      if(verified)row(section,'Displacement from fixed Inspector',fmt(q.fixed_displacement?.distance));
      if(verified)row(section,'ΔX / ΔY / ΔZ from fixed Inspector',xyz(q.fixed_displacement?.delta));
      if(verified)row(section,'Nearest E57 distance',fmt(q.nearest_reference?.distance));
      if(verified && q.nearest_reference?.reference)row(section,'Nearest E57 XYZ',xyz(q.nearest_reference.reference));
      host.append(section);
    }
    if(click.mode==='compare'){row(host,'Adaptive − Plane ΔX / ΔY / ΔZ',xyz(click.method_delta));row(host,'Method separation',fmt(click.disagreement));}
    row(host,'Click time',fmt(click.timing?.click_ms)+' ms');
  }
  function showNuovo(record,click,verified,host){
    const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n};
    const dec=Math.max(0,Math.min(8,Number($('digits')?.value)||4));
    const num=v=>Number.isFinite(v)?v.toFixed(dec):'—',ratio=v=>Number.isFinite(v)?v.toFixed(2):'—';
    const card=el('section','np-card');card.style.setProperty('--ink',precisionMethods.nuovo.color);
    const head=el('header');head.append(el('span','np-dot'),el('strong',null,LRP_NAME+' · '+record.id));head.title=LRP_TIP;card.append(head);
    if(click.error){card.classList.add('np-error');card.append(el('p','np-note',displayText(click.error)));host.append(card);return;}
    const q=click.methods?.nuovo;if(!q){host.append(card);return;}
    // judged with the project T (the T recorded in the click stays in the details)
    const d=q.diagnostics||{},p=record.results[q.label],T=projectT()??Number(click.tolerance);
    head.append(d.warning?el('span','np-chip warn','Check'):el('span','np-chip ok','No ambiguity warning'));
    head.lastChild.title=(d.warning?(d.warning_text||'Low support or a strong second surface along the ray')+' · ':'')+'Support '+ratio(d.support)+': '+SUPPORT_TIP;
    const grid=el('div','np-grid');
    const kv=(label,value,tone='',title='')=>{const k=el('span','np-k',label),v=el('span','np-v '+tone,value);if(title){k.title=title;v.title=title;}grid.append(k,v);};
    // only XYZ (decimals of T + 1), distance from the reference, time and the warning in a few words; the rest
    // (camera, ray, pixel, residual, incidence, Gaussians, returns, hash, internal times, model, note) stays in the file
    const dT=tDigits(T),fx=v=>Number.isFinite(v)?v.toFixed(dT):'—',P=p?.xyz??q.xyz;
    kv('XYZ',Array.isArray(P)?P.map(fx).join('  '):'—','','Point (project units)');
    grid.append(Object.assign(el('span','np-k','E57'),{id:'rpCardE57K'}),Object.assign(el('span','np-v'),{id:'rpCardE57'}),Object.assign(el('span','np-k','mesh'),{id:'rpCardMeshK'}),Object.assign(el('span','np-v'),{id:'rpCardMesh'}));
    kv('Time',Number.isFinite(click.timing?.click_ms)?Math.round(click.timing.click_ms)+' ms':'—');
    card.append(grid);
    const agree=el('p','rp-agree');agree.id='rpAgree';agree.title='Number of the other methods whose depth is within ε of the LRP. Agreement supports a pick, but does not guarantee it.';agree.hidden=true;card.append(agree);
    if(d.warning){const w=el('p','np-note',p?.choice?'Check (first surface)':'Check: low support or 2nd surface');if(d.warning_text)w.title=d.warning_text;card.append(w);}
    // with the candidates active, the list of layers replaces the button of the second surface
    const layered=m.lrp?.card(record,card,verified);
    // the second surface only with the option «Alternative surfaces along the ray»; a point already
    // moved to it (older project) keeps the way back
    const offered=!layered&&!p?.choice&&vector(d.alternative_project_xyz)&&(m.lrp?.offers?.(record)??false);
    if(!layered&&(p?.choice||offered)){
      const alt=el('div','np-alt');
      alt.append(Object.assign(el('span',null,p?.choice?'Showing the '+(Number.isInteger(p.layerIndex)&&p.layerIndex>1?(p.layerIndex===2?'3rd':(p.layerIndex+1)+'th'):'2nd')+' surface':
        '2nd surface '+surfaceText(d.alternative_depth-p.depth,d.alternative_ratio,T)),{title:p?.choice?'':SURFACE_TIP}));
      const b=el('button','useAlternative',p?.choice?'First surface':'Use');b.type='button';
      b.title=p?.choice?'Back to the first surface':'Move the point to the second surface (recorded as an event; First surface undoes it)';
      b.onclick=()=>useAlternative(record,q,!p?.choice);alt.append(b);card.append(alt);
    }
    if(m.view3d?.rayMissing(record))card.append(el('p','rp-agree','Ray not shown: this record has no camera (old session)'));
    host.append(card);fill(record);
  }
  // what arrives after the LRP (distances, the other methods) is written in the same card; called at every redraw
  function fill(record){
    const row=$('rpAgree');if(!row||!record)return;
    const p=record.results?.['Nuovo picker'],T=projectT()??Number(record.settings?.T),D=m.distances?.(record,p)||{};
    const put=(id,v,text)=>{const n=$(id),k=$(id+'K'),c=distanceClass(v??undefined,T);if(!n)return;n.hidden=k.hidden=!c;n.textContent=c?text:'';n.className='np-v '+(c?.key||'');n.title=c?c.label+' · '+CLASS_LEGEND:'';};
    put('rpCardE57',D.e57,epsText(D.e57/T));put('rpCardMesh',D.mesh?.distance,D.mesh?epsText((D.mesh.along_ray<0?-1:1)*D.mesh.distance/T,true):'');
    const methods={};
    for(const [k,q] of Object.entries(record.results||{}))if(q)methods[k]={status:q.status,failure:q.failure,depth:vector(q.xyz)&&vector(record.C)&&vector(record.r)?q.xyz.reduce((s,x,i)=>s+(x-record.C[i])*record.r[i],0):q.depth};
    const a=m.blind||record.acquisition?.blind&&m.session?.active?null:agreement(methods,T);
    row.hidden=!a?.shown;row.textContent=a?.shown?a.agree+' of '+a.computed+' methods agree':'';
  }
  // The user chooses the second hypothesis of the LRP (or goes back to the first). The point stays on the click ray.
  // The indicators (support, thickness, warning) describe the first surface: with the second one chosen they stay saved in
  // first.diagnostics and the record says so (indicators_refer_to). The E57 distance of the chosen surface is measured
  // at once, before the event is recorded, if the verified E57 is loaded.
  async function useAlternative(record,q,toAlternative){
    const p=record.results[q.label];if(!p?.id)return;
    const point=m.points.find(o=>o.id===p.id&&o.dataset===record.dataset);
    const d=q.diagnostics;
    if(toAlternative){
      p.first={xyz:p.xyz,depth:p.depth,reference:p.reference??null,fixedDisplacement:p.fixedDisplacement??null,diagnostics:p.diagnostics??d,vb:p.vb??null};
      Object.assign(p,{xyz:d.alternative_project_xyz,depth:d.alternative_depth,choice:'seconda ipotesi',reference:null,fixedDisplacement:null,
        diagnostics:{...(p.diagnostics??d),indicators_refer_to:'first surface',selected_surface:'second'}});
      if(m.nearestReference&&m.sameReference?.(record)){
        try{const ref=await m.nearestReference(p.xyz);if(p.choice)p.reference=ref;}catch(e){p.referenceError=e.message;}
      }
    }else if(p.first){
      Object.assign(p,{xyz:p.first.xyz,depth:p.first.depth,reference:p.first.reference,fixedDisplacement:p.first.fixedDisplacement,diagnostics:p.first.diagnostics});
      // going back to the first surface also removes the chosen layer and the VB (layer center) of the layer left
      if('vb' in p.first){if(p.first.vb)p.vb=p.first.vb;else delete p.vb;}
      delete p.choice;delete p.first;delete p.referenceError;delete p.layerIndex;
    }
    if(point)Object.assign(point,{xyz:p.xyz,depth:p.depth,choice:p.choice??null,reference:p.reference});
    m.draw?.syncShapes?.();  // the vertices of the drawings follow the chosen point (second surface or back to the first)
    m.session?.event?.(record,{event:toAlternative?'seconda_ipotesi_scelta':'prima_ipotesi_ripristinata'});
    if(m.viewer)m.viewer.app.renderNextFrame=true;
    refresh?.();m.records.refresh();show(record);
    const dist=p.reference?.distance;
    status(toAlternative?'Second surface selected for '+record.id+(Number.isFinite(dist)?' · reference '+dist.toFixed(Math.max(0,Math.min(8,Number(document.getElementById('digits')?.value)||4))):' (no verified E57 loaded)')+'.':'First surface restored for '+record.id+'.');
  }
  // referenceOnly = the view changed after the measurement: only the E57 distances of the points are computed (they do
  // not depend on the view), not the E57 point of the Inspector at the pixel (it needs the view of the click)
  async function evaluations(record,result,mode,x,y,invalid,query,includeFrozen,includeAnchor,referenceOnly=false){
    const fixed={status:'UNAVAILABLE',xyz:null,row:null};
    const nearest={};
    if(!m.referenceVerified()||m.referenceDatasetId!==record.dataset){
      fixed.reason=m.reference?.validation?.reason??'No reference cloud is attached to this scene.';return {fixed,nearest};
    }
    // the E57 point at the pixel is searched even with the Inspector off, like the E57 distances of the methods
    if(!m.viewer){fixed.reason='No scene is open.';return {fixed,nearest};}
    else if(referenceOnly||invalid())fixed.reason='View changed after the measurement: the E57 point at the clicked pixel was not computed.';
    else {
      try {
        const bounds=m.viewer.app.graphicsDevice.canvas.getBoundingClientRect();
        const inspected=await m.viewer.metrology.picker.pickSurface(x/bounds.width,y/bounds.height);
        if(invalid())throw Error('View changed.');
        if(!inspected)throw Error('No Inspector surface at the clicked pixel.');
        const p=inspected.position,anchor=m.toSource([p.x,p.y,p.z]);
        const hit=await query(anchor);
        if(!vector(hit.reference))throw Error('The E57 index returned no point.');
        Object.assign(fixed,{status:'VALID',source:'E57 nearest to the native Inspector surface at the clicked pixel',anchor_xyz:anchor,xyz:hit.reference,row:hit.row,reference_sha256:m.reference.sourceSHA256});
      } catch(e){fixed.reason=e.message;}
    }
    const keys=mode==='compare'?['plane','adaptive']:[mode];
    if(includeFrozen)keys.push('frozen');if(includeAnchor&&mode!=='r18')keys.push('r18');
    await Promise.all(keys.map(async key=>{
      const q=key==='r18'?(mode==='r18'?result:result.r18_anchor):result[key];
      if(!vector(q?.xyz))return;
      const project=q.project_xyz??m.projectFromLocal(q.xyz);
      try{nearest[key]=await query(project);}
      catch(e){nearest[key]={status:'UNAVAILABLE',reason:e.message};}
    }));
    return {fixed,nearest};
  }
  async function measure(record,x,y,publish=()=>{}){
    const started=performance.now(),v=m.viewer,ref=m.reference,mode=select.value,includeFrozen=$('showFrozen').checked;
    const includeAnchor=m.workbench?.selectedKeys().includes('r18')??false;
    const rect=v.app.graphicsDevice.canvas.getBoundingClientRect(),u=x/rect.width,vv=y/rect.height;
    const invalid=()=>m.viewer!==v||m.current?.id!==record.dataset||m.reference!==ref||!m.records.sameView(record)||m.cancel;
    let capture=null,result=null;
    try{
      if(m.precisionPreparationError)throw Error('Gaussian precision preparation failed. '+m.precisionPreparationError);
      if(!isPly(m.current?.id===record.dataset?m.current:record))throw Error('Precision surface fitting requires a Gaussian PLY. Other scene tools remain available.');
      if(u*v.app.graphicsDevice.width<2||vv*v.app.graphicsDevice.height<2||u*v.app.graphicsDevice.width>=v.app.graphicsDevice.width-2||vv*v.app.graphicsDevice.height>=v.app.graphicsDevice.height-2)throw Error('Click farther from the viewport edge.');
      status('Capturing the clicked ray.');
      const cs=performance.now();
      if(mode==='nuovo'){
        // LRP: camera, pixel and ray are enough; no GPU reading of centers or fragments.
        const camera=v.metrology.global.camera.camera,M=record.camera.model;
        for(const k of [0,4,8])if(Math.abs(Math.hypot(M[k],M[k+1],M[k+2])-1)>1e-5)throw Error('Scaled model transforms are unsupported for precision fitting.');
        const C=localXYZ(record.C,record.frame?.origin);
        capture={job:{id:record.id,dataset:record.name,anchor:'manual_click'},record:{C,r:record.r},
          V:Array.from(camera.viewMatrix.data),P:Array.from(camera.projectionMatrix.data),M,
          w:v.app.graphicsDevice.width,h:v.app.graphicsDevice.height,u,v:vv,frame:record.frame,
          css:{x,y,width:rect.width,height:rect.height,dpr:devicePixelRatio}};
        record.nuovoCapture=capture;
        status(LRP_NAME+'…');
        const t=performance.now();
        result=await post('pick',{scene:record.dataset,T:record.settings.T,capture,mode,lrp:m.lrp?.request()});  // hypotheses and VB (layer center) next to the picker
        const timing=result.timing??={};
        Object.assign(timing,{scene_request_ms:performance.now()-t,capture_ms:t-cs});
        record.precision=result;
        if(invalid())throw Error('View changed before the measurement finished.');
        const click=record.precisionClick=comparison(result,mode,{status:'UNAVAILABLE',reason:'Inspector pending'},{},false,false);
        if(enabled){
          const q=click.methods.nuovo;
          if(vector(q?.xyz)&&record.results[q.label]?.status!=='VALID'){
            const point={id:'P'+String(m.nextId++).padStart(3,'0'),method:q.label,name:record.id+' · '+q.label,precisionKey:'nuovo',referenceSHA256:record.referenceSHA256,precisionRingTone:q.diagnostics.warning?'#dda46a':null,color:precisionMethods.nuovo.color,xyz:q.xyz,localXYZ:q.local_xyz,depth:q.depth,sigma:null,spread:q.diagnostics.spread??null,rms:null,accuracy:null,dataset:record.dataset,datasetName:record.name,datasetSHA256:record.dataset,durationMs:result.timing?.total_ms};
            m.points.push(point);record.results[q.label]={...point,status:'VALID',lateral:0,diagnostics:q.diagnostics};
          }
          record.primary=precisionMethods.nuovo.label;
        }
        m.lrp?.attach(record,result);  // hypotheses along the ray and VB (fields layers, vb)
        publish();
        timing.click_ms=performance.now()-started;
        (record.timeline??={}).lrp_ms=timing.click_ms;  // when each method arrived (ms from the click)
        status('');
        // with deferred layers the "N layers" signal waits for the layers (layers(), after the click)
        const deferred=result.lrp_layers_deferred?.token;
        if(enabled&&!deferred)m.lrp?.picked(record);  // "N layers" signal above the scene
        // live = view of the click still valid (E57 point of the Inspector); keep = the E57 distances can still be
        // written (same record, same E57), even if the view has changed
        return {
        // LRP layers (and experimental field size_px) requested after the click, on the same picker result:
        // the next click does not wait for them. The computation and the record format do not depend on this.
        async layers(clickStarted){
          if(!deferred)return;
          const t0=performance.now();
          try{
            const got=await post('pick-layers',{token:deferred});
            if(!m.records.owns(record))return;
            Object.assign(timing,{layers_ms:got.timing?.layers_ms,layers_request_ms:performance.now()-t0,layers_waited_ms:got.timing?.waited_ms});
            result.lrp_layers=got.lrp_layers;m.lrp?.attach(record,{lrp_layers:got.lrp_layers});
          }catch(e){
            if(!m.records.owns(record))return;
            result.lrp_layers={status:'FAILED',error:e.message,hypotheses:[]};m.lrp?.attach(record,result);
          }
          (record.timeline??={}).layers_ms=performance.now()-(clickStarted??started);
          if(enabled&&m.records.current()===record)m.lrp?.picked(record);
        },
        async evaluate(live,query,{keep=live,referenceOnly=false}={}){
          const t0=performance.now();
          const {fixed,nearest}=await evaluations(record,result,mode,x,y,()=>!live(),query,false,false,referenceOnly);
          if(!keep())return;
          timing.evaluation_ms=performance.now()-t0;
          const c=record.precisionClick=comparison(result,mode,fixed,nearest,false,false);
          const q=c.methods.nuovo,p=record.results[q?.label];
          if(!p?.id||p.status!=='VALID')return;
          const actual=m.points.find(point=>point.id===p.id&&point.dataset===record.dataset);
          const info={reference:q.nearest_reference?.reference?{...q.nearest_reference,referenceSHA256:record.referenceSHA256}:null,
            fixedInspector:fixed,fixedDisplacement:q.fixed_displacement};
          Object.assign(p,info);if(actual)Object.assign(actual,info);
          await m.lrp?.evaluated(record,query,keep);  // E57 distance of the VB point
        }};
      }
      // The centre-ID and optical passes own separate buffers. Keep one camera
      // snapshot and wait for both readbacks, including through cancellation.
      const [centreRead,opticalRead]=await Promise.allSettled([
        m.centreInspector.pick(x,y,{tolerance:15}).then(value=>({value,ms:performance.now()-cs})),
        m.records.capture(record)
      ]);
      if(centreRead.status==='rejected')throw centreRead.reason;
      if(opticalRead.status==='rejected')throw opticalRead.reason;
      const {value:centre,ms:centreMs}=centreRead.value,raw=opticalRead.value;
      if(invalid())throw Error('View changed. Repeat the click.');
      if(!centre)throw Error('No Gaussian centre within the initial picking tolerance.');
      Object.defineProperty(record,'precisionCentre',{value:{pick:centre,tolerance:15},configurable:true});
      if(invalid())throw Error('View changed. Repeat the click.');
      const camera=v.metrology.global.camera.camera,M=record.camera.model;
      for(const k of [0,4,8])if(Math.abs(Math.hypot(M[k],M[k+1],M[k+2])-1)>1e-5)throw Error('Scaled model transforms are unsupported for precision fitting.');
      const C=localXYZ(record.C,record.frame?.origin),analysis=analyse(raw.samples,record.settings.T,record.C,record.r);
      capture={job:{id:record.id,dataset:record.name,anchor:'manual_click'},record:{C,r:record.r,results:{Centres:{status:'VALID',xyz:centre.xyz,centerId:centre.id}}},pixels:raw.pixels.map(p=>({...p,events:p.events.map(e=>[e.order,e.z,e.xy[0],e.xy[1],e.rgba[3]])})),profile:{samples:raw.samples,analysis:record.frame?.origin.some(n=>n!==0)?{...analysis,groups:analysis.groups.map(g=>({...g,xyz:localXYZ(g.xyz,record.frame.origin)}))}:analysis,ray:raw.ray,fragments:raw.fragments,batch_ms:raw.ms},V:Array.from(camera.viewMatrix.data),P:Array.from(camera.projectionMatrix.data),M,w:v.app.graphicsDevice.width,h:v.app.graphicsDevice.height,u,v:vv,frame:record.frame};
      if(recording){const canvas=document.createElement('canvas');canvas.width=640;canvas.height=Math.round(640*rect.height/rect.width);canvas.getContext('2d').drawImage(v.app.graphicsDevice.canvas,0,0,canvas.width,canvas.height);capture.preview_png=canvas.toDataURL('image/png');}
      status('Fitting '+modes[mode]+'.');
      const deferred={status:'UNAVAILABLE',reason:'Inspector pending'};
      function showResult(value,method,pointKeys){
        const click=record.precisionClick=comparison(value,method,deferred,{},includeFrozen,includeAnchor);
        if(enabled){
          for(const key of click.displayed){
            if(!pointKeys.includes(key))continue;
            const q=click.methods[key];if(!vector(q?.xyz)||record.results[q.label]?.status==='VALID')continue;
            const point={id:'P'+String(m.nextId++).padStart(3,'0'),method:q.label,name:record.id+' · '+q.label,precisionKey:key,referenceSHA256:record.referenceSHA256,precisionRingTone:q.diagnostics.warning?'#dda46a':null,color:precisionMethods[key].color,xyz:q.xyz,localXYZ:q.local_xyz,depth:q.depth,sigma:null,rms:null,accuracy:null,dataset:record.dataset,datasetName:record.name,datasetSHA256:record.dataset,durationMs:value.timing?.total_ms};
            m.points.push(point);record.results[q.label]={...point,status:'VALID',lateral:0};
          }
          record.primary=precisionMethods[method==='compare'?'plane':method].label;
        }
        publish();
      }
      const t=performance.now();
      const request={scene:record.dataset,T:record.settings.T,capture,mode,record:recording,publish_anchor:includeAnchor&&mode!=='r18'};
      result=mode==='compare'||request.publish_anchor
        ?await progressivePick(request,(method,partial)=>{if(!invalid())showResult(partial,method,[method]);})
        :await post('pick',request);
      const timing=result.timing??={};
      Object.assign(timing,{scene_request_ms:performance.now()-t,centre_ms:centreMs,native_probe_ms:raw.ms,gpu_capture:raw.perf??null});
      record.precision=result;
      if(result.record_token){tokens.add(result.record_token);syncTokens();}
      if(invalid())throw Error('View changed before the measurement finished.');
      showResult(result,mode,mode==='compare'?['plane','adaptive','r18','frozen']:[mode,'r18','frozen']);
      timing.click_ms=performance.now()-started;
      status('');
      // Keep the captured optical data on this record. Mount the graphs only
      // after the coordinate publication, and never resample this ray for UI.
      Object.defineProperty(record,'attachOptics',{configurable:true,value:()=>{
        Object.assign(record,{samples:raw.samples,analysis,profileMs:raw.ms,profileStatus:'VALID',reads:raw.reads});
        delete record.attachOptics;
      }});
      m.nativeCampaignObservation?.({capture,result,record});
      return {async evaluate(live,query,{keep=live,referenceOnly=false}={}){
        const started=performance.now();
        const {fixed,nearest}=await evaluations(record,result,mode,x,y,()=>!live(),query,includeFrozen,includeAnchor,referenceOnly);
        if(!keep())return;
        timing.evaluation_ms=performance.now()-started;
        const click=record.precisionClick=comparison(result,mode,fixed,nearest,includeFrozen,includeAnchor);
        for(const key of click.displayed){
          const q=click.methods[key],p=record.results[q?.label];
          if(!p?.id||p.status!=='VALID')continue;
          const actual=m.points.find(point=>point.id===p.id&&point.dataset===record.dataset);
          if(!actual)continue;
          const info={reference:q.nearest_reference?.reference?{...q.nearest_reference,referenceSHA256:record.referenceSHA256}:null,
            fixedInspector:fixed,fixedDisplacement:q.fixed_displacement};
          Object.assign(p,info);Object.assign(actual,info);
        }
      }};
    }catch(e){
      if(invalid())record.invalidated=true;
      // the service sends "line | JSON details"; the line is shown, the reason goes into the session
      const [shown,extra]=String(e.message).split(' | ');let noPoint=null;try{noPoint=extra?JSON.parse(extra):null;}catch{noPoint=null;}
      record.precisionClick={mode,error:shown,displayed:[],methods:{},frame:record.frame,timing:{click_ms:performance.now()-started}};
      for(const key of mode==='compare'?['plane','adaptive']:[mode]){const label=precisionMethods[key]?.label??key;if(record.results[label]?.status!=='VALID')record.results[label]={status:'FAILED',error:shown,failure:failureOf(e),...(noPoint?{reason:noPoint.reason,no_point:noPoint}:{})};}
      if(mode==='nuovo'&&enabled)record.primary=precisionMethods.nuovo.label;  // no fallback to another method
      if(recording&&mode!=='nuovo'&&!record.precision?.record_token){
        try{record.precision=await post('failure',{scene:record.dataset,T:record.settings.T,mode,capture,ray:{C:localXYZ(record.C,record.frame?.origin),r:record.r},error:e.message});tokens.add(record.precision.record_token);syncTokens();}
        catch(err){record.recording_error=err.message;}
      }
      show(record);status(shown+(record.recording_error?' Recording failed. '+record.recording_error:''));message(shown);return null;
    }
  }
  async function commit(record){
    if(record.precision?.record_token)try{await post('commit',{token:record.precision.record_token,measurement:record});}
    catch(e){record.recording_error=e.message;status('Recording update failed. '+e.message);}
  }
  return {fill,releaseScene(){},
    // light along the ray for the graph, on request, from the recorded capture of the click
    // also for clicks without the LRP (capture rebuilt from the record); want = ['window'] and/or ['pixel']
    profile:(record,capture,want)=>post('profile',{scene:record.dataset,T:record.settings.T,capture:capture||record.nuovoCapture,want}),get enabled(){return enabled},get recording(){return recording},get drawingMethods(){
    const keys=select.value==='compare'?['plane','adaptive']:[select.value];
    if(select.value!=='r18'&&select.value!=='nuovo'&&m.workbench?.selectedKeys().includes('r18'))keys.push('r18');
    return keys.map(k=>precisionMethods[k].label);
  },enable,measure,commit,show,save:()=>({version:'NP1',enabled,mode:select.value,frozen:false}),restore:q=>{enable(['R7','NP1'].includes(q?.version)?q.enabled!==false:true,false);select.value=modes[q?.mode]?q.mode:'nuovo';$('showFrozen').checked=false;syncThreshold();}};
}
