// Later review of the layers of the Light-Return Picker (LRP).
// After a blind recording, or one with the automatic layer, it shows
// which clicks had more than one layer along the ray, and checks if a choice made by hand changes the result.
// - "Review LRP layers…": choose the folder of a recorded session (or a folder that contains sessions).
// - List of the clicks with two or more layers (results['Nuovo picker'].layers.hypotheses), with the acquisition mode
//   (acquisition.blind / autoLayer), the warning and, for each layer: shift along the ray from layer 1 (automatic,
//   v1.1), evidence, support, distance from the E57 (layer 1 as recorded; the others measured now, if the same E57
//   is open). The E57 distances can be hidden until the choice (a choice made while seeing them is not an independent
//   check: the file records if they were on the screen).
// - "Go to the click" restores the camera of the click (restorePose) and draws the numbered layers on the scene, with
//   the ray: from the view of the click they fall on the same pixel; when the view turns, they separate.
// - "Use" / "Keep layer 1": the choice is an event row "revisione_strato" (same format as the other event rows:
//   the record of the click with the chosen layer applied as in np1-lrp.mjs choose, plus candidate and review) written
//   in a review session <session>/layer_reviews/review_<date>_<time>/. The files of the recorded session do not change;
//   the loaded record does not enter the project or the recovery copy (the work is done on a copy).
// - It does not open during a recording (it shows layers and E57) and it closes if a recording starts.
// E57 distances are HIDDEN by default; showing them asks for a confirmation and every change
// is recorded (session.json of the review: e57.log; every choice: e57_shown, e57_switched_on_utc). Clicks are in
// RANDOM order (mulberry32 + Fisher-Yates with a new seed at every loading, recorded in session.json: order, and in every
// choice: review.order); the "Acquisition order" box puts them back in the order of acquisition.
import {restorePose,poseCheck} from './session-recorder.mjs';
import {saveOptions,projectT,distanceClass,LRP_NAME} from './np1-ui.mjs';
import {ray,unit,sub,add,mul,dot} from './ray-math.mjs';
const $=id=>document.getElementById(id);
const KEY='Nuovo picker',INK='#ff5c8a';
const isVec=p=>Array.isArray(p)&&p.length===3&&p.every(Number.isFinite);
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;};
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
const MODE={blind:'blind',auto:'automatic layer',normal:'normal'};
const modeOf=rec=>rec?.acquisition?.blind?'blind':rec?.acquisition?.autoLayer?'auto':'normal';

