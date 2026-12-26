// RayPick 1.0 — the only table of the method names shown by the interface (same table as method_names.py).
// The keys of the recorded data do not change, so older sessions and projects open as before.
export const METHOD_NAMES={
  // tip: short description of the method
  'Nuovo picker':{short:'LRP',full:'Light-Return Picker',tool:'nuovo',tip:'Light-Return Picker. Groups the light returned around the click into candidate surfaces and returns the point where the best-supported surface meets the clicked ray.'},
  S:{short:'SSV',full:'SuperSplat Viewer',tool:'Picker',tip:'SuperSplat Viewer picker, original code. Samples the opacity at random in 13 cells around the click and returns the center depth of the Gaussian where it reaches about 30%. The point can lie slightly off the clicked ray.'},
  SE:{short:'SSE',full:'SuperSplat Editor',tool:'SE',tip:'SuperSplat Editor measure tool, original code (3.10.1). Returns the opacity-weighted mean depth of the centers of the Gaussians covering the clicked pixel.'},
  MedianDepth:{short:'MED',full:'Median depth',tool:'MedianDepth',tip:'Median depth. Returns the depth where the opacity accumulated on the clicked pixel reaches 50%. Tends to land behind the surface.'},
  Centres:{short:'GC',full:'Gaussian centers',tool:'Centres',tip:'Gaussian centers. Returns the center of the Gaussian whose marker is nearest to the click, within 15 pixels. The point is generally not on the clicked ray.'},
  AT:{short:'AT',full:'AutoTriangulate',tool:'Complete',tip:'AutoTriangulate. Renders a few nearby views and triangulates the clicked point: an independent check, but slow (about 1 to 3 s per click). Off by default.'},
  MaxContribution:{short:'MAXC',full:'Max-contribution Gaussian',tool:null}
};
export const shortOf=key=>METHOD_NAMES[key]?.short||String(key).replace(/^added:/,'');
export const fullOf=key=>METHOD_NAMES[key]?.full||String(key).replace(/^added:/,'');
export const tipOf=key=>METHOD_NAMES[key]?.tip||'';
export const shortOfTool=tool=>Object.values(METHOD_NAMES).find(m=>m.tool===tool)?.short||String(tool).replace(/^added:/,'');
export const tipOfTool=tool=>Object.values(METHOD_NAMES).find(m=>m.tool===tool)?.tip||'';
export const fullOfTool=tool=>Object.values(METHOD_NAMES).find(m=>m.tool===tool)?.full||String(tool).replace(/^added:/,'');
// Point names of older files with the old abbreviations: the exports write SSV and SSE; nothing else is touched
export const pointName=x=>typeof x==='string'?x.replace(/^(P\d+(?:-| · ))(SPV|SPE)$/,(_,p,k)=>p+(k==='SPV'?'SSV':'SSE')):x;
// Names written by earlier versions inside messages, point names and reasons → abbreviation
const OLD=[[/Nuovo picker|New Picker|Light-Return Picker/g,'LRP'],[/SuperSplat Picker|SuperSplat Viewer|\bSPV\b/g,'SSV'],[/SuperSplat Editor|\bSPE\b/g,'SSE'],
  [/GS[ -]Cent(?:re|er)s(?: · snap)?|Gaussian centers/g,'GC'],[/AutoTriangulate(?! (?:Orbit|Translate))/g,'AT'],[/Median depth/g,'MED'],[/Max-contribution(?: Gaussian)?/g,'MAXC']];
export const toShort=text=>OLD.concat([[/\badded:/g,'']]).reduce((s,[re,k])=>s.replace(re,k),String(text??''));
