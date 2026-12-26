import {RoiCapture} from './roi-capture.mjs';
import {add,sub,rotate,unit} from './math.mjs';
export async function compareQueued(viewer,pose,center,pivot){
 const roi=new RoiCapture(viewer),wasCapture=viewer.metrology.viewer.metrologyCapture;viewer.metrology.viewer.metrologyCapture=true;
 const poses=[];
 for(const signs of [[1,1],[-1,1],[1,-1],[-1,-1]]){
  const axis=unit(sub(pose.right.map(v=>v*signs[1]),pose.up.map(v=>v*signs[0])));
  for(let degrees=4;degrees<=40;degrees+=4)poses.push({...pose,eye:add(pivot,rotate(sub(pose.eye,pivot),axis,degrees)),right:rotate(pose.right,axis,degrees),up:rotate(pose.up,axis,degrees),forward:rotate(pose.forward,axis,degrees)});
 }
 try{
  roi.begin();const sequential=[];
  for(const p of poses)sequential.push(new Uint8Array((await roi.capture(p,center)).gray));
  roi.end();roi.begin();const queued=await Promise.all(poses.map(p=>roi.capture(p,center).then(f=>new Uint8Array(f.gray))));
  const differences=queued.map((gray,i)=>{let squared=0,maximum=0;for(let j=0;j<gray.length;j++){const delta=gray[j]-sequential[i][j];squared+=delta*delta;maximum=Math.max(maximum,Math.abs(delta));}return {rms:Math.sqrt(squared/gray.length),maximum};});
  return {views:poses.length,differences,maximumRms:Math.max(...differences.map(d=>d.rms)),maximumDelta:Math.max(...differences.map(d=>d.maximum))};
 }finally{roi.destroy();viewer.metrology.viewer.metrologyCapture=wasCapture;}
}
export async function compareCapture(viewer, pose, center) {
    const camera = viewer.metrology.global.camera;
    const originalPosition = camera.getPosition().clone();
    const originalRotation = camera.getRotation().clone();
    const wasCapture = viewer.metrology.viewer.metrologyCapture;
    viewer.metrology.viewer.metrologyCapture = true;
    const roi = new RoiCapture(viewer);
    try {
        const full = await viewer.captureFrame({width: pose.w, height: pose.h, supersample: 1});
        const rgba = Uint8Array.from(atob(full.data), c => c.charCodeAt(0));
        roi.begin();
        const patch = await roi.capture(pose, center);
        let squared = 0, changed = 0, maximum = 0, flippedSquared = 0;
        const referencePixels = new Uint8ClampedArray(160000), patchPixels = new Uint8ClampedArray(160000);
        for (let y = 0; y < 200; y++) for (let x = 0; x < 200; x++) {
            const i = ((patch.origin[1] + y) * pose.w + patch.origin[0] + x) * 4;
            const expected = Math.round(.299 * rgba[i] + .587 * rgba[i + 1] + .114 * rgba[i + 2]);
            const delta = patch.gray[y * 200 + x] - expected;
            for(let k=0;k<3;k++){referencePixels[(y*200+x)*4+k]=expected;patchPixels[(y*200+x)*4+k]=patch.gray[y*200+x];}
            referencePixels[(y*200+x)*4+3]=255;patchPixels[(y*200+x)*4+3]=255;
            squared += delta * delta;
            flippedSquared += (patch.gray[(199-y)*200+x]-expected)**2;
            if (Math.abs(delta) > 2) changed++;
            maximum = Math.max(maximum, Math.abs(delta));
        }
        const image = pixels => {const c=document.createElement('canvas');c.width=c.height=200;c.getContext('2d').putImageData(new ImageData(pixels,200,200),0,0);return c.toDataURL();};
        return {rms: Math.sqrt(squared/40000), flippedRms: Math.sqrt(flippedSquared/40000), changed, maximum,
            referenceImage:image(referencePixels),roiImage:image(patchPixels),
            origin: patch.origin, device: viewer.app.graphicsDevice.deviceType, timing: patch.timing};
    } finally {
        roi.destroy();
        camera.setPosition(originalPosition);
        camera.setRotation(originalRotation);
        viewer.metrology.viewer.metrologyCapture = wasCapture;
        viewer.app.renderNextFrame = true;
    }
}