export function installReview(state,{message,redraw}){
  const panel=document.createElement('section');panel.id='np1Review';panel.className='np-campaign np-review';panel.hidden=true;
  panel.innerHTML=`<header><strong>Review LRP layers</strong><button type="button" class="np-float-x" id="np1RevClose" title="Close the review (every choice is already saved)">×</button></header>

<label class="np-field">Recorded session folder<span class="np-rec-row"><input id="np1RevFolder" type="text" spellcheck="false" autocomplete="off"><button type="button" id="np1RevBrowse" title="Choose the folder in a window in front of the app">Choose…</button><button type="button" id="np1RevLoad" class="np-primary">Load</button></span></label>
<div id="np1RevSessions" class="np-rev-sessions" hidden></div>
<p id="np1RevSummary" class="np-rev-summary" hidden></p>
<label class="np-check" title="Hidden by default. A layer chosen while the distances to the reference point cloud are visible is not an independent manual check: the reference is on the screen. Showing them asks for a confirmation; every choice records whether they were shown (review.e57_shown) and the review folder keeps when they were switched on or off. After a choice the distances of that click are shown anyway."><input type="checkbox" id="np1RevE57"> Show the E57 distances before choosing</label>
<div id="np1RevConfirm" class="np-rev-confirm" role="alertdialog" hidden><p><strong>Show the distances to the reference point cloud?</strong> Not an independent check · recorded</p><span class="np-rec-row"><button type="button" id="np1RevConfirmYes">Show them</button><button type="button" id="np1RevConfirmNo" class="np-primary">Keep them hidden</button></span></div>
<label class="np-check" title="By default the clicks are listed in a random order (seed recorded in the review folder), so that the order of acquisition does not guide the choice. Tick to list them in the order they were taken."><input type="checkbox" id="np1RevOrder"> Acquisition order (instead of random)</label>
<label class="np-check" title="A click is marked negligible when every layer after the first has both evidence (relative to layer 1) and support below the threshold: the second surface is practically absent. Hiding them only shortens this list; they stay in the data and are counted apart in the summary and in revisione_strati.py."><input type="checkbox" id="np1RevNegl"> Hide negligible layers (below <input type="number" id="np1RevNeglT" value="0.01" min="0" max="0.5" step="0.005">)</label>
<p class="np-muted np-rev-note">Δ and evidence: from layer 1</p>
<div id="np1RevList" class="np-rev-list"></div>
<p id="np1RevState" class="np-camp-state"></p>`;
  document.body.append(panel);
  state.panels?.register(panel,{key:'review',zone:'right',handle:'header'});
  const say=t=>{$('np1RevState').textContent=t;};
  const dec=()=>Math.max(0,Math.min(8,Number($('digits')?.value)||4));
  const num=v=>Number.isFinite(v)?v.toFixed(dec()):'—';
  const signed=v=>Number.isFinite(v)?(v>=0?'+':'')+v.toFixed(dec()):'—';

  let loaded=null;   // loaded session: {folder,sha,session,clicks,with_layers,modes,items,reviews}
  let review=null;   // open review session: {sid,folder,events}
  let active=null;   // click shown on the scene
  let working=false;
  // E57 distances hidden by default (showing them asks for a confirmation and is recorded) and clicks
  // in random order, with the seed recorded in the review folder (option: order of acquisition)
  let e57Log=[];     // {shown, utc}: every time the distances are shown or hidden in this review
  let order=null;    // {mode:'random'|'acquisition', seed, rule, clicks:[click numbers in the order shown]}
  // click with negligible layers = every layer after the first has evidence (relative to layer 1)
  // and support below the threshold (default 0.01: in the list with two decimals they appear as 0.00 or 0.01).
  // They can be hidden from the list; they stay in the data and are counted apart
  const neglT=()=>{const v=Number($('np1RevNeglT')?.value);return Number.isFinite(v)&&v>=0?v:0.01;};
  const negligible=it=>it.cands.length>=2&&it.cands.slice(1).every(c=>(Number(c.ratio)||0)<neglT()&&(Number(c.support)||0)<neglT());
  const mulberry32=a=>()=>{a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;};
  function arrange(){
    if(!loaded)return;
    const byN=[...loaded.items].sort((a,b)=>a.n-b.n);
    if($('np1RevOrder').checked){loaded.items=byN;order={mode:'acquisition',seed:loaded.seed,clicks:byN.map(it=>it.n)};}
    else{const rnd=mulberry32(loaded.seed),a=byN.slice();for(let i=a.length-1;i>0;i--){const j=Math.floor(rnd()*(i+1));[a[i],a[j]]=[a[j],a[i]];}
      loaded.items=a;order={mode:'random',seed:loaded.seed,rule:'mulberry32(seed) + Fisher-Yates on the clicks sorted by number',clicks:a.map(it=>it.n)};}
  }

  // ------------------------------------------------------------ loading
  function build(data){
    const items=data.multi.map(row=>{
      const rec=row.record,cands=state.lrp?.candidates?.(rec)||[];
      const prev=(data.reviews||[]).map(r=>({name:r.name,...(r.choices?.[String(row.click)]||{})})).filter(x=>Number.isInteger(x.index));
      return {row,rec,n:row.click,id:rec.id,mode:modeOf(rec),warning:!!(rec.results?.[KEY]?.diagnostics?.warning),cands,
        e57:cands.map(()=>null),live:Number.isInteger(data.live?.[rec.id])?data.live[rec.id]:null,prev,review:null,revealed:false,pose:null,went:false};
    }).filter(it=>it.cands.length>=2);
    const seed=crypto.getRandomValues(new Uint32Array(1))[0];  // a new seed for every loading (one review = one sitting)
    return {...data,sha:data.clicks_sha256,items,seed};
  }
  // E57 distances of each layer: layer 1 as recorded; the others measured now if the same E57 of the session is open
  async function distances(it){
    const p=it.rec.results?.[KEY]||{};
    it.cands.forEach((c,k)=>{if(!it.e57[k]&&k===0&&Number.isFinite(p.reference?.distance))it.e57[k]={distance:p.reference.distance,ref:p.reference,source:'recorded'};});
    if(!(state.nearestReference&&state.sameReference?.(it.rec)))return;
    for(const [k,c] of it.cands.entries()){
      if(it.e57[k])continue;
      try{const ref=await state.nearestReference(c.xyz);it.e57[k]={distance:ref.distance,ref:{...ref,referenceSHA256:state.reference.sourceSHA256},source:'measured now'};}
      catch(e){it.e57[k]={distance:null,error:e.message};}
    }
  }
  async function load(folder){
    if(working)return;working=true;
    try{
      folder=String(folder||'').trim();
      if(!/^([a-zA-Z]:[\\/]|\\\\)/.test(folder))throw Error('choose the full path of a recorded session folder');
      await finish();   // the previous review is closed: every loaded session has its own review folder
      say('Loading…');
      const data=await call('review_load',{folder});
      const box=$('np1RevSessions');box.replaceChildren();box.hidden=true;
      if(!data.is_session){
        loaded=null;active=null;render();redraw?.();
        if(!data.sessions.length){say('No recorded session in this folder.');return;}
        box.hidden=false;box.append(el('p','np-muted',data.sessions.length+' recorded session'+(data.sessions.length===1?'':'s')+' in this folder:'));
        for(const s of data.sessions){const b=el('button','np-rev-pick',s.name+' · '+(s.clicks??'?')+' clicks'+(s.scene?' · '+s.scene:''));b.type='button';b.title=s.folder;
          b.onclick=()=>{$('np1RevFolder').value=s.folder;void load(s.folder);};box.append(b);}
        say('Choose a session.');return;
      }
      loaded=build(data);active=null;e57Log=[];arrange();
      for(const it of loaded.items)await distances(it);
      render();redraw?.();
      const other=loaded.items.some(it=>it.rec.dataset!==state.current?.id);
      say(loaded.items.length?(other?'Open the scene '+(loaded.session.scene?.name||'of the session')+' to go to the clicks.':'Go to a click, orbit, choose.'):'No click with more than one layer in this session.');
    }catch(e){say('Cannot load: '+e.message);}
    finally{working=false;render();}   // the buttons are enabled again when loading ends
  }

  // ------------------------------------------------------------ list
  function summary(){
    const s=$('np1RevSummary');if(!loaded){s.hidden=true;return;}
    const reviewed=loaded.items.filter(it=>it.review).length,changed=loaded.items.filter(it=>it.review&&it.review.index!==0).length;
    const negl=loaded.items.filter(negligible).length;
    const modes=Object.entries(loaded.modes||{}).map(([k,v])=>v+' '+(MODE[k]||k)).join(', ');
    s.hidden=false;s.replaceChildren();
    s.append(el('strong',null,loaded.session.name),el('span',null,' · '+loaded.clicks+' clicks ('+modes+') · layers computed for '+loaded.with_layers+' · '),
      el('strong',null,loaded.items.length+' with more than one layer'),
      el('span',null,' (of which '+negl+' with negligible other layers'+(negl&&$('np1RevNegl').checked?', hidden':'')+')'),
      el('span',null,' · reviewed now '+reviewed+(reviewed?' ('+changed+' changed)':'')+(loaded.reviews?.length?' · '+loaded.reviews.length+' earlier review'+(loaded.reviews.length===1?'':'s'):'')+(review?' · saving to '+review.folder.split(/[\\/]/).slice(-2).join('\\'):'')));
  }
  function render(){
    summary();
    const list=$('np1RevList');list.replaceChildren();if(!loaded)return;
    const T=projectT()??Number(loaded.items[0]?.rec?.settings?.T);
    const sameScene=it=>it.rec.dataset===state.current?.id;
    for(const it of loaded.items){
      if($('np1RevNegl').checked&&negligible(it)&&it!==active)continue;  // only the list: the data stay
      const box=el('div','np-rev-item'+(it===active?' active':''));
      const head=el('div','np-rev-head');
      head.append(el('strong',null,'Click '+it.n+' · '+it.id),el('span','np-rev-tag',MODE[it.mode]),el('span','np-rev-tag',it.cands.length+' layers'));
      if(it.warning)head.append(el('span','np-rev-tag warn','warning'));
      if(negligible(it))head.append(el('span','np-rev-tag negl','negligible'));
      if(it.review)head.append(el('span','np-rev-tag '+(it.review.index?'changed':'kept'),it.review.index?'layer '+(it.review.index+1)+' chosen':'layer 1 kept'));
      else head.append(el('span','np-rev-tag','not reviewed'));
      const go=el('button',null,it===active?'At the click':'Go to the click');go.type='button';go.disabled=!sameScene(it)||working;
      go.title=sameScene(it)?'Put the camera back where the click was taken and show the layers on the scene':'Open the scene of the session first';
      go.onclick=()=>void goTo(it);head.append(go);box.append(head);
      const notes=[];
      if(it.prev.length)notes.push('earlier review: layer '+(it.prev.at(-1).index+1)+' ('+it.prev.at(-1).name+')');
      if(Number.isInteger(it.live))notes.push('chosen live while recording: layer '+(it.live+1));
      if(notes.length)box.append(el('p','np-muted np-rev-note',notes.join(' · ')));
      const show=$('np1RevE57').checked||it.revealed;
      const z0=it.cands[0];
      for(const c of it.cands){
        const k=c.index,chosen=it.review?.index===k,row=el('div','np-rev-row'+(chosen?' chosen':'')+(k===0?' auto':''));
        const along=dot(sub(c.xyz,z0.xyz),unit(it.rec.r));
        const e=it.e57[k],cls=show&&e?distanceClass(e.distance,T):null;
        const vals=el('div','np-rev-vals');
        vals.append(el('div',null,(k===0?'automatic · ':'Δ '+signed(along)+' · ')+'evidence '+(Number.isFinite(c.ratio)?c.ratio.toFixed(2):'—')+(Number.isFinite(c.support)?' · support '+c.support.toFixed(2):'')));
        vals.title=k===0?'Layer 1: the layer the '+LRP_NAME+' chose (v1.1)':'Δ: distance along the clicked ray from layer 1 (project units); evidence relative to layer 1, not a probability';
        const ee=el('div','np-rev-e57');
        if(!show)ee.textContent='Reference distance hidden until you choose';
        else if(e&&Number.isFinite(e.distance)){const dot_=el('i');dot_.style.background=cls?.color||'#b9c1c5';ee.append(dot_,'reference '+num(e.distance)+(cls?' ('+cls.ratio.toFixed(2)+' T)':'')+(e.source==='recorded'?' · recorded':''));ee.title=e.source==='recorded'?'Nearest E57 point, as recorded with the click':'Nearest E57 point, measured now with the open E57';}
        else ee.textContent='reference —';
        if(show&&!e&&k>0)ee.title='Open the E57 of the session to measure this layer';
        vals.append(ee);
        const b=el('button',chosen?'np-rev-use chosen':'np-rev-use',chosen?'Chosen':k===0?'Keep layer 1':'Use');b.type='button';b.disabled=working;
        b.title=k===0?'Keep the automatic layer (v1.1): recorded as a confirmation':'Use layer '+(k+1)+': the point moves along the clicked ray; recorded as an event in the review folder';
        b.onclick=()=>void choose(it,k);
        row.append(el('span','np-layer-n',String(k+1)),vals,b);box.append(row);
      }
      list.append(box);
    }
    const hint=loaded.items.some(it=>!state.sameReference?.(it.rec))&&loaded.items.length?'Open the E57 of the session ('+(loaded.session.reference?.name||'—')+') to measure every layer; layer 1 shows the distance recorded with the click.':'';
    if(hint)list.append(el('p','np-muted np-rev-note',hint));
  }

  // ------------------------------------------------------------ camera of the click
  async function goTo(it){
    if(working||!state.viewer)return;
    if(it.rec.dataset!==state.current?.id){say('Open the scene of the session first.');return;}
    working=true;render();
    try{
      while(state.busy)await new Promise(r=>setTimeout(r,100));
      active=it;
      const pose=await restorePose(state.viewer,it.rec,state.toWorld);
      await new Promise(r=>setTimeout(r,250));
      const check=poseCheck(state.viewer,it.rec);
      it.pose={full:pose.full,matched:pose.matched,exact:check.exact};it.went=true;
      say('Click '+it.n+': camera '+(check.exact?'restored':pose.full?'restored (other window size)':'rebuilt from the recorded ray (older session)')+' · orbit, then choose');
    }catch(e){say('Cannot restore the camera: '+e.message);}
    finally{working=false;render();redraw?.();if(state.viewer)state.viewer.app.renderNextFrame=true;}
  }
  // camera at the time of the choice: how much it is turned from the click (ray of the same pixel)
  function cameraNow(it){
    try{
      if(it.rec.dataset!==state.current?.id||!state.viewer)return null;
      const R=ray(state.viewer,it.rec.u,it.rec.v),C2=state.toSource(R.origin),r2=unit(sub(state.toSource(add(R.origin,R.direction)),C2));
      return {C:C2,ray_angle_deg:Math.acos(Math.max(-1,Math.min(1,dot(r2,unit(it.rec.r)))))*180/Math.PI,centre_shift:Math.hypot(...sub(C2,it.rec.C))};
    }catch{return null;}
  }

  // ------------------------------------------------------------ choice
  async function ensureReview(){
    if(review)return review;
    const r=await call('review_start',{folder:loaded.folder,review_of:{id:loaded.session.id,clicks_sha256:loaded.sha},
      scene:state.current?{id:state.current.id,name:state.current.name}:null,
      reference:state.reference?{name:state.reference.name,sourceSHA256:state.reference.sourceSHA256,count:state.reference.count}:null,
      options:saveOptions(),methods:state.workbench?.selectedKeys?.()??null,
      order,e57:{default:'hidden',shown_now:$('np1RevE57').checked,log:e57Log.slice()},
      client:{userAgent:navigator.userAgent,dpr:devicePixelRatio,screen:[screen.width,screen.height],viewport:[innerWidth,innerHeight]}});
    review={sid:r.session,folder:r.folder,events:0};
    return review;
  }
  async function choose(it,k){
    if(working||!loaded)return;
    if(state.session?.active){say('Stop the recording first: the review shows the layers and the distances to the reference point cloud.');return;}
    const c=it.cands[k];if(!c)return;
    working=true;render();
    try{
      const shown=$('np1RevE57').checked||it.revealed;
      await distances(it);
      const rv=await ensureReview();
      // record of the click with the chosen layer applied as in np1-lrp.mjs (choose), on a copy
      const rec=structuredClone(it.rec),p=rec.results[KEY];
      const first={xyz:p.xyz,depth:p.depth,reference:p.reference??null,fixedDisplacement:p.fixedDisplacement??null,diagnostics:p.diagnostics,vb:p.vb??null};
      const e=it.e57[k];
      if(k>0){
        p.first=first;
        Object.assign(p,{xyz:c.xyz,depth:c.depth,choice:k===1?'seconda ipotesi':'ipotesi '+(k+1),layerIndex:k,reference:e?.ref??null,fixedDisplacement:null,
          diagnostics:{...first.diagnostics,indicators_refer_to:'first surface',selected_surface:k===1?'second':'layer '+(k+1),
            selected_layer:{index:k,depth:c.depth,evidence_ratio:c.ratio,support:c.support,spread:c.spread,source:c.source}}});
        if(Number.isFinite(c.vb_depth)&&isVec(c.vb_xyz)){
          p.vb={depth:c.vb_depth,xyz:c.vb_xyz,shift:c.vb_depth-(p.layers?.hypotheses?.[k]?.replica_depth??c.depth),hypothesis:k,left_layer:c.vb_left_layer,reference:null,note:first.vb?.note};
          if(state.nearestReference&&state.sameReference?.(it.rec)){try{p.vb.reference=await state.nearestReference(p.vb.xyz);}catch(err){p.vb.referenceError=err.message;}}
        }
        else if(first.vb)delete p.vb;
      }
      // same fields as the event row "candidato_scelto" (with and without VB), plus those of the review
      const extra={event:'revisione_strato',
        candidate:{index:k,of:it.cands.length,via:'review',changed:k!==0,previous_index:it.review?.index??0,
          depth:c.depth,xyz:c.xyz,evidence_ratio:c.ratio,support:c.support,spread:c.spread,source:c.source,e57_distance:e?.distance??null,
          without_vb:{depth:p.depth,xyz:p.xyz,e57_distance:p.reference?.distance??null},
          with_vb:p.vb&&p.vb.hypothesis===k?{depth:p.vb.depth,xyz:p.vb.xyz,e57_distance:p.vb.reference?.distance??null,left_layer:!!p.vb.left_layer}:null,
          first:{depth:first.depth,xyz:first.xyz,e57_distance:first.reference?.distance??null,vb_depth:first.vb?.depth??null,vb_e57_distance:first.vb?.reference?.distance??null}},
        review:{of_session:{id:loaded.session.id,name:loaded.session.name,folder:loaded.folder,clicks_sha256:loaded.sha},of_click:it.n,of_record:it.id,
          negligible_other_layers:negligible(it),negligible_threshold:neglT(),
          acquisition:it.rec.acquisition??null,automatic_index:0,live_choice:it.live,earlier_reviews:it.prev,
          e57_shown:shown,e57_switched_on_utc:$('np1RevE57').checked?(e57Log.filter(x=>x.shown).at(-1)?.utc??null):null,
          order:order?{mode:order.mode,seed:order.seed,position:order.clicks.indexOf(it.n)+1,of:order.clicks.length}:null,
          layers_e57:it.e57.map(x=>x?.distance??null),went_to_click:it.went,pose:it.pose,camera_at_choice:cameraNow(it),
          reviewed_utc:new Date().toISOString(),
          rule:'manual choice among the layers recorded with the click (layer 1 = automatic, v1.1); the point stays on the clicked ray; the recorded session is not changed'},
        indicators_refer_to:{support:'first surface (v1.1)',spread:'first surface (v1.1)',warning:'first surface (v1.1)',
          candidate:'candidate.support and candidate.spread refer to the chosen layer (computed next to the frozen picker)'}};
      await call('append',{session:rv.sid,record:{...rec,...extra,app:'RayPick',app_version:'1.0'}});
      rv.events++;it.review={index:k};it.revealed=true;
      const d=e?.distance;
      say('Click '+it.n+': layer '+(k+1)+(k===0?' kept (automatic)':' chosen')+(Number.isFinite(d)?' · reference '+num(d):'')+' · saved ('+rv.events+' choice'+(rv.events===1?'':'s')+' in this review).');
    }catch(e){say('Not saved: '+e.message);}
    finally{working=false;render();redraw?.();}
  }
  async function finish(){
    const rv=review;review=null;
    if(rv){try{const r=await call('stop',{session:rv.sid});message('Layer review saved · '+r.events+' choice'+(r.events===1?'':'s')+' · '+r.folder);}catch(e){message('Layer review: '+e.message);}}
  }

  // ------------------------------------------------------------ layers on the scene (canvas of the markers)
  // While a click is shown (showing), metrology.mjs draws only this: no other points, shapes or neighbors.
  function draw(ctx,screen,cam){
    const it=active;if(!it||panel.hidden||it.rec.dataset!==state.current?.id)return;
    const cands=it.cands,r=unit(it.rec.r);
    const ts=cands.map(c=>dot(sub(c.xyz,it.rec.C),r)),lo=Math.min(...ts),hi=Math.max(...ts),pad=Math.max(.3*(hi-lo),1e-3*hi);
    const a=screen(add(it.rec.C,mul(r,Math.max(0,lo-pad)))),b=screen(add(it.rec.C,mul(r,hi+pad)));
    ctx.save();
    if(a[2]>cam.near&&b[2]>cam.near){ctx.strokeStyle='#ffffffaa';ctx.lineWidth=1.2;ctx.setLineDash([5,4]);ctx.beginPath();ctx.moveTo(a[0],a[1]);ctx.lineTo(b[0],b[1]);ctx.stroke();ctx.setLineDash([]);}
    // layer 1 (automatic) is the filled circle of the LRP; the others are empty circles; the chosen layer has a white ring
    for(const c of [...cands].reverse()){
      const [x,y,z]=screen(c.xyz);if(z<=cam.near)continue;
      const chosen=it.review?.index===c.index;
      ctx.globalAlpha=1;ctx.beginPath();ctx.arc(x,y,c.index===0?5.5:4.5,0,2*Math.PI);ctx.lineWidth=2;ctx.strokeStyle=c.index===0?'#25282a':INK;ctx.fillStyle=c.index===0?INK:'#0b0e12';ctx.fill();ctx.stroke();
      if(chosen){ctx.beginPath();ctx.arc(x,y,10,0,2*Math.PI);ctx.lineWidth=2.2;ctx.strokeStyle='#ffffff';ctx.stroke();}
      ctx.font='600 12px "Segoe UI",system-ui,sans-serif';ctx.lineWidth=3;ctx.strokeStyle='#0b0e12';ctx.fillStyle='#ffffff';
      // labels at different heights: from the view of the click the layers fall on the same pixel
      const label=String(c.index+1)+(c.index===0?' auto':''),ly=y-10-14*c.index;ctx.strokeText(label,x+10,ly);ctx.fillText(label,x+10,ly);
    }
    ctx.restore();
  }

  // ------------------------------------------------------------ opening, closing, recording
  async function open(){
    if(state.session?.active){message('Stop the recording first: the layer review shows the layers and the distances to the reference point cloud.');return;}
    if(state.campaign?.running){message('Wait for the target series to finish.');return;}
    panel.hidden=false;
    redraw?.();if(state.viewer)state.viewer.app.renderNextFrame=true;  // clean scene as soon as the panel opens
    const f=$('np1RevFolder');
    if(!f.value){try{const d=await call('defaults',{});f.value=d.last_folder||'';}catch{}}
    if(!loaded)say('Choose the folder of a recorded session (or a folder that contains sessions), then Load.');
    render();
  }
  async function close(){panel.hidden=true;active=null;redraw?.();await finish();}
  $('np1RevClose').onclick=()=>void close();
  $('np1RevLoad').onclick=()=>void load($('np1RevFolder').value);
  $('np1RevFolder').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();void load($('np1RevFolder').value);}});
  $('np1RevBrowse').onclick=async()=>{
    try{const r=await fetch('/api/select-folder?initial='+encodeURIComponent($('np1RevFolder').value)).then(x=>x.json());if(r.path){$('np1RevFolder').value=r.path;void load(r.path);}}
    catch(e){say('The folder window could not open · '+e.message);}
  };
  // showing the E57 distances asks for a confirmation; every change is recorded (e57.log of the review folder)
  const logE57=shown=>{const x={shown,utc:new Date().toISOString()};e57Log.push(x);if(review)call('review_note',{session:review.sid,...x}).catch(e=>say('Not recorded: '+e.message));};
  $('np1RevE57').onchange=()=>{
    const box=$('np1RevE57');
    if(box.checked){box.checked=false;$('np1RevConfirm').hidden=false;$('np1RevConfirmNo').focus();return;}
    $('np1RevConfirm').hidden=true;logE57(false);render();
  };
  $('np1RevConfirmYes').onclick=()=>{$('np1RevConfirm').hidden=true;$('np1RevE57').checked=true;logE57(true);render();say('Distances to the reference point cloud shown: the next choices are recorded as made with the distances visible.');};
  $('np1RevConfirmNo').onclick=()=>{$('np1RevConfirm').hidden=true;$('np1RevE57').checked=false;render();};
  $('np1RevNegl').onchange=()=>{render();say($('np1RevNegl').checked?'Clicks with negligible other layers hidden from the list (still in the data).':'All clicks with more than one layer listed.');};
  $('np1RevNeglT').addEventListener('change',()=>{if($('np1RevNeglT').validity.valid)render();});
  $('np1RevOrder').onchange=()=>{if(loaded){arrange();render();say($('np1RevOrder').checked?'Clicks in the order they were taken.':'Clicks in a random order (seed '+loaded.seed+').');}};
  // a recording that starts closes the review (in blind mode, layers and distances must not be seen)
  const rec=$('sessionRecord');
  if(rec)new MutationObserver(()=>{if(rec.getAttribute('aria-pressed')==='true'&&!panel.hidden){void close();message('Layer review closed: a recording started.');}}).observe(rec,{attributes:true,attributeFilter:['aria-pressed']});
  // entry of the Replay ▾ menu, below the replay of a session
  const item=el('button',null,'Review LRP layers…');item.type='button';item.id='np1ReviewOpen';
  item.title='Load a recorded session and review the clicks where the '+LRP_NAME+' found more than one layer: go back to each click, see the layers and choose one by hand (saved in a review folder inside the session; the recorded files are not changed)';
  item.onclick=()=>void open();
  const replay=$('sessionReplay');if(replay?.parentElement)replay.after(item);else $('np1MenuReplay')?.querySelector('.np-menu-body')?.append(item);
  window.addEventListener('np1-tolerance',()=>{if(!panel.hidden)render();});
  return {open,close,load,choose:(n,k)=>{const it=loaded?.items.find(x=>x.n===n);return it?choose(it,k):Promise.resolve();},goTo:n=>{const it=loaded?.items.find(x=>x.n===n);return it?goTo(it):Promise.resolve();},
    // with the panel open the scene does not show the recorded points (not only after
    // "Go to the click"); they return when it closes
    draw,get showing(){return !panel.hidden;},
    get loaded(){return loaded;},get review(){return review;},get active(){return active;},get working(){return working;}};
}
