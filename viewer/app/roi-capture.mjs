// A native-resolution, asymmetric 200 x 200 camera frustum.
// The Gaussian resource, engine shader, blending and sort remain the original viewer's.
export class RoiCapture {
    constructor(viewer) {
        this.viewer = viewer;
        this.app = viewer.app;
        this.camera = viewer.metrology.global.camera.camera;
        const e = viewer.metrology.engine;
        const device = this.app.graphicsDevice;
        this.texture = new e.Texture(device, {
            name: 'metrology-rgba-200', width: 200, height: 200,
            format: e.PIXELFORMAT_RGBA8, mipmaps: false,
            minFilter: e.FILTER_NEAREST, magFilter: e.FILTER_NEAREST
        });
        this.target = new e.RenderTarget({colorBuffer: this.texture, depth: true});
        const srgb = device.backBuffer?.isColorBufferSrgb?.(0) ?? false;
        this.target.isColorBufferSrgb = () => srgb;
        this.grayBuffers = [];
        this.staging = [];
        this.bufferIndex = 0;
        this.active = false;
    }

    begin(reuseReadback = false) {
        if (this.active) throw Error('ROI capture already active.');
        const c = this.camera;
        this.saved = {
            renderTarget: c.renderTarget, aspectRatioMode: c.aspectRatioMode,
            aspectRatio: c.aspectRatio, horizontalFov: c.horizontalFov,
            fov: c.fov, calculateProjection: c.calculateProjection,
            nearClip: c.nearClip, farClip: c.farClip,
            projectionOffset: c.projectionOffset.clone(),
            position: this.viewer.metrology.global.camera.getPosition().clone(),
            rotation: this.viewer.metrology.global.camera.getRotation().clone(),
            // exact local transform (getRotation() gets the quaternion from the matrix and loses
            // exactness; when the local values are restored, the view matrix is identical bit by bit)
            localPosition: this.viewer.metrology.global.camera.getLocalPosition().clone(),
            localRotation: this.viewer.metrology.global.camera.getLocalRotation().clone(),
            localScale: this.viewer.metrology.global.camera.getLocalScale().clone()
        };
        this.active = true;
        this.reuseReadback = reuseReadback;
        this.bufferIndex = 0;
        c.renderTarget = this.target;
        c.aspectRatioMode = this.viewer.metrology.engine.ASPECT_MANUAL;
        c.aspectRatio = 1;
        c.horizontalFov = false;
        c.calculateProjection = null;
        this.offset = c.projectionOffset.clone();
    }

    render() {
        this.app.fire('framerender');
        this.app.render();
        this.app.renderNextFrame = false;
    }

    manager() {
        const c = this.camera;
        const world = this.app.scene.layers.getLayerByName('World');
        return this.app.renderer.gsplatDirector.camerasMap.get(c.camera)?.layersMap.get(world)?.gsplatManager;
    }

    async waitForCpuSort() {
        // WebGL has a CPU sorter. Wait for its actual completion, never for a fixed frame count.
        let manager = this.manager();
        for (let attempt = 0; manager?.cpuSorter && attempt < 8; attempt++) {
            if (manager.cpuSorter.jobsInFlight) {
                await new Promise((resolve, reject) => {
                    const done = () => { clearTimeout(timeout); handle.off(); resolve(); };
                    const handle = this.app.scene.on('gsplat:sorted', done);
                    const timeout = setTimeout(() => {
                        handle.off(); reject(Error('Gaussian sort timed out.'));
                    }, 10000);
                    if (!manager.cpuSorter.jobsInFlight) done();
                });
            }
            if (!manager.cpuSorter.pendingSorted) break;
            this.render();
            manager = this.manager();
        }
    }

    capture(pose, center) {
        // WebGL's asynchronous CPU sorter owns one camera state: serialize that backend.
        if (this.app.graphicsDevice.isWebGL2) {
            const next = (this.captureQueue ?? Promise.resolve()).then(() => this.captureFrame(pose, center));
            this.captureQueue = next.catch(() => {});
            return next;
        }
        return this.captureFrame(pose, center);
    }

