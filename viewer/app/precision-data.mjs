import {pointName} from './method-names.mjs';
export const precisionMethods = {
  nuovo: {label: 'Nuovo picker', color: '#ff5c8a', shape: 'circle'},
  plane: {label: 'Robust Plane R7', color: '#168349', shape: 'circle'},
  adaptive: {label: 'Adaptive Surface Fit R7', color: '#74f2cc', shape: 'diamond'},
  r18: {label: 'Historical R18', color: '#daaa82', shape: 'square'},
  frozen: {label: 'Frozen R6b', color: '#b3b9c0', shape: 'cross'}
};
// The only surface method offered is the LRP; the older ones stay in the code to read old sessions.
export const modes = {nuovo: 'LRP'};  // displayed name; the key of the results is still precisionMethods.nuovo.label
export const legacyModes = {plane: 'Robust Plane R7', adaptive: 'Adaptive Surface Fit R7', compare: 'Compare Both', r18: 'Historical R18'};
export const formatCoordinates=value=>vector(value)?value.map(String).join(' / '):'Not available';
export const vector = p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
export const sourceXYZ = (xyz, origin) => xyz.map((x, i) => x + (origin?.[i] ?? 0));
export const localXYZ = (xyz, origin) => xyz.map((x, i) => x - (origin?.[i] ?? 0));
export function displacement(measured, reference) {
  if (!vector(measured) || !vector(reference)) return null;
  const delta = measured.map((x,i) => x - reference[i]);
  return {delta, distance: Math.hypot(...delta)};
}
export function comparison(result, mode, fixed, nearest, includeFrozen, includeAnchor=false) {
  const methods = {};
  const keys = mode === 'nuovo' ? ['nuovo'] : mode === 'r18' ? ['r18'] : ['plane', 'adaptive', 'frozen'];
  if(mode!=='r18'&&mode!=='nuovo'&&includeAnchor&&result.r18_anchor)keys.push('r18');
  for (const key of keys) {
    const q = key === 'nuovo' ? (result.nuovo ?? result) : key === 'r18' ? (mode==='r18'?result:result.r18_anchor) : result[key];
    if (!q) continue;
    const xyz = q.project_xyz ?? (vector(q.xyz) ? sourceXYZ(q.xyz,result.frame?.origin) : null);
    methods[key] = {
      label:precisionMethods[key].label, status:vector(xyz) ? 'VALID' : 'UNAVAILABLE',
      xyz, local_xyz:q.xyz ?? null, depth:q.depth ?? null, model:q.model ?? null, rule:q.rule ?? null,
      reprojection:q.reprojection??null, fallback:q.fallback ?? q.diagnostics?.fallback ?? null, diagnostics:q.diagnostics ?? {},
      fixed_displacement:displacement(xyz,fixed?.xyz), nearest_reference:nearest[key] ?? null
    };
  }
  const displayed = mode === 'compare' ? ['plane','adaptive'] : [mode];
  if(mode!=='r18'&&mode!=='nuovo'&&methods.r18)displayed.push('r18');
  if(includeFrozen && methods.frozen) displayed.push('frozen');
  return {
    mode, displayed, methods, fixed_inspector:fixed, disagreement:result.disagreement ?? null,
    method_delta:displacement(methods.adaptive?.xyz,methods.plane?.xyz)?.delta ?? null,
    frame:result.frame ?? null, tolerance:result.T, ray:result.ray ?? null, timing:result.timing ?? {}
  };
}
function columns(value,prefix,out) {
  if (value == null) {out[prefix]=null; return;}
  if (Array.isArray(value)) {
    if (vector(value) && /(?:xyz|delta|origin|project_C|\.C|\.r|reference|measured)$/.test(prefix)) {
      ['x','y','z'].forEach((suffix,i)=>{out[prefix+'.'+suffix]=value[i]});
    } else out[prefix]=JSON.stringify(value);
  } else if (typeof value === 'object') {
    for(const [name,item] of Object.entries(value)) columns(item,prefix?prefix+'.'+name:name,out);
  } else out[prefix]=value;
}
export function sessionCsv(records,points=[],drawings=[]) {
  const rows=records.map(record=>{
    const out={row_type:'click',id:record.id,scene:record.name,scene_sha256:record.dataset};
    columns(record,'measurement',out);
    return out;
  });
  const linked=new Set(records.flatMap(o=>Object.values(o.results??{}).map(p=>p.id).filter(Boolean)));
  for(const [kind,objects] of [['point',points.filter(p=>!linked.has(p.id))],['drawing',drawings]]){
    for(const item of objects){const row={row_type:kind,id:item.id,scene:item.datasetName,scene_sha256:item.dataset};columns(item,kind,row);rows.push(row);}
  }
  const keys=[...new Set(['row_type','id','scene','scene_sha256',...rows.flatMap(Object.keys)])];
  const quote=x=>'"'+String(pointName(x)??'').replaceAll('"','""')+'"';
  return [keys,...rows.map(row=>keys.map(k=>row[k]))].map(values=>values.map(quote).join(',')).join('\r\n');
}
export function drawPrecisionMarker(ctx,point,x,y,showRing,fill) {
  const style=precisionMethods[point.precisionKey];
  if (!style) return false;
  // fill = colour of the class of the distance from the reference, if there is one; otherwise the colour of the method
  ctx.save();ctx.strokeStyle=style.color;ctx.fillStyle=fill||style.color;ctx.lineWidth=2;
  ctx.beginPath();
  if(style.shape==='diamond'){
    ctx.moveTo(x,y-9);ctx.lineTo(x+9,y);ctx.lineTo(x,y+9);ctx.lineTo(x-9,y);ctx.closePath();ctx.strokeStyle="#123319";ctx.lineWidth=4;ctx.stroke();ctx.strokeStyle=style.color;ctx.lineWidth=2;ctx.stroke();
  }else if(style.shape==='cross'){
    ctx.moveTo(x-4,y);ctx.lineTo(x+4,y);ctx.moveTo(x,y-4);ctx.lineTo(x,y+4);ctx.stroke();
  }else if(style.shape==='square')ctx.strokeRect(x-5,y-5,10,10);
  // measured point = filled circle, radius 5 px, in the colour of the method, dark edge, the same for all methods
  else{ctx.arc(x,y,5,0,2*Math.PI);ctx.strokeStyle="#0b0e12";ctx.lineWidth=2;ctx.stroke();ctx.fill();}
  ctx.restore();return true;
}

