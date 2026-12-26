// What is drawn on top of the scene for the selected measurement and the display choices that are
// remembered. Display only: no method, no result and no key of the files changes.
// - «Show ray»: ray of the click, camera of the click (viewing pyramid) and clicked pixel, for the selected measurement;
// - «Show 3D coordinates»: one row per method with a Copy button; 3D labels in the color of their method, one label when
//   the points of several methods fall on the same place;
// - display choices kept from one start to the next (preferences.json in the profile folder, not in the project);
// - item 7: a comma typed in a number field becomes a point;
// - ask(): confirmation window of the app (Clear, Delete record).
import {METHODS,registerOptions,saveOptions,restoreOptions} from './np1-ui.mjs';
import {shortOf} from './method-names.mjs';
const $=id=>document.getElementById(id);
const add=(a,b)=>a.map((x,i)=>x+b[i]),sub=(a,b)=>a.map((x,i)=>x-b[i]),mul=(a,k)=>a.map(x=>x*k),dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
const isVec=v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite);
const INK=Object.fromEntries(METHODS.map(m=>[m.key,m.color]));
const inkOf=(key,p)=>INK[key]||p?.color||'#ffffff';
const RED='#ff4038',DARK='#0b0e12';
// options remembered at the next start: display and mouse only. What changes a measured point (settings of GC and AT, rendering
// quality) goes back to its default at every start and is saved with the project.
export const REMEMBERED=['labels','display','view','lrp','click','startup'];

export function ask(text,{ok='OK',cancel='Cancel',detail='',danger=false}={}){
  return new Promise(resolve=>{
    const d=document.createElement('dialog');d.className='rp-ask';d.id='rpAsk';
    const f=document.createElement('form');f.method='dialog';
    const p=document.createElement('p');p.textContent=text;f.append(p);
    for(const t of [].concat(detail).filter(Boolean)){const q=document.createElement('p');q.className='np-muted';q.textContent=t;f.append(q);}
    const foot=document.createElement('footer'),no=document.createElement('button'),yes=document.createElement('button');
    no.value='cancel';no.textContent=cancel;yes.value='ok';yes.textContent=ok;yes.className=danger?'rp-danger':'np-primary';
    foot.append(no,yes);f.append(foot);d.append(f);document.body.append(d);
    d.addEventListener('close',()=>{const r=d.returnValue==='ok';d.remove();resolve(r);});
    d.showModal();no.focus();
  });
}

// ---- pose of the click in the coordinates of the file. New records have cameraFile; for older ones it is rebuilt from the
// recorded matrices (view, projection, model); without them there is no camera to draw.
function invert(m){
  const [a,b,c,d,e,f,g,h,i]=[m[0],m[4],m[8],m[1],m[5],m[9],m[2],m[6],m[10]],D=a*(e*i-f*h)-b*(d*i-f*g)+c*(d*h-e*g);
  if(!(Math.abs(D)>1e-300))return null;
  const R=[[e*i-f*h,c*h-b*i,b*f-c*e],[f*g-d*i,a*i-c*g,c*d-a*f],[d*h-e*g,b*g-a*h,a*e-b*d]].map(r=>r.map(x=>x/D));
  const t=[m[12],m[13],m[14]];
  return {dir:v=>R.map(r=>dot(r,v)),point:v=>R.map(r=>dot(r,sub(v,t)))};
}
const unit=v=>{const n=Math.hypot(...v);return n>0?v.map(x=>x/n):v;};
export function poseOf(o){
  const F=o?.cameraFile;
  if(isVec(F?.eye)&&isVec(F.forward)&&isVec(F.up)&&isVec(F.right)&&F.focalPx>0&&F.deviceWidth>0&&F.deviceHeight>0)
    return {eye:F.eye,forward:F.forward,up:F.up,right:F.right,hw:F.deviceWidth/2/F.focalPx,hh:F.deviceHeight/2/F.focalPx};
  const c=o?.camera;if(!(c?.view?.length===16&&c.projection?.length===16&&c.model?.length===16))return null;
  const V=invert(c.view),M=invert(c.model);if(!V||!M)return null;
  const org=o.frame?.origin||[0,0,0],eye=add(M.point(V.point([0,0,0])),org),dir=v=>unit(M.dir(V.dir(v)));
  return {eye,forward:dir([0,0,-1]),up:dir([0,1,0]),right:dir([1,0,0]),hw:1/Math.abs(c.projection[0]),hh:1/Math.abs(c.projection[5])};
}

