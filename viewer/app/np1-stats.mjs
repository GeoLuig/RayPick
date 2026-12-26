// Session statistics.
// At Stop the session service writes statistiche.md, .json and .csv in the session folder (statistiche_sessione.py,
// the same module as the command line and replay_sessione.py; clicks.jsonl is not changed) and this panel shows them:
// for each method valid and FAILED clicks, distance from the nearest reference point (median, 90th percentile, maximum, in
// project units and in T), clicks in the four classes (green ≤ T, yellow T–2.5 T,
// red 2.5 T–5 T, purple > 5 T; FAILED in gray), signed offset along the ray, median time; the nearest
// method click by click; the LRP against each other method on the same clicks; LRP warning and layers. T: from the project
// table (soglie_T.json), with the recorded T next to it if different.
// The menu Replay ▾ → "Session statistics…" computes them for any session, also an old one.
import {METHODS,T_CLASSES,FAILED_TONE,tDigits,epsText} from './np1-ui.mjs';
import {shortOf,fullOf} from './method-names.mjs';
const $=id=>document.getElementById(id);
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
const SHORT=new Proxy({},{get:(_,k)=>typeof k==='string'?shortOf(k):undefined});  // single table
const inkOf=k=>METHODS.find(m=>m.key===k)?.color||'#9aa4ad';

