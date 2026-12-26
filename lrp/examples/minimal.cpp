// Smallest complete use of the library: a flat wall of Gaussians at z = 0, a large faint Gaussian floating in front of
// it, and one click at the image center. The picked point must be on the wall.
#include <cmath>
#include <cstdio>
#include <vector>

#include "lrp.h"

int main() {
    std::vector<float> position, log_scale, rotation, opacity;
    auto add = [&](float x, float y, float z, float sx, float sy, float sz, float alpha) {
        position.insert(position.end(), {x, y, z});
        log_scale.insert(log_scale.end(), {std::log(sx), std::log(sy), std::log(sz)});
        rotation.insert(rotation.end(), {1.0f, 0.0f, 0.0f, 0.0f});  // w, x, y, z
        opacity.push_back(std::log(alpha / (1 - alpha)));
    };
    for (int i = -50; i <= 50; i++)
        for (int j = -50; j <= 50; j++) add(0.02f * i, 0.02f * j, 0.0f, 0.012f, 0.012f, 0.001f, 0.9f);
    add(0.0f, 0.0f, 1.0f, 0.5f, 0.5f, 0.2f, 0.4f);

    lrp_gaussians g = {};
    g.count = (int64_t)opacity.size();
    g.position = position.data();
    g.log_scale = log_scale.data();
    g.rotation = rotation.data();
    g.opacity_logit = opacity.data();
    lrp_model* model = lrp_create(&g);
    if (!model) return 1;

    // Camera at (0.3, 0.2, 3) looking to -z, with +y up in the model: x_cam = x, y_cam = -y, z_cam = -z.
    lrp_camera camera = {{1, 0, 0, 0, -1, 0, 0, 0, -1}, {-0.3, 0.2, 3.0}, 1000, 1000, 640, 360};
    lrp_result r;
    const int status = lrp_pick(model, &camera, 640.5, 360.5, 0, &r);
    lrp_destroy(model);
    if (status != LRP_OK) {
        std::printf("no point (status %d)\n", status);
        return 1;
    }
    std::printf("point   %.5f %.5f %.5f\ndepth   %.5f\nsupport %.2f\nwarning %d\n", r.xyz[0], r.xyz[1], r.xyz[2], r.depth,
                r.support, r.warning);
    return std::fabs(r.xyz[2]) < 0.002 ? 0 : 1;
}
