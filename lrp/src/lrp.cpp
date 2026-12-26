// Light-Return Picker (LRP). See README.md.
//
// Copyright (c) 2026 Luigi Barazzetti. SPDX-License-Identifier: MIT
// Article: L. Barazzetti, "Reading the ray: the Light-Return Picker for single-click 3D point measurement
// on trained Gaussian Splatting models". Please cite it if you use this code (see CITATION.cff).
//
// Projection and compositing follow the PlayCanvas / SuperSplat Gaussian Splatting renderer:
//   2D covariance = J (R S R^T) J^T + 0.075 I (px^2), smallest eigenvalue 0.025 px^2,
//   cut at m = 8, profile (exp(-m/2) - e^-4) / (1 - e^-4), order by depth of the center, front to back.
//
// Steps of a pick:
//   1. select the Gaussians that can reach a window of radius 9 px around the click;
//   2. composite them in each pixel: every fragment is a light return with weight = opacity x transmittance in front,
//      and depth = point of the pixel ray where the 3D Gaussian is densest (Eqs. 3-4 of the article);
//   3. divide the weight by the area of the primitive in the image (at least one pixel) and apply a Gaussian window
//      (sigma 3 px) (Eq. 6);
//   4. find the plane (affine inverse depth) with the highest density of returns, from 16 starting depths (Eqs. 7-9);
//   5. intersect the plane with the clicked ray (Eq. 2).
#include "lrp.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <limits>
#include <new>
#include <vector>