export function installStats(state,{message}={}){
  const panel=el('section','np-campaign np-stats');panel.id='np1Stats';panel.hidden=true;
  panel.setAttribute('role','dialog');panel.setAttribute('aria-label','Session statistics');
  panel.innerHTML=`<header><strong>Session statistics</strong><button type="button" class="np-float-x" id="np1StatsClose" title="Close (the statistics stay in the session folder)">×</button></header>
<div id="np1StatsPick" hidden><label class="np-field">Recorded session folder<span class="np-rec-row"><input id="np1StatsFolder" type="text" spellcheck="false" autocomplete="off"><button type="button" id="np1StatsBrowse" title="Choose the folder in a window in front of the app">Choose…</button><button type="button" id="np1StatsGo" class="np-primary">Compute</button></span></label>
<label class="np-check" title="For a session recorded without MED (median depth): compute it from the recorded clicks and the PLY of the session (same code as live), in the a_posteriori folder next to the session files. The recorded files are not changed."><input type="checkbox" id="np1StatsPost" checked> Add MED a posteriori if missing</label>
<div id="np1StatsSessions" class="np-rev-sessions" hidden></div></div>
<div id="np1StatsBody"></div>
<div id="np1StatsOther" class="np-stats-other" hidden><label class="np-field" title="The same statistics with another T, for every click (classes, percentages and colors depend on T). Statistics only: written in new files statistiche_T&lt;value&gt;.md/.json/.csv in the session folder; clicks.jsonl and the statistics with the T of the project table are not changed.">Recompute with T =<span class="np-rec-row"><input id="np1StatsOtherT" type="text" inputmode="decimal" autocomplete="off"><button type="button" id="np1StatsOtherGo">Recompute</button></span></label></div>
<p id="np1StatsState" class="np-camp-state"></p>`;
  document.body.append(panel);
  state.panels?.register(panel,{key:'stats',zone:'right',handle:'header'});
  const say=t=>{$('np1StatsState').textContent=t;};
  const dec=()=>tDigits();  // decimals of T + 1

  function render(s){
    const body=$('np1StatsBody');body.replaceChildren();
    if(!s)return;
    if(s.error){body.append(el('p','np-muted','Statistics not computed: '+s.error));return;}
    const T=(s.T||[]).map(t=>String(t)).join(', ')||'—';
    // name, number of clicks, T only once, the table and "Saved ✓"; everything else is in
    // statistiche.md / .json / .csv in the session folder
    body.append(el('p','np-stats-sub',s.session.name+' · '+s.clicks+' clicks · T '+T+' units'));
    if(s.T_override)body.append(el('p','np-muted','Recomputed with T = '+s.T_override));
    else if(s.T_source==='project table'&&s.T_differs){const w=el('p','np-rec-warn','Recorded T '+((s.T_recorded||[]).join(', ')||'—')+' · project T used');w.setAttribute('role','alert');body.append(w);}
    else if(s.T_source==='session'){const w=el('p','np-rec-warn','T from the session (not in the project table)');w.setAttribute('role','alert');body.append(w);}
    const other=$('np1StatsOther');other.hidden=!s.session?.folder;current=s.session?.folder||null;
    if(!$('np1StatsOtherT').value&&s.T_used)$('np1StatsOtherT').value=String(s.T_used);
    if(s.no_reference_note){const w=el('p','np-rec-warn','No reference: no distances');w.title=s.no_reference_note;body.append(w);}
    const sw=(color)=>{const q=el('span','np-dot');q.style.background=color;q.style.display='inline-block';q.style.marginRight='4px';return q;};
    // one table for the active reference; with cloud and mesh, two tables and their agreement
    const table=(s,title)=>{if(title)body.append(el('p','np-stats-sub rp-stats-head',title));
    const t=el('table','np-table np-stats-table'),hr=el('tr');
    const heads=[['Method',''],['valid','valid / clicks of the method'],['no point','clicks where the method found no point (gray; counted apart, not in the four classes). Errors of the program are not counted here'],['median',s.criterion_key==='mesh'?'Median distance from M0, the first face of the mesh met by the clicked ray (project units) and in T':'Median nearest-neighbor distance to the reference point cloud (project units) and in T'],
      ...T_CLASSES.map(c=>[c.label,'class '+c.n+': '+(c.n===1?'d ≤ T':c.n===2?'T < d ≤ 2.5 T':c.n===3?'2.5 T < d ≤ 5 T':'d > 5 T')+' (count · share of the valid clicks with a distance)',c]),
      ['ms','median time of the valid clicks']];
    for(const [h,tip,c] of heads){const th=el('th');if(c)th.append(sw(c.color));th.append(document.createTextNode(h));if(tip)th.title=tip;hr.append(th);}
    const th=el('thead');th.append(hr);t.append(th);const tb=el('tbody');
    for(const m of s.methods){
      const tr=el('tr');tr.style.setProperty('--ink',inkOf(m.key));
      const nm=el('td','np-name');nm.append(el('span','np-dot'),el('span',null,SHORT[m.key]||m.name));nm.title=fullOf(m.key);
      if(m.a_posteriori)nm.append(el('span','np-chip','a posteriori'));
      const fd=el('td','num',String(m.failed));fd.style.color=FAILED_TONE;if(m.program_errors){fd.textContent+=' *';fd.title='Plus '+m.program_errors+' click'+(m.program_errors===1?'':'s')+' with an error of the program: not a missing point of the method';}
      tr.append(nm,el('td','num',m.valid+'/'+m.clicks),fd);
      if(m.classes){
        const md=el('td','num',m.median.toFixed(dec())+' · '+epsText(m.median_T));md.title='90th percentile '+m.p90.toFixed(dec())+' ('+epsText(m.p90_T)+') · max '+m.max.toFixed(dec())+' ('+epsText(m.max_T)+')';tr.append(md);
        T_CLASSES.forEach(c=>{const v=m.classes['c'+c.n];const td=el('td','num',v.n+' · '+Math.round(v.pct)+'%');td.style.color=c.ink;if(c.n===4&&v.n)td.style.fontWeight='700';tr.append(td);});
      }else for(let i=0;i<5;i++)tr.append(el('td','num muted','—'));
      tr.append(el('td','num',Number.isFinite(m.median_ms)?String(Math.round(m.median_ms)):'—'));
      tb.append(tr);
    }
    t.append(tb);body.append(t);
    if(s.criterion_en)t.title=s.criterion_en;};
    const none=s.reference_mode==='none',onMesh=s.criterion_key==='mesh';
    table(s,s.second?'Distance to the point cloud (E57)':none?'No reference in this session':onMesh?'Distance to the mesh (M0)':null);
    if(s.second)table(s.second,'Distance to the mesh (M0)');
    const files=s.files?Object.values(s.files):[];
    if(files.length){
      const ok=el('p','np-stats-saved','Saved ✓ ');ok.title=files.map(f=>f.split(/[\\/]/).pop()).join(', ')+' · '+(s.session.folder||'');
      if(s.session?.id){const b=el('button','np-stats-folder','📁');b.type='button';b.title='Open the session folder';
        b.onclick=()=>call('open_folder',{session:s.session.id}).catch(()=>say(s.session.folder||''));ok.append(b);}
      body.append(ok);
    }
  }
  function show(s,{pick=false}={}){
    panel.hidden=false;$('np1StatsPick').hidden=!pick;render(s);say(s?'':'');
    state.panels?.place?.(panel);
  }
  let current=null;  // folder of the session shown (for "Recompute with T")
  async function compute(folder,{T_override=null}={}){
    folder=String(folder||'').trim();
    if(!/^([a-zA-Z]:[\\/]|\\\\)/.test(folder)){say('Choose the full path of a recorded session folder.');return;}
    say('Computing…');$('np1StatsSessions').hidden=true;
    try{
      const r=await call('stats',{folder,compute_baselines:$('np1StatsPost').checked,...(T_override?{T_override}:{})});
      if(!r.is_session){
        const box=$('np1StatsSessions');box.replaceChildren();
        if(!r.sessions?.length){say('No recorded session in this folder.');return;}
        box.hidden=false;box.append(el('p','np-muted',r.sessions.length+' recorded session'+(r.sessions.length===1?'':'s')+' in this folder:'));
        for(const x of r.sessions){const b=el('button','np-rev-pick',x.name+' · '+(x.clicks??'?')+' clicks'+(x.scene?' · '+x.scene:''));b.type='button';b.title=x.folder;
          b.onclick=()=>{$('np1StatsFolder').value=x.folder;void compute(x.folder);};box.append(b);}
        say('Choose a session.');render(null);return;
      }
      render(r.statistics);
      const b=r.baselines,bt=!b?'':b.status==='computed'?' MED computed a posteriori for '+b.missing+' clicks (a_posteriori folder).':
        b.status==='not computed'?' MED not computed: '+b.error:'';
      say(T_override?'Saved · statistiche_T'+T_override+'.*':'');
    }catch(e){say('Not computed: '+e.message);}
  }
  async function open(){
    show(null,{pick:true});
    const f=$('np1StatsFolder');
    if(!f.value){try{const d=await call('defaults',{});f.value=d.last_folder||'';}catch{}}
    say('');
  }
  $('np1StatsClose').onclick=()=>{panel.hidden=true;};
  $('np1StatsOtherGo').onclick=()=>{const t=Number($('np1StatsOtherT').value.replace(',','.'));if(!(t>0)){say('Enter a positive T.');return;}if(current)void compute(current,{T_override:t});};
  $('np1StatsOtherT').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();$('np1StatsOtherGo').click();}});
  $('np1StatsGo').onclick=()=>void compute($('np1StatsFolder').value);
  $('np1StatsFolder').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();void compute($('np1StatsFolder').value);}});
  $('np1StatsBrowse').onclick=async()=>{
    try{const r=await fetch('/api/select-folder?initial='+encodeURIComponent($('np1StatsFolder').value)).then(x=>x.json());if(r.path){$('np1StatsFolder').value=r.path;void compute(r.path);}}
    catch(e){say('The folder window could not open · '+e.message);}
  };
  // a recording that starts closes the panel (in a blind acquisition no distances or results may be seen)
  const rec=$('sessionRecord');
  if(rec)new MutationObserver(()=>{if(rec.getAttribute('aria-pressed')==='true')panel.hidden=true;}).observe(rec,{attributes:true,attributeFilter:['aria-pressed']});
  // item of the menu Replay ▾, after "Review LRP layers…"
  const item=el('button',null,'Session statistics…');item.type='button';item.id='np1StatsOpen';
  item.title='Statistics of a recorded session, also an older one: for each method the nearest-neighbor distance to the reference point cloud in four classes of T (T of the project table), FAILED apart, signed offset along the ray, times; paired comparison; LRP layers. Written in the session folder (statistiche.md, .json, .csv); clicks.jsonl is not changed';
  item.onclick=()=>void open();
  const after=$('np1ReviewOpen')||$('sessionReplay');if(after?.parentElement)after.after(item);else $('np1MenuReplay')?.querySelector('.np-menu-body')?.append(item);
  return {show,open,compute,get visible(){return !panel.hidden;}};
}
