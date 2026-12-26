// Keep isolated splats from dominating the initial orbit of a dense PLY.
export function fitConcentratedScene(viewer, entity) {
    const resource = entity.gsplat.resource;
    const data = resource.gsplatData;
    if (!data?.getProp || !data.numSplats) return null;
    const axes = ['x', 'y', 'z'].map(name => data.getProp(name));
    if (axes.some(axis => !axis || axis.length !== data.numSplats)) return null;

    const bins = axes.map(axis => {
        const values = [];
        const stride = Math.max(1, Math.floor(axis.length / 8192));
        for (let i = 0; i < axis.length; i += stride) {
            if (Number.isFinite(axis[i])) values.push(axis[i]);
        }
        values.sort((a, b) => a - b);
        return [0.05, 0.95].map(q => values[Math.floor(q * (values.length - 1))]);
    });
    const transform = entity.getWorldTransform();
    const vec = viewer.metrology.vec;
    const centre = transform.transformPoint(vec(bins.map(([lo, hi]) => (lo + hi) / 2)));
    const localRadius = Math.hypot(...bins.map(([lo, hi]) => (hi - lo) / 2));
    const full = resource.aabb;
    if (!full || !(localRadius > 0)) return null;
    const fullRadius = full.halfExtents.length();
    const centreOffset = centre.distance(transform.transformPoint(full.center));
    if (!(localRadius < fullRadius / 4 && centreOffset > 2 * localRadius)) return null;

    const manager = viewer.metrology.viewer.cameraManager;
    // The default animation track was built from the full AABB. Its next
    // update would restore that trajectory even after manager.snap().
    viewer.state.cameraMode = 'orbit';
    const active = manager.camera;
    const global = viewer.metrology.global.camera;
    const aspect = viewer.app.graphicsDevice.width / viewer.app.graphicsDevice.height;
    const halfFov = active.fov * Math.PI / 360;
    const narrowHalfFov = Math.atan(Math.tan(halfFov) / Math.max(aspect, 1 / aspect));
    const distance = localRadius / Math.sin(narrowHalfFov) * 1.08;
    const eye = centre.clone().sub(global.forward.clone().mulScalar(distance));
    for (const pose of new Set([active, ...manager.metrologyFrames])) {
        pose.position.copy(eye);
        pose.distance = distance;
    }
    manager.snap();
    global.setPosition(eye);
    viewer.app.renderNextFrame = true;
    return {centre: [centre.x, centre.y, centre.z], distance, localRadius, fullRadius, centreOffset};
}