export function installView(state,{message,toWorld,api,digits}){
  const opt={ray:true,coordinates:false};
  const controls=()=>{for(const [id,k] of [['rpShowRay','ray'],['rpShowCoords','coordinates']]){const c=$(id);if(c)c.checked=opt[k];}};
  const changed=()=>{controls();state.redraw?.();if(state.viewer)state.viewer.app.renderNextFrame=true;box();};
  registerOptions('view',{save:()=>({...opt}),restore:v=>{if(!v||typeof v!=='object')return;for(const k of Object.keys(opt))if(typeof v[k]==='boolean')opt[k]=v[k];changed();}});

  // ------------------------------------------------------------ remembered choices
  const subset=()=>JSON.stringify(Object.fromEntries(Object.entries(saveOptions()).filter(([k])=>REMEMBERED.includes(k))));
  let last=null,timer=0;
  const keep=()=>{if(last===null)return;clearTimeout(timer);timer=setTimeout(()=>{const now=subset();if(now===last)return;
    void api('recovery?slot=preferences',JSON.parse(now)).then(()=>{last=now;}).catch(()=>{});},150);};
  for(const ev of ['change','click'])document.addEventListener(ev,keep);
  async function load(){
    const p=await api('recovery?slot=preferences').catch(()=>null);
    if(p&&typeof p==='object')restoreOptions(Object.fromEntries(Object.entries(p).filter(([k])=>REMEMBERED.includes(k))));
    last=subset();
  }

  // ------------------------------------------------------------ item 7: the decimal separator is always the point
  const number=t=>t instanceof HTMLInputElement&&t.type==='number'&&!t.disabled&&!t.readOnly;
  document.addEventListener('keydown',e=>{if(e.key===','&&number(e.target)&&!e.ctrlKey&&!e.metaKey){e.preventDefault();document.execCommand('insertText',false,'.');}},true);
  document.addEventListener('paste',e=>{const t=e.clipboardData?.getData('text');if(number(e.target)&&t?.includes(',')){e.preventDefault();document.execCommand('insertText',false,t.trim().replace(',','.'));}},true);

  // ------------------------------------------------------------ ray and camera of the click
  function drawRay(ctx,c,rect,o){
    if(!opt.ray||!o||state.session?.active||o.dataset!==state.current?.id||!isVec(o.C)||!isVec(o.r))return;
    const pose=poseOf(o);if(!pose)return;
    const depths=[...Object.values(o.results||{}).filter(q=>q?.status==='VALID'&&isVec(q.xyz)).map(q=>dot(sub(q.xyz,o.C),o.r)),
      ...(state.lrp?.eligible?.(o)?state.lrp.candidates(o).map(k=>dot(sub(k.xyz,o.C),o.r)):[])].filter(Number.isFinite);
    const start=dot(sub(pose.eye,o.C),o.r),far=depths.length?Math.max(...depths):null;
    if(far===null||!(far>start))return;
    const sx=rect.width/c.w,sy=rect.height/c.h,near=c.near*1.001;
    const z=w=>dot(sub(w,c.eye),c.forward);
    const flat=w=>{const v=sub(w,c.eye),k=dot(v,c.forward);return [rect.left+((c.w-1)/2+c.f*dot(v,c.right)/k+.5)*sx,rect.top+((c.h-1)/2-c.f*dot(v,c.up)/k+.5)*sy];};
    const line=(A,B)=>{let za=z(A),zb=z(B);if(za<=near&&zb<=near)return false;
      if(za<near)A=add(A,mul(sub(B,A),(near-za)/(zb-za)));else if(zb<near)B=add(B,mul(sub(A,B),(near-zb)/(za-zb)));
      const a=flat(A),b=flat(B);ctx.moveTo(...a);ctx.lineTo(...b);return true;};
    const at=t=>toWorld(add(o.C,mul(o.r,t))),eye=toWorld(pose.eye);
    const stroke=(path,color,w,dash=[])=>{ctx.beginPath();if(!path())return;ctx.setLineDash(dash);ctx.lineWidth=w+1.8;ctx.strokeStyle=DARK+'99';ctx.stroke();ctx.lineWidth=w;ctx.strokeStyle=color;ctx.stroke();ctx.setLineDash([]);};
    ctx.save();ctx.lineCap='round';ctx.lineJoin='round';
    stroke(()=>line(at(far),at(start+2*(far-start))),RED+'b0',1.3,[6,6]);
    stroke(()=>line(eye,at(far)),RED,1.5);
    const ze=z(eye);
    if(ze>near){
      // constant size on the screen (46 px, the long side of the base), never longer than half the way to the points
      const d=Math.min(46*ze/(c.f*sy)/(2*Math.max(pose.hw,pose.hh)),.5*(far-start));
      const base=[[-1,1],[1,1],[1,-1],[-1,-1]].map(([i,j])=>toWorld(add(pose.eye,mul(add(pose.forward,add(mul(pose.right,i*pose.hw),mul(pose.up,j*pose.hh))),d))));
      if(base.every(w=>z(w)>near)){
        const q=base.map(flat),e=flat(eye);
        ctx.beginPath();q.forEach((p,i)=>i?ctx.lineTo(...p):ctx.moveTo(...p));ctx.closePath();ctx.fillStyle='#ffffff30';ctx.fill();
        stroke(()=>{q.forEach((p,i)=>i?ctx.lineTo(...p):ctx.moveTo(...p));ctx.closePath();for(const p of q){ctx.moveTo(...e);ctx.lineTo(...p);}return true;},'#f2f5f7',1.3);
        // the ray leaves the apex through the clicked pixel, marked on the base
        const k=dot(o.r,pose.forward),hit=k>0?toWorld(add(pose.eye,mul(o.r,d/k))):null;
        if(hit&&z(hit)>near){const h=flat(hit);stroke(()=>{ctx.moveTo(...e);ctx.lineTo(...h);return true;},RED,1.5);ctx.beginPath();ctx.arc(...h,2.6,0,7);ctx.fillStyle=RED;ctx.fill();ctx.lineWidth=1;ctx.strokeStyle='#fff';ctx.stroke();}
      }
    }
    ctx.restore();
  }
  // why there is no ray, for the panel (records of old versions without the camera)
  const rayMissing=o=>opt.ray&&!!o&&!poseOf(o);

  // ------------------------------------------------------------ labels: list of {id,key,color,x,y}
  function drawLabels(ctx,list){
    const groups=[];
    for(const e of list){const g=groups.find(g=>g.id===e.id&&Math.hypot(g.x-e.x,g.y-e.y)<10);
      if(g)g.items.push(e);else groups.push({id:e.id,x:e.x,y:e.y,items:[e]});}
    ctx.save();ctx.font='600 12px "Segoe UI",system-ui,sans-serif';ctx.textBaseline='alphabetic';ctx.lineJoin='round';
    const placed=[],many=groups.length>150;
    const rank=e=>{const i=METHODS.findIndex(m=>m.key===e.key);return i<0?99:i;};
    for(const g of groups.sort((a,b)=>a.y-b.y)){
      g.items.sort((a,b)=>rank(a)-rank(b));
      const parts=[[g.id+' · ','#ffffff']];g.items.forEach((e,i)=>{if(i)parts.push([', ','#ffffff']);parts.push([e.text,e.color]);});
      const w=parts.reduce((s,[t])=>s+ctx.measureText(t).width,0),x=g.x+11;let y=g.y-9;
      const hit=()=>placed.some(b=>x<b.x+b.w+4&&b.x<x+w+4&&Math.abs(y-b.y)<15);
      if(!many)for(let k=0;k<14&&hit();k++)y+=15;
      placed.push({x,y,w});
      if(Math.abs(y-(g.y-9))>1){ctx.beginPath();ctx.moveTo(g.x+5,g.y);ctx.lineTo(x-2,y-4);ctx.lineWidth=1;ctx.strokeStyle='#ffffffa0';ctx.stroke();}
      let cx=x;for(const [t,color] of parts){ctx.lineWidth=3.5;ctx.strokeStyle=DARK;ctx.strokeText(t,cx,y);ctx.fillStyle=color;ctx.fillText(t,cx,y);cx+=ctx.measureText(t).width;}
    }
    ctx.restore();
  }

  // ------------------------------------------------------------ coordinates of every method of the selected measurement
  const panel=document.createElement('div');panel.id='rpCoords';panel.className='np-floating rp-coords';panel.hidden=true;
  panel.innerHTML='<header class="rp-coords-head"><strong></strong><span class="np-muted">X / Y / Z, units of the scene file</span><button type="button" id="rpCopyCoords" title="Copy the coordinates (full precision, tab separated)">Copy</button></header><div class="rp-coords-rows"></div>';
  document.body.append(panel);
  let shown=null;
  const rowsOf=o=>[...METHODS.map(m=>m.key),...Object.keys(o?.results||{}).filter(k=>!INK[k])].map(k=>[k,o?.results?.[k]]).filter(([,q])=>q?.status==='VALID'&&isVec(q.xyz));
  function box(){
    const o=state.records?.current?.(),rows=opt.coordinates&&!state.blind&&o&&o.dataset===state.current?.id?rowsOf(o):[];
    if(!rows.length){if(!panel.hidden)panel.hidden=true;shown=null;return;}
    const n=digits(),sig=o.id+'|'+n+'|'+rows.map(([k,q])=>k+q.xyz.join()).join('|');if(sig===shown&&!panel.hidden)return;shown=sig;
    panel.querySelector('strong').textContent=o.id;
    panel.querySelector('.rp-coords-rows').replaceChildren(...rows.map(([k,q])=>{const r=document.createElement('div');r.className='rp-coords-row';
      const i=document.createElement('i');i.style.background=inkOf(k,q);const b=document.createElement('b');b.textContent=shortOf(k);
      const s=document.createElement('span');s.textContent=q.xyz.map(v=>v.toFixed(n)).join(' / ');r.append(i,b,s);return r;}));
    panel.hidden=false;state.panels?.placeAll?.();
  }
  panel.querySelector('button').onclick=async e=>{
    const o=state.records?.current?.(),b=e.currentTarget;if(!o)return;
    const text=['method\tx\ty\tz',...rowsOf(o).map(([k,q])=>[shortOf(k),...q.xyz].join('\t'))].join('\n');
    try{await navigator.clipboard.writeText(text);}catch{const a=document.createElement('textarea');a.value=text;document.body.append(a);a.select();document.execCommand('copy');a.remove();}
    state.lastCopied=text;b.textContent='Copied';setTimeout(()=>{b.textContent='Copy';},1200);
  };
  return {opt,set:(k,v)=>{opt[k]=!!v;changed();keep();},load,keep,drawRay,drawLabels,refresh:box,rayMissing,inkOf,panel};
}