namespace {

struct Splat {
    double Z, u, v;          // depth of the center and projected center
    double i00, i01, i11;    // inverse of the 2D covariance
    double hx, hy;           // half size of the bounding box
    double alpha;
    int32_t id;
};

constexpr double E4 = 0.01831563888873418;
constexpr double NE = 1.0 / (1.0 - 0.01831563888873418);


// gauss: n x 13 = center(3), world covariance (xx,xy,xz,yy,yz,zz), alpha, 3 unused
void project(const double* gauss, int64_t n, const double* R, const double* t, const double* K, double znear,
                    double x0, double y0, int W, int H, std::vector<Splat>& s) {
    const double fx = K[0], fy = K[1], cx = K[2], cy = K[3];
    s.clear();
    s.reserve((size_t)n);
    for (int64_t i = 0; i < n; i++) {
        const double* g = gauss + 13 * i;
        const double X = R[0] * g[0] + R[1] * g[1] + R[2] * g[2] + t[0];
        const double Y = R[3] * g[0] + R[4] * g[1] + R[5] * g[2] + t[1];
        const double Z = R[6] * g[0] + R[7] * g[1] + R[8] * g[2] + t[2];
        if (!(Z > znear)) continue;
        // J R
        const double a0 = fx / Z, a2 = -fx * X / (Z * Z);
        const double b1 = fy / Z, b2 = -fy * Y / (Z * Z);
        const double p[3] = {a0 * R[0] + a2 * R[6], a0 * R[1] + a2 * R[7], a0 * R[2] + a2 * R[8]};
        const double q[3] = {b1 * R[3] + b2 * R[6], b1 * R[4] + b2 * R[7], b1 * R[5] + b2 * R[8]};
        const double cxx = g[3], cxy = g[4], cxz = g[5], cyy = g[6], cyz = g[7], czz = g[8];
        auto mul = [&](const double* v, double* o) {
            o[0] = cxx * v[0] + cxy * v[1] + cxz * v[2];
            o[1] = cxy * v[0] + cyy * v[1] + cyz * v[2];
            o[2] = cxz * v[0] + cyz * v[1] + czz * v[2];
        };
        double Sp[3], Sq[3];
        mul(p, Sp);
        mul(q, Sq);
        double s00 = p[0] * Sp[0] + p[1] * Sp[1] + p[2] * Sp[2] + 0.075;
        double s01 = p[0] * Sq[0] + p[1] * Sq[1] + p[2] * Sq[2];
        double s11 = q[0] * Sq[0] + q[1] * Sq[1] + q[2] * Sq[2] + 0.075;
        const double mid = 0.5 * (s00 + s11);
        const double rad = std::sqrt(0.25 * (s00 - s11) * (s00 - s11) + s01 * s01);
        const double l1 = mid + rad;
        double l2 = mid - rad;
        if (8.0 * l1 < 1.0) continue;  // smaller than one pixel: not drawn by the viewer
        const double u = fx * X / Z + cx, v = fy * Y / Z + cy;
        const double hx = std::sqrt(8.0 * std::max(s00, 0.025)), hy = std::sqrt(8.0 * std::max(s11, 0.025));
        if (u + hx < x0 || u - hx > x0 + W || v + hy < y0 || v - hy > y0 + H) continue;
        double det = s00 * s11 - s01 * s01;
        if (l2 < 0.025) {
            const double bump = 0.025 - l2;
            s00 += bump;
            s11 += bump;
            det = s00 * s11 - s01 * s01;
        }
        if (!(det > 0)) continue;
        Splat sp;
        sp.Z = Z;
        sp.u = u;
        sp.v = v;
        sp.i00 = s11 / det;
        sp.i01 = -s01 / det;
        sp.i11 = s00 / det;
        sp.hx = hx;
        sp.hy = hy;
        sp.alpha = g[9];
        sp.id = (int32_t)i;
        s.push_back(sp);
    }
    std::stable_sort(s.begin(), s.end(), [](const Splat& a, const Splat& b) { return a.Z < b.Z; });
}


bool solve3(double H[3][3], double b[3], int dim, double x[3]) {
    double A[3][4];
    for (int i = 0; i < dim; i++) {
        for (int j = 0; j < dim; j++) A[i][j] = H[i][j];
        A[i][dim] = b[i];
    }
    for (int c = 0; c < dim; c++) {
        int p = c;
        for (int r = c + 1; r < dim; r++)
            if (std::fabs(A[r][c]) > std::fabs(A[p][c])) p = r;
        if (!(std::fabs(A[p][c]) > 0)) return false;
        if (p != c)
            for (int j = 0; j <= dim; j++) std::swap(A[p][j], A[c][j]);
        for (int r = c + 1; r < dim; r++) {
            const double f = A[r][c] / A[c][c];
            for (int j = c; j <= dim; j++) A[r][j] -= f * A[c][j];
        }
    }
    for (int i = dim - 1; i >= 0; i--) {
        double v = A[i][dim];
        for (int j = i + 1; j < dim; j++) v -= A[i][j] * x[j];
        x[i] = v / A[i][i];
    }
    return true;
}


// Plane search. invZ(p) = theta . (1, x, y). Return i: W_i, Z_i, sd_i (depth along the optical axis).
// theta_io: starts x 3 (starting planes on input), L_out: score of each result.
void plane_mode(const double* x, const double* y, const double* W, const double* Z, const double* sd, int64_t n,
                    int planar, int starts, int iters, double* theta_io, double* L_out) {
    const int dim = planar ? 3 : 1;
    for (int s = 0; s < starts; s++) {
        double* th = theta_io + 3 * s;
        for (int it = 0; it < iters; it++) {
            double H[3][3] = {{0}}, b[3] = {0};
            for (int64_t i = 0; i < n; i++) {
                const double inv = th[0] + (planar ? th[1] * x[i] + th[2] * y[i] : 0.0);
                if (!(inv > 0)) continue;
                const double e = (1.0 / inv - Z[i]) / sd[i];
                if (e * e > 60) continue;
                const double prec = Z[i] * Z[i] / sd[i];
                const double a = W[i] / sd[i] * std::exp(-0.5 * e * e) * prec * prec;
                const double phi[3] = {1.0, x[i], y[i]};
                for (int p = 0; p < dim; p++) {
                    b[p] += a * phi[p] / Z[i];
                    for (int q = 0; q < dim; q++) H[p][q] += a * phi[p] * phi[q];
                }
            }
            double tr = 0;
            for (int p = 0; p < dim; p++) tr += H[p][p];
            if (!(tr > 0)) break;
            for (int p = 1; p < dim; p++) H[p][p] += 1e-6 * tr;
            double sol[3] = {0, 0, 0};
            if (!solve3(H, b, dim, sol)) break;
            double change = 0;
            for (int p = 0; p < 3; p++) {
                change = std::max(change, std::fabs(sol[p] - th[p]));
                th[p] = sol[p];
            }
            if (change < 1e-10 * std::fabs(th[0])) break;
        }
        double L = 0;
        for (int64_t i = 0; i < n; i++) {
            const double inv = th[0] + (planar ? th[1] * x[i] + th[2] * y[i] : 0.0);
            if (!(inv > 0)) continue;
            const double e = (1.0 / inv - Z[i]) / sd[i];
            if (e * e > 60) continue;
            L += W[i] / sd[i] * std::exp(-0.5 * e * e);
        }
        L_out[s] = (th[0] > 0) ? L : -1.0;
    }
}


struct PickHit {
    double u, v, G, w, Z, thick, area3d;
};


// The box of a Gaussian almost on the camera plane can exceed the int range: clamp before the conversion.
inline int safe_int(double x) { return (int)std::min(1e9, std::max(-1e9, x)); }


// size: n x 2 = (middle, largest) semi-axis of each Gaussian, model units.
// out: [0] Z, [1] theta1, [2] theta2 (per pixel), [3] support, [4] footprint, [5] alternative Z,
//      [6] alternative score ratio, [7] number of returns, [8] robust spread along Z
int pick_window(const double* gauss, const double* size, int64_t n, const double* R, const double* t,
                    const double* K, double znear, const double* uv, double sigma_w, double* out) {
    const int radius = (int)std::ceil(3.0 * sigma_w);
    const int side = 2 * radius + 1;
    std::vector<Splat> s;
    project(gauss, n, R, t, K, znear, uv[0] - radius - 1, uv[1] - radius - 1, side + 2, side + 2, s);
    const double C[3] = {-(R[0] * t[0] + R[3] * t[1] + R[6] * t[2]), -(R[1] * t[0] + R[4] * t[1] + R[7] * t[2]),
                         -(R[2] * t[0] + R[5] * t[1] + R[8] * t[2])};
    std::vector<double> T((size_t)side * side, 1.0), dir((size_t)side * side * 3), cosz((size_t)side * side);
    std::vector<char> in((size_t)side * side, 0);
    for (int j = 0; j < side; j++)
        for (int i = 0; i < side; i++) {
            const int k = j * side + i;
            const double ou = i - radius, ov = j - radius;
            in[k] = ou * ou + ov * ov <= radius * radius + 1e-9;
            const double x = (uv[0] + ou - K[2]) / K[0], y = (uv[1] + ov - K[3]) / K[1];
            const double nrm = std::sqrt(x * x + y * y + 1.0);
            const double d[3] = {x / nrm, y / nrm, 1.0 / nrm};
            for (int a = 0; a < 3; a++) dir[3 * k + a] = R[a] * d[0] + R[3 + a] * d[1] + R[6 + a] * d[2];
            cosz[k] = d[2];
        }
    std::vector<PickHit> hits;
    hits.reserve(20000);
    for (const Splat& sp : s) {
        const double* g = gauss + 13 * (size_t)sp.id;
        const int ax = std::max(0, safe_int(std::ceil(sp.u - sp.hx - uv[0])) + radius);
        const int bx = std::min(side - 1, safe_int(std::floor(sp.u + sp.hx - uv[0])) + radius);
        const int ay = std::max(0, safe_int(std::ceil(sp.v - sp.hy - uv[1])) + radius);
        const int by = std::min(side - 1, safe_int(std::floor(sp.v + sp.hy - uv[1])) + radius);
        bool have = false;
        double P[6] = {0, 0, 0, 0, 0, 0}, Pd[3] = {0, 0, 0};
        for (int j = ay; j <= by; j++)
            for (int i = ax; i <= bx; i++) {
                const int k = j * side + i;
                if (!in[k] || T[k] < 1e-4) continue;
                const double ou = i - radius, ov = j - radius;
                const double du = uv[0] + ou - sp.u, dv = uv[1] + ov - sp.v;
                const double m = du * (sp.i00 * du + sp.i01 * dv) + dv * (sp.i01 * du + sp.i11 * dv);
                if (m > 8.0) continue;
                const double a = std::min(sp.alpha * (std::exp(-0.5 * m) - E4) * NE, 0.999999);
                if (a <= 0) continue;
                if (!have) {
                    const double eps = 1e-12 * (g[3] + g[6] + g[8]) + 1e-24;
                    const double a00 = g[3] + eps, a01 = g[4], a02 = g[5], a11 = g[6] + eps, a12 = g[7],
                                 a22 = g[8] + eps;
                    const double c00 = a11 * a22 - a12 * a12, c01 = a02 * a12 - a01 * a22, c02 = a01 * a12 - a02 * a11;
                    const double inv = 1.0 / (a00 * c00 + a01 * c01 + a02 * c02);
                    P[0] = c00 * inv;
                    P[1] = c01 * inv;
                    P[2] = c02 * inv;
                    P[3] = (a00 * a22 - a02 * a02) * inv;
                    P[4] = (a01 * a02 - a00 * a12) * inv;
                    P[5] = (a00 * a11 - a01 * a01) * inv;
                    const double d0 = g[0] - C[0], d1 = g[1] - C[1], d2 = g[2] - C[2];
                    Pd[0] = P[0] * d0 + P[1] * d1 + P[2] * d2;
                    Pd[1] = P[1] * d0 + P[3] * d1 + P[4] * d2;
                    Pd[2] = P[2] * d0 + P[4] * d1 + P[5] * d2;
                    have = true;
                }
                const double* r = &dir[3 * k];
                const double q = std::max(r[0] * (P[0] * r[0] + P[1] * r[1] + P[2] * r[2]) +
                                              r[1] * (P[1] * r[0] + P[3] * r[1] + P[4] * r[2]) +
                                              r[2] * (P[2] * r[0] + P[4] * r[1] + P[5] * r[2]),
                                          1e-30);
                const double Z = (r[0] * Pd[0] + r[1] * Pd[1] + r[2] * Pd[2]) / q * cosz[k];
                const double w = T[k] * a;
                T[k] *= (1 - a);
                if (!(Z > 0) || !(w > 0)) continue;
                PickHit h;
                h.u = ou;
                h.v = ov;
                h.G = std::exp(-0.5 * (ou * ou + ov * ov) / (sigma_w * sigma_w));
                h.w = w;
                h.Z = Z;
                h.thick = cosz[k] / std::sqrt(q);
                h.area3d = size[2 * sp.id] * size[2 * sp.id + 1];
                hits.push_back(h);
            }
    }
    const size_t N = hits.size();
    out[7] = (double)N;
    if (!N) return 0;
    // footprint: model units per pixel at the median depth of the returns
    std::vector<size_t> order(N);
    for (size_t i = 0; i < N; i++) order[i] = i;
    std::sort(order.begin(), order.end(), [&](size_t a, size_t b) { return hits[a].Z < hits[b].Z; });
    double total = 0;
    for (const PickHit& h : hits) total += h.G * h.w;
    double acc = 0, Zmed = hits[order.back()].Z;
    for (size_t i : order) {
        acc += hits[i].G * hits[i].w;
        if (acc >= 0.5 * total) {
            Zmed = hits[i].Z;
            break;
        }
    }
    const double foot = Zmed / K[0];
    std::vector<double> x, y, W, Z, sd;
    x.reserve(N);
    y.reserve(N);
    W.reserve(N);
    Z.reserve(N);
    sd.reserve(N);
    double wmax = 0;
    for (size_t i : order) {
        const PickHit& h = hits[i];
        wmax = std::max(wmax, h.G * h.w / std::max(1.0, h.area3d / (foot * foot)));
    }
    for (size_t i : order) {  // in depth order
        const PickHit& h = hits[i];
        const double wi = h.G * h.w / std::max(1.0, h.area3d / (foot * foot));
        if (!(wi > wmax * 1e-6)) continue;
        x.push_back(h.u / sigma_w);
        y.push_back(h.v / sigma_w);
        W.push_back(wi);
        Z.push_back(h.Z);
        sd.push_back(std::sqrt(h.thick * h.thick + foot * foot));
    }
    const int64_t M = (int64_t)W.size();
    if (!M) return 0;
    // starting depths: quantiles of the weighted depth distribution
    const int starts = 16;
    double sumW = 0;
    for (double v : W) sumW += v;
    std::vector<double> z0;
    double run = 0;
    int next = 0;
    for (int64_t i = 0; i < M && next < starts; i++) {
        run += W[i];
        while (next < starts && run >= (0.02 + 0.96 * next / (starts - 1)) * sumW) {
            if (z0.empty() || z0.back() != Z[i]) z0.push_back(Z[i]);
            next++;
        }
    }
    const int S = (int)z0.size();
    std::vector<double> theta((size_t)3 * S, 0.0), L((size_t)S);
    for (int k = 0; k < S; k++) theta[3 * k] = 1.0 / z0[k];
    plane_mode(x.data(), y.data(), W.data(), Z.data(), sd.data(), M, 1, S, 40, theta.data(), L.data());
    int best = 0;
    for (int k = 1; k < S; k++)
        if (L[k] > L[best]) best = k;
    if (!(L[best] > 0)) return 0;
    const double zb = 1.0 / theta[3 * best];
    out[0] = zb;
    out[1] = theta[3 * best + 1] / sigma_w;
    out[2] = theta[3 * best + 2] / sigma_w;
    // Support: share of the window weight explained by the selected plane, within the uncertainties.
    auto support = [&](int k) {
        double acc2 = 0;
        for (int64_t i = 0; i < M; i++) {
            const double inv = theta[3 * k] + theta[3 * k + 1] * x[i] + theta[3 * k + 2] * y[i];
            if (!(inv > 0)) continue;
            const double e = (1.0 / inv - Z[i]) / sd[i];
            acc2 += W[i] * std::exp(-0.5 * e * e);
        }
        return acc2 / sumW;
    };
    out[3] = support(best);
    out[4] = foot;
    // Best distinct hypothesis, more than two footprints away along the optical axis.
    int alt = -1;
    for (int k = 0; k < S; k++)
        if (theta[3 * k] > 0 && std::fabs(1.0 / theta[3 * k] - zb) > 2 * foot && (alt < 0 || L[k] > L[alt])) alt = k;
    out[5] = alt >= 0 ? 1.0 / theta[3 * alt] : 0.0;
    out[6] = alt >= 0 ? L[alt] / L[best] : 0.0;
    double num = 0, den = 0;
    for (int64_t i = 0; i < M; i++) {
        const double inv = theta[3 * best] + theta[3 * best + 1] * x[i] + theta[3 * best + 2] * y[i];
        if (!(inv > 0)) continue;
        const double e = 1.0 / inv - Z[i];
        const double r = W[i] / sd[i] * std::exp(-0.5 * e * e / (sd[i] * sd[i]));
        num += r * e * e;
        den += r;
    }
    out[8] = den > 0 ? std::sqrt(num / den) : 0.0;
    return 1;
}

constexpr double kSigmaWindow = 3.0;           // px
constexpr double kDefaultNear = 1e-3;          // model units
constexpr float kFullOpacityLogit = 9.21024f;  // logit(1 - 1e-4)

struct Row {
    float p[3], s[3], q[4], o;
};

}  // namespace

