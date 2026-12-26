// Minimal interface.
// Presentation only: no method, record or id changes. Removed elements are not deleted: they get the
// class np2-removed (hidden by np2-ui.css) and stay in the DOM for the code and tests that use them. Taking the class
// away brings them back. Long explanations go in the title attribute and in the «?» page.
const $=id=>document.getElementById(id);
function el(tag,attrs={},...kids){
  const n=document.createElement(tag);
  for(const [k,v] of Object.entries(attrs)){if(v==null)continue;if(k==='class')n.className=v;else if(k==='text')n.textContent=v;else if(k==='html')n.innerHTML=v;else n.setAttribute(k,v);}
  n.append(...kids.filter(Boolean));return n;
}
// elements removed from the interface (id); the list can be read in window.np2Removed
const REMOVED_IDS=['draw-Distance','draw-Polyline','draw-Polygon','draw-Curve','drawingOptions','dxf','finishDrawing','catalogReference'];
// symbols for when the chart legend does not exist yet (before the first measurement)
const STATIC_SYMBOLS=`<p>● filled dot: measured point, in the colour of the method; the ring around it takes the colour of its class of T when
the reference point cloud is open · ○ hollow dot: another LRP layer along the ray · ◆ nearest point of the reference point cloud (class colour) ·
■ small square: GC neighbourhood centre · dashed line: the clicked ray. In the charts along the ray: depth in project units from the
LRP point; σ bars of AT in project units.</p>`;
export function installNp2Ui(state,{message}){
  const removed=[];
  const remove=(n,why)=>{if(!n||n.classList.contains('np2-removed'))return;n.classList.add('np2-removed');removed.push({what:(n.textContent||n.id||'').replace(/\s+/g,' ').trim().slice(0,80),id:n.id||null,why});};
  for(const id of REMOVED_IDS)remove($(id),'not in this version');
  // scene catalog: the field of the Scene menu (the select stays in the DOM and datasets.json stays)
  remove($('catalogScenes')?.closest('label'),'catalog of scenes');
  // Draw menu → Points (only Points is left); Export: title
  {const d=$('np1MenuDraw');const lab=d?.querySelector('.np-menu-label');if(lab)lab.textContent='Points';const h=d?.querySelector('.np-menu-head');if(h)h.textContent='Points';
   if(d)d.querySelector('summary').title='Points: each click adds a point (vertices from the Light-Return Picker)';}
  {const h=$('np1MenuExport')?.querySelector('.np-menu-head');if(h)h.textContent='Points';}
  // app name in the toolbar, without the version label
  {const v=document.querySelector('.np-brand .np-ver');if(v){v.textContent='';v.hidden=true;}const b=document.querySelector('.np-brand');if(b)b.title='RayPick';}
  // «Orbit Mode» panel of the vendor: it describes gestures that are different here (see the «?» page)
  const hideVendorHint=()=>{for(const n of document.querySelectorAll('.sse-controlsHint'))if(!n.classList.contains('np2-removed'))remove(n,'vendor gesture panel');};
  hideVendorHint();new MutationObserver(hideVendorHint).observe(document.body,{childList:true,subtree:true});
  // ---------------------------------------------------------------- help page
  const help=el('dialog',{id:'np2Help',class:'np2-help'});
  // compact legend, no paragraphs; method colors as in the scene, cards and charts
  const sw=c=>`<span class="np2-sw" style="--c:${c}"></span>`;
  help.innerHTML=`<form method="dialog"><header><strong>RayPick help</strong><button value="close" class="np-float-x" title="Close">×</button></header>
<div class="rp-help-cols"><section><h3>Measure</h3><table class="np3-help-keys">
<tr><td>Ctrl or Space + click</td><td>measure a point</td></tr>
<tr><td>M</td><td>measure mode on / off (plain clicks measure)</td></tr>
<tr><td>Tab · Enter · Esc</td><td>next surface · use it · leave (only with “Alternative surfaces” on)</td></tr>
<tr><td>Ctrl + Z</td><td>undo the last clear or deletion</td></tr>
<tr><td>Delete</td><td>delete the selected points</td></tr></table></section>
<section><h3>Move</h3><table class="np3-help-keys">
<tr><td>Left drag</td><td>orbit (look around in fly mode)</td></tr>
<tr><td>Right drag</td><td>pan</td></tr>
<tr><td>Wheel</td><td>zoom towards the mouse</td></tr>
<tr><td>Shift + wheel</td><td>move through a surface</td></tr>
<tr><td>Double-click · F</td><td>rotation point</td></tr>
<tr><td>R</td><td>first view</td></tr>
<tr><td>1 · 2</td><td>orbit · fly</td></tr>
<tr><td>W A S D · Q E</td><td>fly forward, left, back, right · down, up</td></tr></table></section></div>
<section><h3>Classes of the distance to the reference</h3><p>${sw('#43d269')}≤ ε · ${sw('#f2ea4b')}ε–2.5 ε · ${sw('#e5443f')}2.5–5 ε · ${sw('#b36bff')}&gt; 5 ε · ${sw('#8a9399')}no point</p></section>
<section><h3>Symbols</h3><div class="np-legend np3-help-sym">
<span class="np-key k-point"><i></i><span>measured point</span></span>
<span class="np-key k-layer"><i></i><span>other LRP surface</span></span>
<span class="np-key k-e57"><i></i><span>nearest E57 point</span></span>
<span class="np-key k-e57ray"><i></i><span>E57 point on the ray</span></span></div>
<p>□ first face of the mesh on the ray · red line: clicked ray, from the camera of the click</p>
<p>Charts: wheel — zoom · drag — pan · double-click — reset</p></section>
<section><h3>Methods</h3><p>${sw('#ff5c8a')}LRP — Light-Return Picker · ${sw('#ffbd28')}SSV — SuperSplat Viewer · ${sw('#ff7f24')}SSE — SuperSplat Editor · ${sw('#7dffd4')}GC — Gaussian centers · ${sw('#45cfff')}AT — AutoTriangulate · ${sw('#9aa6ff')}MED — Median depth</p></section>
<section><h3>References</h3><p>E57: distance to the nearest point of the cloud · mesh: distance along the ray to the first face met by the clicked ray (− in front of the mesh, + behind it)</p></section>
</form>`;
  document.body.append(help);
  const qbtn=el('button',{type:'button',id:'np2HelpButton',class:'np2-help-btn',title:'Help: mouse, keys and symbols',text:'?'});
  qbtn.onclick=()=>help.showModal();
  {const row=document.querySelector('.np-row1');const view=$('np1MenuView')?.closest('.np-group');if(view)view.after(el('div',{class:'np-group'},qbtn));else row?.append(qbtn);}
  // ---------------------------------------------------------------- message line with ×
  const ro=$('readout'),rx=el('button',{type:'button',id:'np2ReadoutX',class:'np2-readout-x',title:'Hide this message',text:'×'});
  if(ro){
    document.body.append(rx);let hiddenText=null;
    const place=()=>{const show=!!ro.textContent&&ro.textContent!==hiddenText&&getComputedStyle(ro).display!=='none';
      ro.classList.toggle('np2-readout-hidden',!!hiddenText&&ro.textContent===hiddenText);
      rx.hidden=!show;if(!show)return;const r=ro.getBoundingClientRect();rx.style.left=(r.right+4)+'px';rx.style.top=(r.top+r.height/2-10)+'px';};
    rx.onclick=()=>{hiddenText=ro.textContent;place();};
    new MutationObserver(()=>{if(ro.textContent!==hiddenText)hiddenText=null;place();}).observe(ro,{childList:true,characterData:true,subtree:true});
    addEventListener('resize',place);setInterval(place,1000);place();
  }
  // ---------------------------------------------------------------- experimental options off at start (cautious choice)
  // candidates with Tab: layer mode "off" (the request to the service does not change: np1-lrp.mjs request()); second click
  // and VB are already off. A reopened project puts back its own values (restoreOptions runs later).
  // These options are handled by np1-options.mjs:
  // the side panel section «Light-Return Picker options» is hidden.
  {const o=state.lrp?.options;if(o?.layers&&o.layers.mode!=='off')o.layers.mode='off';const m=$('np1LrpMode');if(m)m.value='off';}
  const hideLrpSection=()=>{const n=$('np1LrpOptions');if(n&&!n.classList.contains('np2-removed'))remove(n,'experimental options in Options → Experimental');};
  // hides the LRP ⚙ when it would be empty
  const hideLrpGear=()=>{const g=$('np1GearLrp');if(g&&!g.classList.contains('np2-removed'))remove(g,'LRP ⚙ empty: its options are in Options → Experimental');};
  // the LRP ⚙ is shown, with the options of layers and VB (np1-options.mjs), so hideLrpGear is not used
  hideLrpSection();new MutationObserver(()=>{hideLrpSection();}).observe(document.body,{childList:true,subtree:true});
  // neighborhood of GS Centers: centers, ellipsoid and axes off, panel closed (the method measures as before)
  const gcOff=()=>{const p=$('centreInspectorPanel');if(!p||p.dataset.np2)return;p.dataset.np2='1';p.open=false;
    for(const k of ['points','ellipsoid','axes']){const c=p.querySelector(`[data-k="${k}"]`);if(c&&c.checked){c.checked=false;c.dispatchEvent(new Event('change',{bubbles:true}));c.dispatchEvent(new Event('input',{bubbles:true}));}}
    const s=p.querySelector(':scope > summary');if(s)s.textContent='GC · neighbourhood (experimental, off)';remove(p,'prudent choice: experimental, off; its settings stay in the GC ⚙');};
  gcOff();new MutationObserver(gcOff).observe(document.body,{childList:true,subtree:true});
  // the options are also switched off at once: gcOff can run after captureFresh() (the panel is created later), and the
  // start settings would save the neighborhood as on and show it again from the second scene (drawing only, not measurement)
  if(state.centreInspector?.config)Object.assign(state.centreInspector.config,{points:false,ellipsoid:false,axes:false});
  // ---------------------------------------------------------------- Options panel: explanations in the title
  const tidyOptions=()=>{
    for(const n of document.querySelectorAll('.np-opt-name')){if(/^View motion tolerance/.test(n.firstChild?.textContent||n.textContent)){const row=n;remove(row,'the click is never refused');let sib=row.nextElementSibling;while(sib&&!sib.classList.contains('np-opt-name')){sib.classList.add('np2-removed');sib=sib.nextElementSibling;}}}
  };
  new MutationObserver(tidyOptions).observe(document.body,{childList:true,subtree:true});tidyOptions();
  // Record window: the two explanation lines go in the title of the fields
  {const d=$('np1RecordDialog');if(d){for(const p of d.querySelectorAll('form > p.np-muted')){const f=p.nextElementSibling?.matches?.('label')?p.nextElementSibling:p.previousElementSibling;if(f)f.title=p.textContent;remove(p,'not in this version');}}}
  window.np2Removed=removed;
  return {removed,help};
}
