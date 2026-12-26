import {project} from './math.mjs';
import {sourcePoints} from './opacity-data.mjs';
export function sceneEvidence(ctx,trace,annotated=false){
 const v=ctx.state.viewer;v.app.render();const input=v.app.graphicsDevice.canvas,canvas=document.createElement('canvas');canvas.width=input.width;canvas.height=input.height;const draw=canvas.getContext('2d');draw.drawImage(input,0,0);
 const x=trace.lock.u*canvas.width,y=trace.lock.v*canvas.height;draw.strokeStyle='#ffffff';draw.lineWidth=2;draw.beginPath();draw.moveTo(x-15,y);draw.lineTo(x+15,y);draw.moveTo(x,y-15);draw.lineTo(x,y+15);draw.stroke();
 draw.fillStyle='#000c';draw.fillRect(0,0,canvas.width,40);draw.fillStyle='#fff';draw.font='13px Arial';draw.fillText(trace.id+' | '+trace.scene.name+' | original click '+trace.lock.clickedUtc,10,23);
 if(annotated){let label=0;for(const p of sourcePoints(trace).filter(p=>['OPACITY_PICKER_RAW','OPACITY_REFERENCE','MEASURE_COMPLETE','REFERENCE_COMPLETE','OPACITY_D30'].includes(p.method))){const q=project(ctx.camera(),ctx.toWorld(p.xyz));if(q[2]<=0)continue;const px=(q[0]+.5)*canvas.width/ctx.camera().w,py=(q[1]+.5)*canvas.height/ctx.camera().h;draw.strokeStyle=p.color;draw.fillStyle=p.color;draw.lineWidth=2;draw.beginPath();draw.arc(px,py,7+label*2,0,Math.PI*2);draw.stroke();draw.fillText(p.label,px+15,py+label*17);label++;}}
 return {status:'CAPTURED',mime:'image/png',width:canvas.width,height:canvas.height,dataUrl:canvas.toDataURL('image/png'),cameraRestored:trace.checks.cameraRestored??'BEFORE SCAN',annotation:annotated?'final method points and independent reference neighbours':'original scene and clicked pixel'};
}