    async captureFrame(pose, center) {
        if (!this.active) throw Error('ROI capture is not active.');
        if (pose.w < 200 || pose.h < 200) throw Error('A viewport of at least 200 x 200 pixels is required.');
        const clock = performance.now();
        const origin = [
            Math.max(0, Math.min(pose.w - 200, Math.round(center[0] - 100))),
            Math.max(0, Math.min(pose.h - 200, Math.round(center[1] - 100)))
        ];
        const node = this.viewer.metrology.global.camera;
        node.setPosition(...pose.eye);
        node.lookAt(
            this.viewer.metrology.vec(pose.eye.map((v, i) => v + pose.forward[i])),
            this.viewer.metrology.vec(pose.up)
        );
        const c = this.camera;
        c.nearClip = pose.near;
        c.farClip = pose.far;
        const near = pose.near, far = pose.far;
        c.fov = 2 * Math.atan(100 / pose.f) * 180 / Math.PI;
        this.offset.set((2 * origin[0] + 200 - pose.w) / 200, (pose.h - 2 * origin[1] - 200) / 200);
        c.projectionOffset = this.offset;
        this.render();
        const submitted = performance.now();
        if (this.manager()?.cpuSorter) await this.waitForCpuSort();
        const rendered = performance.now();
        const index = this.bufferIndex++;
        const gray = this.grayBuffers[index] ??= new Uint8Array(40000);
        const device = this.app.graphicsDevice;
        if (this.reuseReadback && device.isWebGPU && this.texture.impl.gpuTexture) {
            const timing = await this.readFast(gray);
            return {gray, origin, width: 200, height: 200,
                timing: {...timing, renderMs: rendered-clock, cpuSortWaitMs: rendered-submitted}};
        }
        const pixels = await this.texture.read(0, 0, 200, 200, {
            renderTarget: this.target, immediate: true
        });
        const read = performance.now();
        const flip = this.app.graphicsDevice.isWebGL2;
        for (let y = 0; y < 200; y++) {
            const row = (flip ? 199 - y : y) * 800;
            for (let x = 0; x < 200; x++) {
                const i = row + x * 4;
                gray[y * 200 + x] = Math.round(.299 * pixels[i] + .587 * pixels[i + 1] + .114 * pixels[i + 2]);
            }
        }
        return {
            gray, origin, width: 200, height: 200,
            timing: {renderMs: rendered-clock, cpuSortWaitMs: rendered-submitted, readMs: read-rendered,
                grayMs: performance.now()-read}
        };
    }

    async readFast(gray) {
        const start = performance.now();
        const device = this.app.graphicsDevice;
        // RGBA8 occupies 800 bytes per row. WebGPU aligns copies to 256 bytes.
        const stride = 1024;
        let slot = this.staging.find(s => !s.busy);
        if (!slot) {
            slot = {buffer:device.wgpu.createBuffer({
                size:stride*200, usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ
            })};
            this.staging.push(slot);
        }
        slot.busy = true;
        try {
            device.getCommandEncoder().copyTextureToBuffer({texture:this.texture.impl.gpuTexture},
                {buffer:slot.buffer,bytesPerRow:stride},{width:200,height:200,depthOrArrayLayers:1});
            device.submit();
            const issued = performance.now();
            await slot.buffer.mapAsync(GPUMapMode.READ);
            const mapped = performance.now();
            const pixels = new Uint8Array(slot.buffer.getMappedRange());
            for (let y=0; y<200; y++) for(let x=0; x<200; x++) {
                const i=y*stride+x*4;
                gray[y*200+x]=Math.round(.299*pixels[i]+.587*pixels[i+1]+.114*pixels[i+2]);
            }
            return {readMs:mapped-start,copySubmitMs:issued-start,mapWaitMs:mapped-issued,grayMs:performance.now()-mapped};
        } finally {
            if(slot.buffer.mapState==='mapped')slot.buffer.unmap();
            slot.busy=false;
        }
    }

    end() {
        if (!this.active) return;
        const c = this.camera, s = this.saved;
        c.renderTarget = s.renderTarget;
        c.aspectRatioMode = s.aspectRatioMode;
        c.aspectRatio = s.aspectRatio;
        c.horizontalFov = s.horizontalFov;
        c.fov = s.fov;
        c.calculateProjection = s.calculateProjection;
        c.projectionOffset = s.projectionOffset;
        c.nearClip = s.nearClip; c.farClip = s.farClip;
        const node = this.viewer.metrology.global.camera;
        node.setLocalPosition(s.localPosition);
        node.setLocalRotation(s.localRotation);
        node.setLocalScale(s.localScale);
        c.camera._projMatDirty = true;
        this.active = false;
        // draws again at once with the restored camera. Without this the view matrix stays that of the
        // last synthetic view until the next frame, and the "same view" check
        // cancels the AutoTriangulate click with "View changed".
        try { this.render(); } finally { this.app.renderNextFrame = true; }
    }

    destroy() {
        this.end();
        for(const slot of this.staging)slot.buffer.destroy();
        this.staging.length=0;
        this.texture.destroy();
        this.target.destroy();
    }
}

