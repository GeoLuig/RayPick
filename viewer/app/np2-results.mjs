// «Review results» panel. Replay ▾ → Review results…
// A recorded session, or a risultati_mire.csv file (read only): click list with T class, d, d/T, time of the chosen method;
// filters by method, class and judgement; click on a row = camera of the click (restorePose) and, in the scene, the
// points of all the methods of that click with the ray. Judgement (OK / wrong / unsure, note) by click and method, saved
// as an event row "giudizio_risultato" in a review folder inside the session (result_reviews/review_<date>_<time>; the
// layer review uses layer_reviews). The files of the recorded session do not change. No method runs: only reading and camera.
import {restorePose,poseCheck} from './session-recorder.mjs';
import {METHODS,T_CLASSES,FAILED_TONE,distanceClass,epsText,displayText} from './np1-ui.mjs';
import {unit,sub,dot,add,mul} from './ray-math.mjs';
const $=id=>document.getElementById(id);
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;};
let base;
async function call(route,body){
  if(!base)base=fetch('/probe-endpoint.json').then(r=>r.json()).then(j=>j.url+'/session/').catch(e=>{base=null;throw e;});
  const r=await fetch(await base+route,{method:'POST',body:JSON.stringify(body)});const data=await r.json();
  if(!r.ok||data.error)throw Error(data.error||'Session service unavailable');return data;
}
const JUDGE=[['ok','OK','#43d269'],['wrong','Wrong','#e5443f'],['unsure','Unsure','#f2ea4b']];
export function installResults(state,{message,redraw}){
  const panel=el('section','np-campaign np-review np2-results');panel.id='np2Results';panel.hidden=true;
  panel.innerHTML=`<header><strong>Session</strong><button type="button" class="np-float-x" id="np2ResClose" title="Close (every judgment is already saved)">×</button></header>
<label class="np-field" title="Folder of a recorded session (clicks.jsonl, session.json), or a results table risultati_mire.csv or its folder. Read only: judgments go to a review folder inside the session, or to review_results_giudizi.jsonl next to the .csv.">Session folder or risultati_mire.csv<span class="np-rec-row"><input id="np2ResFolder" type="text" spellcheck="false" autocomplete="off"><button type="button" id="np2ResBrowse">Choose…</button><button type="button" id="np2ResLoad">Load</button></span></label>
<div class="np2-res-filters"><label>Method <select id="np2ResMethod"></select></label><label>Class <select id="np2ResClass"><option value="">all</option>${T_CLASSES.map(c=>`<option value="${c.key}">${c.label}</option>`).join('')}<option value="failed">no point</option><option value="nod">no distance</option></select></label><label id="np2ResTypeBox" hidden>Type <select id="np2ResType"><option value="">all</option></select></label><label>Judgment <select id="np2ResJudged"><option value="">all</option><option value="none">not judged</option>${JUDGE.map(j=>`<option value="${j[0]}">${j[1]}</option>`).join('')}</select></label></div>
<p id="np2ResSummary" class="np-muted"></p>
<div id="np2ResList" class="np2-res-list" role="listbox"></div>
<div id="np2ResJudge" class="np2-res-judge" hidden><span id="np2ResWhich"></span>${JUDGE.map(j=>`<button type="button" data-j="${j[0]}" style="--c:${j[2]}">${j[1]}</button>`).join('')}<input id="np2ResNote" type="text" placeholder="note (optional)" spellcheck="false"></div>
<p id="np2ResState" class="np-camp-state"></p>`;
  document.body.append(panel);state.panels?.register(panel,{key:'results',zone:'right',handle:'header'});
  const say=t=>{$('np2ResState').textContent=t;};
  let data=null,active=null,review=null,working=false;
  const msel=$('np2ResMethod');
  const T0=()=>Number(data?.clicks?.find(c=>c.T>0)?.T)||null;
  const key=(c,m)=>c.click+'|'+m;
  // NON_CALCOLATO (not computed): point outside the denominator, not a failure: it goes under «no distance»
  const classOf=(c,m)=>{const q=c.methods[m];if(!q)return null;if(q.status==='NON_CALCOLATO')return 'nod';if(q.status!=='VALID')return 'failed';const k=distanceClass(q.d,c.T||T0());return k?k.key:'nod';};
  function render(){
    const list=$('np2ResList');list.replaceChildren();if(!data){$('np2ResSummary').textContent='';return;}
    const both=data.session?.reference_mode==='both',onMesh=data.session?.reference_mode==='mesh';
    const m=msel.value,fc=$('np2ResClass').value,fj=$('np2ResJudged').value,ft=data.mode==='csv'?$('np2ResType').value:'';
    let shown=0;const counts={};
    for(const c of data.clicks){
      const cls=classOf(c,m);counts[cls]=(counts[cls]||0)+1;
      if(!c.methods[m])continue;if(ft&&c.tipo!==ft)continue;
      const j=data.judged[key(c,m)]||(c.methods[m].giudizio_csv?{judgment:c.methods[m].giudizio_csv}:null);
      if(fc&&cls!==fc)continue;if(fj==='none'&&j)continue;if(fj&&fj!=='none'&&j?.judgment!==fj)continue;
      const q=c.methods[m],k=distanceClass(q.d,c.T||T0());shown++;
      const row=el('button','np2-res-row'+(active===c?' sel':''));row.type='button';if(both)row.style.gridTemplateColumns='minmax(0,1fr) auto auto auto auto auto auto';row.setAttribute('role','option');
      const nc=q.status==='NON_CALCOLATO',fl=q.status!=='VALID'&&!nc;const chip=el('span','np2-cls',nc?'not computed':fl?'no point':k?k.label:'—');chip.style.setProperty('--cls',fl?FAILED_TONE:k?.color||'#5b646d');
      row.append(el('span','np2-res-id',data.mode==='csv'?String(c.id)+(c.tipo?' · '+c.tipo:''):'#'+c.click+' '+(c.id||'')),chip,el('span','np2-v',Number.isFinite(q.d)?q.d.toPrecision(3):'—'),
        el('span','np2-v',k?epsText(k.ratio):'—'),...(both?[(()=>{const km=distanceClass(q.d_mesh??undefined,c.T||T0()),n=el('span','np2-cls','mesh '+(km?epsText(km.ratio):'—'));n.style.setProperty('--cls',km?.color||'#5b646d');return n;})()]:[]),el('span','np2-v',Number.isFinite(q.ms)?Math.round(q.ms)+' ms':'—'),
        el('span','np2-res-j',j?(JUDGE.find(x=>x[0]===j.judgment)?.[1]||j.judgment):''));
      if(q.status!=='VALID')row.title=displayText(q.reason||q.status);if(data.mode==='csv'&&!c.camera)row.title=(row.title?row.title+' · ':'')+'camera not restorable: '+(c.camera_motivo||'archive');
      row.onclick=()=>void goTo(c);list.append(row);
    }
    const name=METHODS.find(x=>x.key===m)?.name||m;
    $('np2ResSummary').textContent=`${data.session.name} · ${data.clicks.length} clicks · ${name}${onMesh?' · distances to the mesh':both?' · E57 (mesh in the last chip)':''}: `+
      [...T_CLASSES.map(c=>c.label+' '+(counts[c.key]||0)),'no point '+(counts.failed||0),'no distance '+(counts.nod||0)].join(' · ')+` · shown ${shown}`+(data.statistics?'':' · distances from the records (no statistiche.json)');
    const jbox=$('np2ResJudge');jbox.hidden=!active||!active.methods[m];
    if(active)$('np2ResWhich').textContent='Click #'+active.click+' · '+name+': ';
  }
  async function load(folder){
    if(!folder){say('Choose the folder of a recorded session.');return;}
    say('Loading…');
    try{data=await call('results_load',{folder:folder.trim()});}catch(e){data=null;say('Cannot load: '+e.message);render();return;}
    active=null;review=null;
    const keys=[...new Set(data.clicks.flatMap(c=>Object.keys(c.methods)))].filter(k=>k!=='GS');
    const order=METHODS.map(x=>x.key).filter(k=>keys.includes(k)).concat(keys.filter(k=>!METHODS.some(x=>x.key===k)));
    msel.replaceChildren(...order.map(k=>{const o=el('option',null,METHODS.find(x=>x.key===k)?.name||k);o.value=k;return o;}));
    {const box=$('np2ResTypeBox'),sel=$('np2ResType');box.hidden=data.mode!=='csv';if(data.mode==='csv'){const types=[...new Set(data.clicks.map(c=>c.tipo).filter(Boolean))];sel.replaceChildren(el('option',null,'all'),...types.map(t=>{const o=el('option',null,t);o.value=t;return o;}));sel.firstChild.value='';}}
    say(Object.keys(data.judged).length?Object.keys(data.judged).length+' judged':'');
    render();redraw?.();
  }
  async function goTo(c){
    if(working||!state.viewer)return;
    if(c.dataset&&c.dataset!==state.current?.id){say('Open the scene of the session first ('+(c.name||c.dataset)+').');return;}
    if(!c.rec?.C||!c.rec?.r){active=c;render();redraw?.();say('No camera for this target ('+(c.camera_motivo||'not recorded')+'): its points are listed but the view cannot go back to it.');return;}
    working=true;active=c;render();
    try{
      while(state.busy)await new Promise(r=>setTimeout(r,100));
      state.nav?.setMode?.('navigate');
      const pose=await restorePose(state.viewer,c.rec,state.toWorld);await new Promise(r=>setTimeout(r,250));
      const check=poseCheck(state.viewer,c.rec);
      say((data.mode==='csv'?'Target '+c.id:'Click #'+c.click)+': camera '+(data.mode==='csv'&&!c.camera?'rebuilt from the recorded ray (not restorable: '+(c.camera_motivo||'archive')+')':check.exact?'restored':pose.full?'restored (other window size)':'rebuilt from the recorded ray'));
    }catch(e){say('Cannot restore the camera: '+e.message);}
    finally{working=false;render();redraw?.();if(state.viewer)state.viewer.app.renderNextFrame=true;}
  }
  async function judge(j){
    const m=msel.value;if(!active||!data||!active.methods[m])return;
    try{
      if(data.mode==='csv'){const q=active.methods[m];const rec={event:'giudizio_risultato',of_click:active.click,id:active.id,tipo:active.tipo,method:m,judgment:j,note_text:$('np2ResNote').value||null,
        shown:{status:q.status,d:q.d,T:active.T,ratio:Number.isFinite(q.d)&&active.T>0?q.d/active.T:null},utc:new Date().toISOString(),app:'RayPick',app_version:'1.0'};
        const r=await call('results_judge',{csv:data.csv,record:rec});data.judged[key(active,m)]={judgment:j,note:rec.note_text,utc:rec.utc,review:r.file};$('np2ResNote').value='';say('Saved: '+active.id+' · '+j+' · '+r.file);render();return;}
      if(!review){const r=await call('review_start',{kind:'results',folder:data.folder,review_of:{id:data.session.id,clicks_sha256:data.clicks_sha256},note:'Review of the results of '+data.session.name,scene:data.session.scene,reference:data.session.reference});review={sid:r.session,folder:r.folder};}
      const q=active.methods[m];
      const rec={event:'giudizio_risultato',of_click:active.click,id:active.id,method:m,judgment:j,note_text:$('np2ResNote').value||null,
        shown:{status:q.status,d:q.d,T:active.T,ratio:Number.isFinite(q.d)&&active.T>0?q.d/active.T:null},utc:new Date().toISOString(),app:'RayPick',app_version:'1.0'};
      await call('append',{session:review.sid,record:rec});
      data.judged[key(active,m)]={judgment:j,note:rec.note_text,utc:rec.utc,review:review.folder};$('np2ResNote').value='';
      say('Saved: click #'+active.click+' · '+j+' · '+review.folder);render();
    }catch(e){say('Not saved: '+e.message);}
  }
  async function finish(){if(review){const r=review;review=null;try{await call('stop',{session:r.sid});}catch{}}}
  for(const b of panel.querySelectorAll('[data-j]'))b.onclick=()=>void judge(b.dataset.j);
  for(const id of ['np2ResMethod','np2ResClass','np2ResJudged','np2ResType'])$(id).onchange=()=>{render();redraw?.();};
  $('np2ResLoad').onclick=()=>void load($('np2ResFolder').value);
  $('np2ResFolder').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();void load($('np2ResFolder').value);}});
  $('np2ResBrowse').onclick=async()=>{try{const r=await fetch('/api/select-folder?initial='+encodeURIComponent($('np2ResFolder').value)).then(x=>x.json());if(r.path){$('np2ResFolder').value=r.path;void load(r.path);}}catch(e){say('Choose: '+e.message);}};
  $('np2ResClose').onclick=()=>void close();
  function open(){
    if(state.session?.active){message('Stop the recording first: Review results shows the distances to the reference point cloud.');return;}
    if(state.review?.showing)void state.review.close?.();
    panel.hidden=false;redraw?.();
    if(!$('np2ResFolder').value)call('defaults',{}).then(d=>{if(!$('np2ResFolder').value)$('np2ResFolder').value=d.last_folder||'';}).catch(()=>{});
    if(!data)say('Choose the folder of a recorded session, then Load.');
  }
  async function close(){panel.hidden=true;active=null;redraw?.();await finish();}
  // in the scene, with the panel open and a row chosen: the points of each method of that click (colour of the method,
  // ring in the colour of the class) and the ray of the click; nothing else
  function draw(ctx,screen,cam){
    const c=active;if(!c||panel.hidden||(c.dataset&&c.dataset!==state.current?.id))return;
    const r=unit(c.rec.r),pts=Object.entries(c.methods).filter(([,q])=>q.status==='VALID'&&Array.isArray(q.xyz));
    if(pts.length){const ts=pts.map(([,q])=>dot(sub(q.xyz,c.rec.C),r)),lo=Math.min(...ts),hi=Math.max(...ts),pad=Math.max(.3*(hi-lo),1e-3*hi);
      const a=screen(add(c.rec.C,mul(r,Math.max(0,lo-pad)))),b=screen(add(c.rec.C,mul(r,hi+pad)));
      if(a[2]>cam.near&&b[2]>cam.near){ctx.save();ctx.strokeStyle='#ffffffaa';ctx.lineWidth=1.2;ctx.setLineDash([5,4]);ctx.beginPath();ctx.moveTo(a[0],a[1]);ctx.lineTo(b[0],b[1]);ctx.stroke();ctx.restore();}}
    for(const [k,q] of pts){
      const [x,y,z]=screen(q.xyz);if(z<=cam.near)continue;const m=METHODS.find(v=>v.key===k),cls=distanceClass(q.d,c.T||T0());
      ctx.beginPath();ctx.arc(x,y,k===msel.value?6.5:4.5,0,2*Math.PI);ctx.fillStyle=m?.color||'#ffffff';ctx.fill();
      ctx.lineWidth=2.2;ctx.strokeStyle=cls?.color||'#25282a';ctx.stroke();
    }
  }
  const rec=$('sessionRecord');
  if(rec)new MutationObserver(()=>{if(rec.getAttribute('aria-pressed')==='true'&&!panel.hidden){void close();message('Review results closed: a recording started.');}}).observe(rec,{attributes:true,attributeFilter:['aria-pressed']});
  const item=el('button',null,'Review results…');item.type='button';item.id='np2ResultsOpen';
  item.title='Load a recorded session: list of clicks by method and class of T, filters, go back to a click, and a judgment per click and method (saved in a review folder inside the session; the recorded files are not changed)';
  item.onclick=()=>open();
  const anchor=$('np1ReviewOpen')||$('sessionReplay');if(anchor?.parentElement)anchor.after(item);else $('np1MenuReplay')?.querySelector('.np-menu-body')?.append(item);
  return {open,close,load,goTo:n=>{const c=data?.clicks.find(x=>x.click===n);return c?goTo(c):Promise.resolve();},judge,draw,
    get showing(){return !panel.hidden&&!!active;},get data(){return data;}};
}
