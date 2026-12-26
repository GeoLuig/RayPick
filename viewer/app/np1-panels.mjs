// Panels over the scene.
// Every panel over the scene has its own zone and does not cover another one:
//   layer signal "N layers"   at the top left
//   finestrella "Layers on the ray"    a destra, in alto
//   target series                      on the right, at the top (below the layer panel if both are open)
//   Inspector                          at the bottom left (above the message line)
//   large charts along the ray         in the center
// If two panels would overlap, the one with lower priority moves (below, above or beside the other) or, if
// there is no space, it gets shorter and scrolls. The panels are dragged by their header and closed with ×;
// the position chosen by the user (as fractions of the scene) is saved in the project (np1.options.panels) and is valid
// until the window changes size, always inside the scene. They are overlaid elements (position:fixed): the toolbar and the
// size of the scene do not change.
import {registerOptions} from './np1-ui.mjs';
const $=id=>document.getElementById(id);
// the large chart panel, opened on purpose by the user, has priority right after the signal; the others make space for it
const PRIORITY={'top-left':0,centre:1,right:2,'right-2':3,'bottom-left':4,closing:5};  // closing: "Closing the session" window, at the top center
const GAP=8;

export function installPanels(state){
  const panels=new Map();   // key -> {el, zone, handle, moved}
  let saved={};             // key -> {fx, fy}
  let lastMoved=null;
  registerOptions('panels',{save:()=>Object.keys(saved).length?structuredClone(saved):undefined,
    restore:v=>{saved=v&&typeof v==='object'?structuredClone(v):{};placeAll();}});
  function scene(){
    const r=state.viewer?.app?.graphicsDevice?.canvas?.getBoundingClientRect?.()||{left:0,top:0,right:innerWidth,bottom:innerHeight,width:innerWidth,height:innerHeight};
    const tb=Math.max(r.top,$('toolbar')?.getBoundingClientRect().bottom||0);
    return {left:r.left,right:r.right,top:tb,bottom:r.bottom,width:r.right-r.left,height:r.bottom-tb};
  }
  const visible=e=>e&&!e.hidden&&e.isConnected&&getComputedStyle(e).display!=='none';
  const overlap=(a,b)=>a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom;
  // fixed obstacles: "Finish drawing", the message line at the bottom and the Orbit Mode box of the vendor package
  function obstacles(){
    const out=[];
    const fin=$('finishDrawing');if(visible(fin)){const r=fin.getBoundingClientRect();out.push({left:r.left-GAP,right:r.right+GAP,top:r.top-GAP,bottom:r.bottom+GAP});}
    // box of the camera controls of the vendor package (Orbit Mode), if open: it is also a panel over the scene
    for(const v of document.querySelectorAll('#viewer .sse-controlsHint')){if(v.offsetParent&&getComputedStyle(v).display!=='none'&&getComputedStyle(v).visibility!=='hidden'){const r=v.getBoundingClientRect();if(r.width&&r.height)out.push({left:r.left-GAP/2,right:r.right+GAP/2,top:r.top-GAP/2,bottom:r.bottom+GAP/2});}}
    // the mode line and the layer bar, both at the top left, are fixed
    for(const n of $('np4Stack')?.children||[]){if(visible(n)){const r=n.getBoundingClientRect();if(r.width&&r.height)out.push({left:r.left-GAP/2,right:r.right+GAP/2,top:r.top-GAP/2,bottom:r.bottom+GAP/2});}}
    const msg=$('readout');if(visible(msg)&&msg.textContent.trim()){const r=msg.getBoundingClientRect();out.push({left:r.left,right:r.right,top:r.top-GAP,bottom:r.bottom});}
    return out;
  }
  function defaultRect(p,w,h,S){
    const fin=$('finishDrawing'),finH=visible(fin)?fin.getBoundingClientRect().height+GAP:0;
    switch(p.zone){
      case 'top-left':return {left:S.left+12,top:S.top+12+finH};
      case 'right':case 'right-2':return {left:S.right-w-12,top:S.top+12};
      case 'bottom-left':return {left:S.left+12,top:S.bottom-h-64};
      default:return {left:S.left+(S.width-w)/2,top:S.top+24};
    }
  }
  function rectAt(pos,w,h){return {left:pos.left,top:pos.top,right:pos.left+w,bottom:pos.top+h};}
  function clampTo(pos,w,h,S){return {left:Math.max(S.left+4,Math.min(S.right-w-4,pos.left)),top:Math.max(S.top+4,Math.min(S.bottom-h-4,pos.top))};}
  let trace=[];
  function placeAll(){
    const S=scene(),done=obstacles();trace=[{S,obstacles:done.slice()}];
    const list=[...panels.entries()].filter(([,p])=>visible(p.el))
      .sort(([ka,a],[kb,b])=>(ka===lastMoved?-1:kb===lastMoved?1:0)||PRIORITY[a.zone]-PRIORITY[b.zone]);
    for(const [key,p] of list){
      const e=p.el;e.style.maxHeight='';e.classList.remove('np-collapsed');e.title=e.dataset.title||'';
      if(p.zone==='centre'){
        // the large panel gets narrower to leave free the fixed obstacles on the right side (Orbit Mode box)
        e.style.width='';const right=Math.min(S.right-4,...done.filter(o=>o.left>S.left+S.width/2).map(o=>o.left-GAP));
        const room=right-(S.left+4);if(e.offsetWidth>room)e.style.width=Math.max(320,room)+'px';
      }
      let w=e.offsetWidth,h=e.offsetHeight;
      const room=S.height-8;if(h>room){e.style.maxHeight=room+'px';e.style.overflow='auto';h=e.offsetHeight;}
      let pos=saved[key]?{left:S.left+saved[key].fx*S.width,top:S.top+saved[key].fy*S.height}:defaultRect(p,w,h,S);
      pos=clampTo(pos,w,h,S);
      let r=rectAt(pos,w,h);
      const free=t=>t.top>=S.top+4&&t.top+h<=S.bottom-4&&t.left>=S.left+4&&t.left+w<=S.right-4&&!done.some(o=>overlap(rectAt(t,w,h),o));
      if(done.some(o=>overlap(r,o))){
        // 1. it moves without changing size: below, above, to the left or to the right of each panel already placed
        const lefts=[r.left,S.left+4,S.right-w-4],tops=[r.top,...done.flatMap(o=>[o.bottom+GAP,o.top-h-GAP])];
        const tries=[...done.flatMap(o=>[{left:o.left-w-GAP,top:r.top},{left:o.right+GAP,top:r.top}]),...lefts.flatMap(left=>tops.map(top=>({left,top})))]
          .filter(free).sort((a,b)=>Math.hypot(a.left-r.left,a.top-r.top)-Math.hypot(b.left-r.left,b.top-r.top));
        if(tries.length)r=rectAt(tries[0],w,h);
        else{
          // 2. it gets shorter, in the tallest free space of its column (and scrolls)
          let best=null,bestLeft=r.left;
          for(const x of [r.left,S.left+4,S.right-w-4]){
            const blocks=done.filter(o=>o.left<x+w&&x<o.right).map(o=>[o.top,o.bottom]).sort((a,b)=>a[0]-b[0]);let y=S.top+4;
            for(const [t,b] of [...blocks,[S.bottom-4,S.bottom-4]]){if(t-y>(best?best[1]-best[0]:0)){best=[y,t];bestLeft=x;}y=Math.max(y,b);}
          }
          if(best&&best[1]-best[0]>=110){const hh=best[1]-best[0]-GAP/2;e.style.maxHeight=hh+'px';e.style.overflow='auto';h=e.offsetHeight;r=rectAt({left:bestLeft,top:best[0]+GAP/2},w,h);}
          else{
            // 3. no space: it is reduced to its header only (title and ×) in the first free space, searching also
            //    along the edges of the scene; it opens again by itself when there is space
            e.classList.add('np-collapsed');e.dataset.title??=e.title||'';e.title='Reduced: no free room over the scene. Close another panel or enlarge the window to see it';
            w=e.offsetWidth;h=e.offsetHeight;
            const xs=[r.left,S.left+4,S.right-w-4];let spot=null;
            for(const x of xs){const col=done.filter(o=>o.left<x+w&&x<o.right).map(o=>[o.top,o.bottom]).sort((a,b)=>a[0]-b[0]);let y=S.top+4;
              for(const [t2,b2] of [...col,[S.bottom-4,S.bottom-4]]){if(t2-y>=h+GAP/2){spot={left:x,top:y+GAP/4};break;}y=Math.max(y,b2);}if(spot)break;}
            r=rectAt(spot||{left:r.left,top:r.top},w,h);
          }
        }
      }
      trace.push({key,w,h,rect:r,maxHeight:e.style.maxHeight});
      e.style.left=Math.round(r.left)+'px';e.style.top=Math.round(r.top)+'px';e.style.right='auto';e.style.bottom='auto';
      done.push({left:r.left-GAP/2,right:r.right+GAP/2,top:r.top-GAP/2,bottom:r.bottom+GAP/2});
    }
  }
  let queued=false;const place=()=>{if(queued)return;queued=true;requestAnimationFrame(()=>{queued=false;placeAll();});};
  function drag(key,p){
    p.el.addEventListener('pointerdown',e=>{
      const handle=typeof p.handle==='string'?p.el.querySelector(p.handle):p.handle;
      if(!handle||!handle.contains(e.target)||e.target.closest('button,select,input,a')||e.button!==0)return;
      const r=p.el.getBoundingClientRect(),start={x:e.clientX,y:e.clientY,left:r.left,top:r.top};
      e.preventDefault();try{handle.setPointerCapture(e.pointerId);}catch{}  // synthetic events: no active pointer
      const move=ev=>{const S=scene(),w=p.el.offsetWidth,h=p.el.offsetHeight,c=clampTo({left:start.left+ev.clientX-start.x,top:start.top+ev.clientY-start.y},w,h,S);
        p.el.style.left=c.left+'px';p.el.style.top=c.top+'px';};
      const up=ev=>{handle.removeEventListener('pointermove',move);handle.removeEventListener('pointerup',up);handle.removeEventListener('pointercancel',up);
        const S=scene(),r2=p.el.getBoundingClientRect();
        if(Math.hypot(ev.clientX-start.x,ev.clientY-start.y)>3){saved[key]={fx:+((r2.left-S.left)/S.width).toFixed(4),fy:+((r2.top-S.top)/S.height).toFixed(4)};lastMoved=key;state.saveRecovery?.();}
        placeAll();};
      handle.addEventListener('pointermove',move);handle.addEventListener('pointerup',up);handle.addEventListener('pointercancel',up);
    });
  }
  function register(el,{key,zone,handle}){
    if(!el||panels.has(key))return;
    const p={el,zone,handle};panels.set(key,p);el.classList.add('np-floating');
    drag(key,p);
    // every change of visibility or content of a panel arranges the zones again
    new MutationObserver(place).observe(el,{attributes:true,attributeFilter:['hidden'],childList:true});  // not 'class': placeAll changes the class np-collapsed
    new ResizeObserver(place).observe(el);
  }
  addEventListener('resize',place);
  const api={register,place,placeAll,reset(key){if(key)delete saved[key];else saved={};placeAll();},get saved(){return structuredClone(saved);},get trace(){return trace;}};
  return api;
}
