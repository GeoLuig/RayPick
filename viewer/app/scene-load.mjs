export function observeSceneLoad(scene, state, message) {
    const start=performance.now(), history=[];
    let lastActivity=start;
    function stage(phase, details={}) {
        const event={phase,elapsed_ms:Math.round(performance.now()-start),visibility:document.visibilityState,...details};
        history.push(event);
        if(history.length>160)history.shift();
        state.sceneLoad={scene:scene.name,source_sha256:scene.id,event,history};
        lastActivity=performance.now();
        const suffix=event.total?' · '+Math.round(event.received*100/event.total)+'%':'';
        message(phase+' · '+scene.name+suffix);
        window.dispatchEvent(new CustomEvent('r7-scene-load',{detail:event}));
    }
    async function ready(viewer) {
        const device=viewer.app.graphicsDevice,gpu=device.wgpu,info=device.gpuAdapter?.info;
        stage('Waiting for first rendered frame',{
            adapter:info?.description||info?.device||null,vendor:info?.vendor||null,isWebGPU:!!gpu,
            maxBufferSize:gpu?.limits.maxBufferSize,maxStorageBufferBindingSize:gpu?.limits.maxStorageBufferBindingSize,
            width:device.width,height:device.height,devicePixelRatio:window.devicePixelRatio
        });
        let settled=false,timer,loadedHandle,frameHandle,resolveReady,rejectReady;
        const promise=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject});
        const assetError=e=>rejectReady(Error('Gaussian renderer: '+(e?.message||String(e))));
        const gpuError=e=>assetError(e.error);
        const onVisibility=()=>{stage('Viewer visibility changed');if(!document.hidden)viewer.app.renderNextFrame=true};
        let lastFrameStatus=null;
        try {
            viewer.app.assets.on('error',assetError);
            gpu?.addEventListener('uncapturederror',gpuError);
            gpu?.lost.then(reason=>{if(!settled)assetError('GPU device lost: '+reason.reason+' '+reason.message)});
            document.addEventListener('visibilitychange',onVisibility);
            viewer.metrology.gaussianAssetReady.then(()=>{},assetError);
            frameHandle=viewer.app.systems.gsplat.on('frame:ready',(_camera,_layer,canRender,loading)=>{
                const count=viewer.app.stats?.frame?.gsplats||0;
                const key=[canRender,loading,count].join('/');
                if(lastFrameStatus!==key){
                    lastFrameStatus=key;
                    stage('Gaussian frame status',{ready:!!canRender,loading,splats_drawn:count});
                }
            });
            loadedHandle=viewer.events.on('loaded:changed',value=>{if(value)resolveReady()});
            if(viewer.state.loaded)resolveReady();
            timer=setInterval(()=>{
                if(document.hidden)return;
                viewer.app.renderNextFrame=true;
                if(performance.now()-lastActivity>=180000) {
                    const last=history.at(-1);
                    rejectReady(Error('Gaussian loading stalled at '+last.phase+
                        (last.received?' after '+last.received+' of '+last.total+' bytes':'')+
                        (last.loading!=null?' (pending '+last.loading+', drawn '+last.splats_drawn+')':'')));
                }
            },1000);
            await promise;
            stage('First rendered Gaussian frame',{splats_drawn:viewer.app.stats?.frame?.gsplats||0});
        } catch(e) {
            stage('Gaussian load failed',{error:e.message});
            throw e;
        } finally {
            settled=true;clearInterval(timer);loadedHandle?.off();frameHandle?.off();
            document.removeEventListener('visibilitychange',onVisibility);
            viewer.app.assets.off('error',assetError);
            gpu?.removeEventListener('uncapturederror',gpuError);
        }
    }
    return {stage,ready};
}
