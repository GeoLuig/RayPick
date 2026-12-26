// Default T of each scene.
// T judges the results against the laser (classes and colors); the methods do not use it to choose the point.
// A wrong T changes all the statistics, so each scene has its default T, set automatically when the scene is opened
// (not when a project is reopened, which has its own T): from the catalogue (viewer/datasets.json, field "T") or, for a PLY
// not in the catalogue, from scene_tolerances.json next to the app, by the hash of the PLY. For a new PLY the T is asked
// once and remembered. The service is that of the sessions (session_recorder.py, routes scene_t and scene_t_remember).
const $=id=>document.getElementById(id);
let base;
async function endpoint(){
  if(!base)base=fetch('/probe-endpoint.json').then(r=>r.json()).then(j=>j.url+'/session/').catch(e=>{base=null;throw e});
  return base;
}
async function call(route,body){
  const r=await fetch(await endpoint()+route,{method:'POST',body:JSON.stringify(body)});
  const data=await r.json();
  if(!r.ok||data.error)throw Error(data.error||'Session service unavailable');
  return data;
}
export const fmtT=t=>Number.isFinite(Number(t))&&Number(t)>0?String(+Number(t).toPrecision(6)):'—';
// first of all, the table of the T values per project (soglie_T.json, read only)
export const SOURCE_TEXT={'project table':'project table (soglie_T.json)',catalog:'scene default (catalog)',remembered:'scene default (remembered for this PLY)',preset:'scene default (preset for this PLY)'};
export const sameT=(a,b)=>Number(a)>0&&Number(b)>0&&Math.abs(Number(a)-Number(b))<=1e-12*Math.max(1,Number(b));

export function installSceneT(state,{message}={}){
  let info={T:null,source:null,sha:null,name:null};
  const dlg=document.createElement('dialog');dlg.id='np1SceneTDialog';dlg.className='np-record np-scene-t';
  dlg.innerHTML=`<form method="dialog"><header><strong>Target metric threshold ε for this scene</strong></header>
<p>The scene <b id="np1SceneTName"></b> has no ε yet. It is the distance from the reference within which you consider a measured point acceptable: it grades the results (green ≤ ε, yellow ε–2.5 ε, red 2.5–5 ε, violet &gt; 5 ε); no method uses it to compute the point.</p>
<label class="np-field">ε, in the units of the scene file<input id="np1SceneTValue" type="number" step="any" min="0.000000001" autocomplete="off"></label>
<p class="np-muted">The value is remembered for this scene. You can change ε in the toolbar at any time.</p>
<footer><button value="cancel" type="submit" title="Keep the current ε without remembering it; you will be asked again next time">Not now</button><button value="ok" class="np-primary" type="submit" id="np1SceneTOk">Use and remember</button></footer></form>`;
  document.body.append(dlg);
  // Enter in the field does not close the window: only the button confirms
  dlg.querySelector('form').addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.tagName==='INPUT')e.preventDefault();});
  function setT(T){
    const i=$('projectT');if(!i||!(Number(T)>0))return;
    i.value=String(T);i.dispatchEvent(new Event('input'));i.dispatchEvent(new Event('change'));
  }
  function publish(){state.sceneTInfo={...info};window.dispatchEvent(new Event('np1-scene-t'));}
  async function lookup(dataset){
    const sha=dataset?.sha256||dataset?.id||null,catalog=Number.isInteger(dataset?.catalogScene)?dataset.catalogScene:null;
    try{const r=await call('scene_t',{sha256:sha,catalog});return {...r,sha,name:dataset?.name||null};}
    catch(e){return {T:null,source:null,sha,name:dataset?.name||null,error:e.message};}
  }
  // when a scene is opened; restoring = a project is reopened (T stays that of the project)
  async function onOpen(dataset,{restoring=false}={}){
    info=await lookup(dataset);
    if(!restoring&&info.T){setT(info.T);message?.('T = '+fmtT(info.T)+' project units · '+SOURCE_TEXT[info.source]+' of '+(dataset?.name||'this scene')+'.');}
    publish();return {...info};
  }
  async function remember(T){
    if(!info.sha)throw Error('No scene open');
    const r=await call('scene_t_remember',{sha256:info.sha,name:info.name,T:Number(T)});
    info={...info,T:r.T,source:r.source};publish();return r;
  }
  // after the scene is loaded: for a PLY without a default T, the T is asked once
  async function askIfNew({restoring=false}={}){
    if(restoring||info.T||info.error||!info.sha||dlg.open)return false;
    $('np1SceneTName').textContent=info.name||'';
    const v=$('np1SceneTValue');v.value=String(Number($('projectT')?.value)||'');
    dlg.returnValue='';dlg.showModal();v.focus();v.select();
    await new Promise(res=>dlg.addEventListener('close',res,{once:true}));
    if(dlg.returnValue!=='ok')return false;
    const T=Number(v.value);
    if(!(T>0)){message?.('T not remembered: enter a positive value.');return false;}
    try{await remember(T);setT(T);message?.('T = '+fmtT(T)+' project units, remembered for '+(info.name||'this scene')+'.');return true;}
    catch(e){message?.('T not remembered: '+e.message);return false;}
  }
  return {onOpen,askIfNew,remember,setT,get info(){return {...info};}};
}