struct lrp_model {
    std::vector<float> xyz, smax;  // compact arrays for the selection
    std::vector<Row> rows;
};

lrp_model* lrp_create(const lrp_gaussians* g) {
    if (!g || g->count <= 0 || !g->position || !g->log_scale || !g->rotation || !g->opacity_logit) return nullptr;
    try {
        const int64_t sp = g->position_stride ? g->position_stride : 3, ss = g->log_scale_stride ? g->log_scale_stride : 3,
                      sq = g->rotation_stride ? g->rotation_stride : 4, so = g->opacity_stride ? g->opacity_stride : 1;
        lrp_model* m = new lrp_model;
        try {
            m->xyz.reserve((size_t)g->count * 3);
            m->smax.reserve((size_t)g->count);
            m->rows.reserve((size_t)g->count);
            for (int64_t i = 0; i < g->count; i++) {
                Row r;
                std::memcpy(r.p, g->position + sp * i, sizeof r.p);
                std::memcpy(r.s, g->log_scale + ss * i, sizeof r.s);
                std::memcpy(r.q, g->rotation + sq * i, sizeof r.q);
                r.o = g->opacity_logit[so * i];
                if (std::isinf(r.o) && r.o > 0) r.o = kFullOpacityLogit;
                bool ok = std::isfinite(r.o);
                for (int k = 0; k < 3; k++) ok = ok && std::isfinite(r.p[k]) && std::isfinite(r.s[k]);
                for (int k = 0; k < 4; k++) ok = ok && std::isfinite(r.q[k]);
                if (!ok) continue;
                m->xyz.insert(m->xyz.end(), r.p, r.p + 3);
                m->smax.push_back(std::exp(std::max(std::max(r.s[0], r.s[1]), r.s[2])));
                m->rows.push_back(r);
            }
        } catch (...) {
            delete m;
            throw;
        }
        if (m->rows.empty()) {
            delete m;
            return nullptr;
        }
        return m;
    } catch (const std::bad_alloc&) {
        return nullptr;
    }
}

