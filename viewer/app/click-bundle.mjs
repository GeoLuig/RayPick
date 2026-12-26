import {chartSvg,escapeXml} from './opacity-chart.mjs';
import {sourcePoints,pointsCsv,samplesCsv,pointColors} from './opacity-data.mjs';
import {exportDxf} from './geometry.mjs';
const utf8=new TextEncoder();
function crc32(bytes){let crc=0xffffffff;for(const b of bytes){crc^=b;for(let j=0;j<8;j++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;}
// Standard ZIP, stored entries, UTF-8 names. No external library or download.
export function zipFiles(files){
 const parts=[],central=[];let offset=0;
 for(const [name,text] of Object.entries(files)){
  const filename=utf8.encode(name),data=typeof text==='string'?utf8.encode(text):text,crc=crc32(data),local=new Uint8Array(30+filename.length),h=new DataView(local.buffer);
  h.setUint32(0,0x04034b50,true);h.setUint16(4,20,true);h.setUint16(6,0x800,true);h.setUint16(12,0x21,true);h.setUint32(14,crc,true);h.setUint32(18,data.length,true);h.setUint32(22,data.length,true);h.setUint16(26,filename.length,true);local.set(filename,30);
  const record=new Uint8Array(46+filename.length),c=new DataView(record.buffer);c.setUint32(0,0x02014b50,true);c.setUint16(4,20,true);c.setUint16(6,20,true);c.setUint16(8,0x800,true);c.setUint16(14,0x21,true);c.setUint32(16,crc,true);c.setUint32(20,data.length,true);c.setUint32(24,data.length,true);c.setUint16(28,filename.length,true);c.setUint32(42,offset,true);record.set(filename,46);parts.push(local,data);central.push(record);offset+=local.length+data.length;
 }
 const size=central.reduce((n,b)=>n+b.length,0),end=new Uint8Array(22),e=new DataView(end.buffer);e.setUint32(0,0x06054b50,true);e.setUint16(8,central.length,true);e.setUint16(10,central.length,true);e.setUint32(12,size,true);e.setUint32(16,offset,true);parts.push(...central,end);const output=new Uint8Array(offset+size+22);let at=0;for(const p of parts){output.set(p,at);at+=p.length;}return output;
}
export function clickReportSvg(trace,range){
 const rows=['Capture '+trace.id+' / '+trace.lock.group+' | '+(trace.lock.clickedUtc||''),'Scene: '+trace.scene.name,'Active methods: '+(trace.activeMethods||[]).join(', '),'XYZ below: original source coordinates; viewer camera: '+(trace.cameraWorld||[]).join(', '),...sourcePoints(trace).map(p=>p.method+': '+p.xyz.join(', ')),...(trace.measurements?.failures||[]).map(f=>f.method+' FAIL: '+f.error),...(trace.measurements?.points||[]).filter(p=>!p.reference).map(p=>p.method+': nearest reference cloud point not available')];
 if(!trace.referenceAtPick)rows.push('Baseline picker nearest reference point: not available (no cloud or no hit).');
 rows.push('D30 is an opacity threshold point, not an AutoTriangulate result. Accuracy NOT TESTED.');
 const height=375+rows.length*18;
 return chartSvg([trace],range).replace('width="680" height="350" viewBox="0 0 680 350"',`width="980" height="${height}" viewBox="0 0 980 ${height}"`).replace('<rect width="680" height="350"',`<rect width="980" height="${height}"`).replace('</svg>',rows.map((row,i)=>`<text x="25" y="${365+i*18}" fill="#e1e8f0" font-size="11">${escapeXml(row)}</text>`).join('\n')+'</svg>');
}
export function clickBundleFiles(trace,range){
 const points=sourcePoints(trace),prefix=trace.id;
 return {[prefix+'-graph-and-coordinates.svg']:clickReportSvg(trace,range),[prefix+'-points.csv']:pointsCsv([trace]),[prefix+'-points.dxf']:exportDxf(points,[],pointColors,pointColors),[prefix+'-samples.csv']:samplesCsv([trace]),[prefix+'-acquisition.json']:JSON.stringify({format:'SplatWorksClickBundle',version:1,captureId:trace.id,range,coordinateFrame:'original source',referenceCloud:trace.referenceCloud??null,capture:trace,points,validatedAccuracy:'NOT TESTED'},null,2),'README.txt':'One click, one capture ID. The SVG includes the cumulative graph AND camera/point/reference XYZ. CSV/DXF contain all available points from this capture, irrespective of export checkboxes. The JSON contains camera world/source, exact mouse ray, active method results/failures, nearest reference per result, reference cloud identity, samples and quality indicators. Missing results/reference points are not fabricated. D30 is not AutoTriangulate. Metric scale is configured, accuracy NOT TESTED. This ZIP does not contain the source scene/cloud.\n'};
}
