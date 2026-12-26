// Vertical axis of the scene (Up axis), display only.
//
// The PLY is a child of the entity "Metrology display basis" (displayRoot); the vendor already rotates the GS by 180°
// around Z (COLMAP convention, -Y up). Old projects and sessions have only two values: "Z" = displayRoot rotated by
// -90° around X (+Z of the file up, default), and "Y" = displayRoot not rotated
// (with the vendor rotation alone, the -Y of the file is up, not the +Y).
//
// Four choices, with the true name of the file axis that goes up (+Z, +Y, -Y, -Z). +Z and -Y are exactly the two
// old rotations (same calls, matrices bit-for-bit identical); +Y and -Z are additional. Coordinates, records,
// statistics, DXF and exports stay in the file system: the rotation passes only through toWorld/toSource.
export const UP_AXES={
  '+Z':{legacy:'Z',euler:[-90,0,0],label:'+Z up',hint:'survey, laser'},
  '+Y':{legacy:null,euler:[0,0,180],label:'+Y up',hint:'graphics'},
  '-Y':{legacy:'Y',euler:[0,0,0],label:'−Y up',hint:'COLMAP'},
  '-Z':{legacy:null,euler:[90,0,0],label:'−Z up',hint:'upside down'}
};
export const UP_ORDER=['+Z','+Y','-Y','-Z'];
// accepts the new values ('+Z', 'Z+'...) and the old ones of the field upAxis ('Z' = +Z, 'Y' = -Y)
export function normalUp(a){
  if(typeof a!=='string')return null;const s=a.trim().toUpperCase().replace('−','-');
  if(s==='Z')return '+Z';if(s==='Y')return '-Y';
  const m=/^([+-]?)([YZ])([+-]?)$/.exec(s);if(!m)return null;const sign=(m[1]||m[3]||'+');
  return sign+m[2];
}
// file axis that points up (+Y of the SuperSplat world), read from the model matrix (columns, 16 values)
export function axisFromModel(model){
  if(!model||model.length!==16)return null;
  const row=[model[1],model[5],model[9]],k=row.map(Math.abs).indexOf(Math.max(...row.map(Math.abs)));
  if(Math.abs(row[k])<0.99)return null;
  return (row[k]>0?'+':'-')+'XYZ'[k];
}
// axis of a recorded click: field camera.upAxis; for old sessions, from the recorded model matrix
export function axisOfRecord(rec){return normalUp(rec?.camera?.upAxis)||normalUp(rec?.options?.sceneUp)||axisFromModel(rec?.camera?.model);}
export const prettyUp=a=>(a||'?').replace('-','−');

const $=id=>document.getElementById(id);
function el(tag,attrs={},...children){
  const n=document.createElement(tag);
  for(const [k,v] of Object.entries(attrs)){if(k==='text')n.textContent=v;else n.setAttribute(k,v);}
  for(const c of children)if(c!=null)n.append(c);return n;
}
// Visible choice: "Up axis" field in the Scene menu and a fixed badge at the top left
// of the scene with the axis in use; a click on the badge opens the Scene menu at this field.
export function installAxisUi(state,{change}){
  const old=$('axis');
  const select=el('select',{id:'upAxisSelect',title:'Which axis of the file points up. Display only: points and exports stay in the coordinates of the file.'});
  for(const k of UP_ORDER)select.append(el('option',{value:k,text:UP_AXES[k].label+' ('+UP_AXES[k].hint+')'}));
  const field=el('label',{class:'np-field np-up-field'},'Up axis',select);
  if(old){old.hidden=true;old.after(field);}else $('toolbar')?.append(field);
  select.addEventListener('change',()=>{const ok=change(select.value);if(ok===false)sync();});
  const badge=el('button',{type:'button',id:'upAxisBadge',class:'np-up-badge',title:'Scene up axis (display only). Click to change it (Project → Up axis).'});
  $('viewer')?.append(badge);
  badge.addEventListener('click',()=>{const d=$('np3MenuProject')||$('np1MenuScene');if(d){d.open=true;select.focus();}});
  function sync(){
    const up=state.sceneUp,actual=state.upActual||up;
    if(UP_AXES[up])select.value=up;
    badge.textContent='Up '+prettyUp(actual);
    badge.dataset.mismatch=String(!!(state.upActual&&state.upActual!==up));
    if(old)old.textContent='Up axis: '+prettyUp(up);
  }
  sync();
  return {sync,select,badge};
}