void lrp_destroy(lrp_model* model) { delete model; }

int lrp_pick(const lrp_model* model, const lrp_camera* cam, double u, double v, double near_plane, lrp_result* res) {
    if (!res) return LRP_BAD_INPUT;
    std::memset(res, 0, sizeof *res);
    res->status = LRP_BAD_INPUT;
    if (!model || !cam || !std::isfinite(u) || !std::isfinite(v) || !(cam->fx > 0) || !(cam->fy > 0)) return res->status;
    const double *R = cam->R, *t = cam->t;
    // R must be a rotation (no scale, no mirror)
    for (int a = 0; a < 3; a++)
        for (int b = 0; b < 3; b++) {
            const double d = R[3 * a] * R[3 * b] + R[3 * a + 1] * R[3 * b + 1] + R[3 * a + 2] * R[3 * b + 2];
            if (!(std::fabs(d - (a == b)) < 1e-4)) return res->status;
        }
    const double det = R[0] * (R[4] * R[8] - R[5] * R[7]) - R[1] * (R[3] * R[8] - R[5] * R[6]) +
                       R[2] * (R[3] * R[7] - R[4] * R[6]);
    if (!(det > 0)) return res->status;
    const double znear = near_plane > 0 ? near_plane : kDefaultNear;
    const double K[4] = {cam->fx, cam->fy, cam->cx, cam->cy}, uv[2] = {u, v};
    try {
        // 1. selection, conservative
        const double half = std::ceil(3 * kSigmaWindow) + 1;
        std::vector<size_t> sel;
        const float* xyz = model->xyz.data();
        const size_t n = model->rows.size();
        for (size_t i = 0; i < n; i++) {
            const double x = xyz[3 * i], y = xyz[3 * i + 1], z = xyz[3 * i + 2];
            const double Z = R[6] * x + R[7] * y + R[8] * z + t[2];
            if (!(Z > znear)) continue;
            const double rad = 2.8284271 * std::max(K[0], K[1]) * model->smax[i] / Z + 1.5;
            const double X = R[0] * x + R[1] * y + R[2] * z + t[0];
            if (std::fabs(K[0] * X / Z + K[2] - u) > half + rad) continue;
            const double Y = R[3] * x + R[4] * y + R[5] * z + t[1];
            if (std::fabs(K[1] * Y / Z + K[3] - v) > half + rad) continue;
            sel.push_back(i);
        }
        res->gaussians = (int64_t)sel.size();
        if (sel.empty()) return res->status = LRP_NO_GAUSSIANS;
        // 2. covariances
        std::vector<double> gauss(sel.size() * 13, 0.0), size(sel.size() * 2);
        for (size_t k = 0; k < sel.size(); k++) {
            const Row& r = model->rows[sel[k]];
            double q[4] = {r.q[0], r.q[1], r.q[2], r.q[3]};
            const double nq = std::max(std::sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]), 1e-12);
            for (double& c : q) c /= nq;
            const double w = q[0], x = q[1], y = q[2], z = q[3];
            const double A[9] = {1 - 2 * (y * y + z * z), 2 * (x * y - w * z),     2 * (x * z + w * y),
                                 2 * (x * y + w * z),     1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
                                 2 * (x * z - w * y),     2 * (y * z + w * x),     1 - 2 * (x * x + y * y)};
            double s[3] = {std::exp((double)r.s[0]), std::exp((double)r.s[1]), std::exp((double)r.s[2])}, M[9];
            for (int a = 0; a < 9; a++) M[a] = A[a] * s[a % 3];
            double* g = &gauss[13 * k];
            for (int a = 0; a < 3; a++) g[a] = r.p[a];
            int c = 3;
            for (int a = 0; a < 3; a++)
                for (int b = a; b < 3; b++)
                    g[c++] = M[3 * a] * M[3 * b] + M[3 * a + 1] * M[3 * b + 1] + M[3 * a + 2] * M[3 * b + 2];
            g[9] = 1.0 / (1.0 + std::exp(-(double)r.o));
            std::sort(s, s + 3);
            size[2 * k] = s[1];
            size[2 * k + 1] = s[2];
        }
        // 3-4. light returns and plane
        double out[9] = {0};
        const int ok = pick_window(gauss.data(), size.data(), (int64_t)sel.size(), R, t, K, znear, uv, kSigmaWindow, out);
        res->returns = (int64_t)out[7];
        if (!ok) return res->status = LRP_NO_SURFACE;
        // 5. point on the clicked ray
        const double dx = (u - K[2]) / K[0], dy = (v - K[3]) / K[1];
        const double cosz = 1.0 / std::sqrt(dx * dx + dy * dy + 1.0);
        const double nc[3] = {out[1] * K[0], out[2] * K[1], 1.0 / out[0] - out[1] * (u - K[2]) - out[2] * (v - K[3])};
        const double nn = std::sqrt(nc[0] * nc[0] + nc[1] * nc[1] + nc[2] * nc[2]);
        res->depth = out[0] / cosz;
        double facing = 0;
        for (int a = 0; a < 3; a++) {
            res->origin[a] = -(R[a] * t[0] + R[3 + a] * t[1] + R[6 + a] * t[2]);
            res->ray[a] = (R[a] * dx + R[3 + a] * dy + R[6 + a]) * cosz;
            res->normal[a] = (R[a] * nc[0] + R[3 + a] * nc[1] + R[6 + a] * nc[2]) / nn;
            res->xyz[a] = res->origin[a] + res->depth * res->ray[a];
            facing += res->normal[a] * res->ray[a];
        }
        if (facing > 0)
            for (double& c : res->normal) c = -c;
        res->support = out[3];
        res->footprint = out[4];
        res->alternative_depth = out[5] > 0 ? out[5] / cosz : 0.0;
        res->alternative_ratio = out[6];
        res->spread = out[8] / cosz;
        res->warning = res->support < 0.3 || res->alternative_ratio >= 0.5;
        return res->status = LRP_OK;
    } catch (const std::bad_alloc&) {
        return res->status = LRP_BAD_INPUT;
    }
}

