// The two local services of the app: "host" (E57 distances, GC, AT, autosave, files) and "service"
// (LRP, SSE, MED, mesh, recording). If one stops, the page says so in plain words and offers to start it again on the same
// address: points, records and the recorded session are kept. launch.py does the restart (its small control port).
const $=id=>document.getElementById(id),native=window.fetch.bind(window),sleep=ms=>new Promise(r=>setTimeout(r,ms));
const NAME={host:'viewer service',service:'measurement service'},DOES={host:'E57 distances, GC, AT and autosave',service:'LRP, SSE, MED, mesh and recording'};
export class ServiceDown extends TypeError{
  constructor(kind){super('The '+NAME[kind]+' of RayPick stopped. Press Restart in the box at the top of the window.');this.name='ServiceDown';this.service=kind;}
}
// Why a method has no point: 'no_point' (the method found nothing here), 'interrupted' (view changed, click cancelled) or
// 'program' (error of the program: never counted as a missing point of the method).
const EMPTY=/No Gaussian (?:surface|centre|center)|nothing hit at the pixel|No Gaussian on the pixel|Camera too close|No reliable surface|outside the scene/i;
const BROKEN=/connection|network|fetch|WebGPU|GPU|device|memory|service|unavailable|not loaded|undefined|not a function|index process|JSON|HTTP/i;
export function failureOf(e,{method=false}={}){
  const text=String(e?.message??e??'');
  if(e instanceof ServiceDown||e?.kind==='program_error')return 'program';
  if(e?.kind==='no_point'||EMPTY.test(text))return 'no_point';
  if(/View changed|View or measurement changed|cancel|superseded|no longer open|outside the window|scene of this click/i.test(text))return 'interrupted';
  // SSV and AT say in words why they found no point (few observations, residuals…): that is the answer of the method
  return method&&!(e instanceof TypeError||e instanceof RangeError||e instanceof ReferenceError)&&!BROKEN.test(text)?'no_point':'program';
}
export const FAILURE_TEXT={no_point:'no point',program:'program error',interrupted:'interrupted'};
// results of older sessions and projects have no "failure": shown as before
export const failureText=q=>FAILURE_TEXT[q?.failure]||'FAILED';

const down=new Set(),waiting={host:[],service:[]},hooks=[],late={host:0,service:0};let config=null,box=null,busy=false,options={};
const read=()=>config?Promise.resolve(config):native('/probe-endpoint.json').then(r=>r.json()).then(j=>config=j);
void read().catch(()=>{});
function kindOf(input){
  const u=String(input?.url??input);
  if(config&&u.startsWith(config.url))return 'service';
  if(u.startsWith('/api/')||u.startsWith(location.origin+'/api/'))return 'host';
  return null;
}
const address=kind=>kind==='host'?'/api/ping':config.url+'/ping';
async function alive(kind,ms=8000){
  try{await read();return (await native(address(kind),{signal:AbortSignal.timeout(ms)})).ok;}catch(e){return e?.name==='TimeoutError'?null:false;}
}
const control=async(op,body={})=>{const c=await read(),r=await native(c.control+'/'+op,{method:'POST',body:JSON.stringify(body)}),j=await r.json();if(!r.ok||j.error)throw Error(j.error||'Restart failed.');return j;};
export const logLine=text=>control('log',{text}).catch(()=>{});

window.fetch=async(input,init)=>{
  const kind=kindOf(input);
  try{return await native(input,init);}
  catch(e){
    if(!kind||e?.name==='AbortError'||e?.name==='TimeoutError')throw e;
    if(await alive(kind)===false)setDown(kind,String(input?.url??input).replace(config?.url||' ',''));
    if(down.has(kind))throw new ServiceDown(kind);
    throw Error('The '+NAME[kind]+' of RayPick did not complete the request. Try again.');
  }
};
function setDown(kind,why=''){
  if(down.has(kind))return;
  down.add(kind);void logLine(NAME[kind]+' does not respond · '+why);show();
}
export const isDown=kind=>kind?down.has(kind):down.size>0;
export const whenUp=kind=>down.has(kind)?new Promise(r=>waiting[kind].push(r)):Promise.resolve();
export const onRestored=fn=>hooks.push(fn);
// requests of the recorded session: they wait for the restart and are sent again, so no recorded click is lost
export async function sendAgain(send){
  for(let again=false;;again=true)try{return await send(again);}catch(e){if(!(e instanceof ServiceDown))throw e;await whenUp(e.service);}
}
export function configure(o){options=o;}
export function show(note=''){
  if(!box){
    box=document.createElement('div');box.id='rpService';box.setAttribute('role','alertdialog');box.setAttribute('aria-live','assertive');
    box.innerHTML='<strong></strong><span></span><div><button type="button" class="rp-restart">Restart</button><button type="button" class="rp-save">Save project…</button></div>';
    box.querySelector('.rp-restart').onclick=()=>void restart();box.querySelector('.rp-save').onclick=()=>options.save?.();document.body.append(box);
  }
  box.hidden=!down.size;if(!down.size)return;
  const kinds=[...down],n=options.points?.()??0;
  box.querySelector('strong').textContent='The '+kinds.map(k=>NAME[k]).join(' and the ')+' stopped';
  box.querySelector('span').textContent=note||'Not available now: '+kinds.map(k=>DOES[k]).join('; ')+'. '+(n?'Your '+n+' measured point'+(n===1?' is':'s are')+' safe in this window. ':'')+'Restart to continue.';
  box.querySelector('.rp-restart').disabled=busy;
}
async function restart(){
  if(busy)return;busy=true;const kinds=[...down];show('Restarting…');
  try{
    await control('restart',{what:kinds});
    for(const k of kinds){let ok=false;for(let i=0;i<60&&!ok;i++){ok=await alive(k)===true;if(!ok)await sleep(250);}if(!ok)throw Error('no answer after the restart');}
    for(const k of kinds){down.delete(k);late[k]=0;}
    for(const k of kinds)for(const r of waiting[k].splice(0))r();
    busy=false;show();
    for(const fn of hooks)try{await fn(kinds);}catch(e){console.warn('after restart',e);options.message?.('After the restart: '+e.message);}
  }catch(e){
    busy=false;show(e instanceof TypeError?'RayPick cannot restart it from here. Press Save project…, close this window and start RayPick again.':'Restart failed: '+e.message+' Press Save project…, close this window and start RayPick again.');
  }
}
// both services are asked every 30 s: a stop is seen before the next click; a busy service has three chances
setInterval(async()=>{for(const kind of ['host','service']){if(down.has(kind)||busy)continue;const a=await alive(kind,20000);
  if(a)late[kind]=0;else if(a===false&&await alive(kind)===false)setDown(kind,'ping');else if(a===null&&++late[kind]>=3)setDown(kind,'no answer for 90 s');}},30000);