int lrp_camera_from_matrices(const double mv[16], const double P[16], double width, double height, lrp_camera* cam) {
    if (!mv || !P || !cam || !(width > 0) || !(height > 0)) return LRP_BAD_INPUT;
    // perspective only: w = -z
    if (std::fabs(P[11] + 1) > 1e-6 || std::fabs(P[15]) > 1e-6) return LRP_BAD_INPUT;
    const double det = mv[0] * (mv[5] * mv[10] - mv[9] * mv[6]) - mv[4] * (mv[1] * mv[10] - mv[9] * mv[2]) +
                       mv[8] * (mv[1] * mv[6] - mv[5] * mv[2]);
    const double s = std::cbrt(det);
    if (!(s > 0)) return LRP_BAD_INPUT;
    const double flip[3] = {1, -1, -1};  // y up, looking to -z  ->  y down, looking to +z
    for (int r = 0; r < 3; r++) {
        for (int c = 0; c < 3; c++) cam->R[3 * r + c] = flip[r] * mv[4 * c + r] / s;
        cam->t[r] = flip[r] * mv[12 + r] / s;
    }
    cam->fx = P[0] * width / 2;
    cam->fy = P[5] * height / 2;
    cam->cx = (1 - P[8]) * width / 2;
    cam->cy = (1 + P[9]) * height / 2;
    return LRP_OK;
}
