// Native kernels of the LRP: selection per target, survey points near the ray and
// render of a window with analytic derivatives (spatial and with respect to the camera).
//
// The projection model is that of the viewer (PlayCanvas gsplat):
// 2D covariance = J (R S R^T) J^T + 0.075 I (px^2), smallest eigenvalue 0.025 px^2,
// cut at m = 8 (sqrt(8) sigma), profile (exp(-m/2) - e^-4)/(1 - e^-4),
// sorting by center depth, front-to-back compositing.
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>

#define API extern "C" __declspec(dllexport)

// ---------------------------------------------------------------- selection per target
API void select_gaussians(const float* xyz, const float* smax, int64_t n, const double* R, const double* t,
                          const double* K, const double* uv, const double* znear, int m, double half,
                          const int64_t* offsets, int64_t* out, int fill) {
#pragma omp parallel for schedule(dynamic)
    for (int j = 0; j < m; j++) {
        const double* Rj = R + 9 * j;
        const double* tj = t + 3 * j;
        const double fx = K[4 * j], fy = K[4 * j + 1], cx = K[4 * j + 2], cy = K[4 * j + 3];
        const double u0 = uv[2 * j], v0 = uv[2 * j + 1];
        int64_t k = fill ? offsets[j] : 0;
        for (int64_t i = 0; i < n; i++) {
            const double x = xyz[3 * i], y = xyz[3 * i + 1], z = xyz[3 * i + 2];
            const double Z = Rj[6] * x + Rj[7] * y + Rj[8] * z + tj[2];
            if (!(Z > znear[j])) continue;
            const double rad = 2.8284271 * fx * smax[i] / Z + 1.5;
            const double X = Rj[0] * x + Rj[1] * y + Rj[2] * z + tj[0];
            if (std::fabs(fx * X / Z + cx - u0) > half + rad) continue;
            const double Y = Rj[3] * x + Rj[4] * y + Rj[5] * z + tj[1];
            if (std::fabs(fy * Y / Z + cy - v0) > half + rad) continue;
            if (fill) out[k] = i;
            k++;
        }
        if (!fill) out[j] = k;
    }
}

// ---------------------------------------------------------------- laser points near the ray
API void ref_scan(const double* pts, int64_t n, const double* C, const double* r, const double* radius, int m,
                  const int64_t* offsets, int64_t* counts, double* out, int fill) {
#pragma omp parallel for schedule(dynamic)
    for (int j = 0; j < m; j++) {
        const double R2 = radius[j] * radius[j];
        int64_t k = fill ? offsets[j] : 0;
        for (int64_t i = 0; i < n; i++) {
            const double dx = pts[3 * i] - C[3 * j];
            const double dy = pts[3 * i + 1] - C[3 * j + 1];
            const double dz = pts[3 * i + 2] - C[3 * j + 2];
            const double s = dx * r[3 * j] + dy * r[3 * j + 1] + dz * r[3 * j + 2];
            if (s <= 0) continue;
            if (dx * dx + dy * dy + dz * dz - s * s > R2) continue;
            if (fill) {
                out[4 * k] = s;
                out[4 * k + 1] = dx;
                out[4 * k + 2] = dy;
                out[4 * k + 3] = dz;
            }
            k++;
        }
        if (!fill) counts[j] = k;
    }
}

// ---------------------------------------------------------------- render with derivatives
struct Splat {
    double Z, u, v;          // depth of the center and projected center
    double i00, i01, i11;    // inverse of the 2D covariance
    double dA00, dA01, dA11; // derivative of the 2D covariance with respect to t_x
    double dB00, dB01, dB11; // derivative with respect to t_y
    double du_dt, dv_dt;     // derivative of the center: du/dt_x, dv/dt_y
    double hx, hy;           // half extent of the box
    double alpha;
    int32_t id;
};

static const double E4 = 0.01831563888873418;
static const double NE = 1.0 / (1.0 - 0.01831563888873418);

// gauss: n x 13 = mu(3), world covariance (xx,xy,xz,yy,yz,zz), alpha, rgb(3)
static void project(const double* gauss, int64_t n, const double* R, const double* t, const double* K, double znear,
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
        if (8.0 * l1 < 1.0) continue;  // minPixelSize of the viewer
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
        // Camera moving along its own axes: X' = X - t_x, so d(a2)/dt_x = fx/Z^2.
        const double ka = fx / (Z * Z), kb = fy / (Z * Z);
        const double r2[3] = {R[6], R[7], R[8]};
        const double dpx[3] = {ka * r2[0], ka * r2[1], ka * r2[2]};
        const double dqy[3] = {kb * r2[0], kb * r2[1], kb * r2[2]};
        const double t00 = dpx[0] * Sp[0] + dpx[1] * Sp[1] + dpx[2] * Sp[2];
        const double t01 = dpx[0] * Sq[0] + dpx[1] * Sq[1] + dpx[2] * Sq[2];
        const double w01 = dqy[0] * Sp[0] + dqy[1] * Sp[1] + dqy[2] * Sp[2];
        const double w11 = dqy[0] * Sq[0] + dqy[1] * Sq[1] + dqy[2] * Sq[2];
        sp.dA00 = 2 * t00;
        sp.dA01 = t01;
        sp.dA11 = 0;
        sp.dB00 = 0;
        sp.dB01 = w01;
        sp.dB11 = 2 * w11;
        sp.du_dt = -fx / Z;
        sp.dv_dt = -fy / Z;
        sp.hx = hx;
        sp.hy = hy;
        sp.alpha = g[9];
        sp.id = (int32_t)i;
        s.push_back(sp);
    }
    std::stable_sort(s.begin(), s.end(), [](const Splat& a, const Splat& b) { return a.Z < b.Z; });
}

// Outputs per pixel (W*H):
//   img 3, gx 3, gy 3, tx 3, ty 3  (color, gradients in pixels, derivatives for a camera translation)
//   trans 1, edepth 1 (sum w*Z), invd 1 (sum w/Z), q30 1, q50 1 (depth of the center)
API void render(const double* gauss, int64_t n, const double* R, const double* t, const double* K, double znear,
                int x0, int y0, int W, int H, double* img, double* gx, double* gy, double* tx, double* ty,
                double* trans, double* edepth, double* invd, double* q30, double* q50) {
    std::vector<Splat> s;
    project(gauss, n, R, t, K, znear, x0, y0, W, H, s);
    const size_t N = (size_t)W * H;
    std::vector<double> T(N, 1.0), dTu(N, 0), dTv(N, 0), dTa(N, 0), dTb(N, 0);
    std::fill(img, img + 3 * N, 0.0);
    std::fill(gx, gx + 3 * N, 0.0);
    std::fill(gy, gy + 3 * N, 0.0);
    std::fill(tx, tx + 3 * N, 0.0);
    std::fill(ty, ty + 3 * N, 0.0);
    std::fill(edepth, edepth + N, 0.0);
    std::fill(invd, invd + N, 0.0);
    std::fill(q30, q30 + N, 0.0);
    std::fill(q50, q50 + N, 0.0);
    for (const Splat& sp : s) {
        const double* c = gauss + 13 * (size_t)sp.id + 10;
        const int ax = std::max(0, (int)std::ceil(sp.u - sp.hx - x0 - 0.5));
        const int bx = std::min(W - 1, (int)std::floor(sp.u + sp.hx - x0 - 0.5));
        const int ay = std::max(0, (int)std::ceil(sp.v - sp.hy - y0 - 0.5));
        const int by = std::min(H - 1, (int)std::floor(sp.v + sp.hy - y0 - 0.5));
        const double invZ = 1.0 / sp.Z;
        for (int j = ay; j <= by; j++) {
            const double dv = y0 + j + 0.5 - sp.v;
            for (int i = ax; i <= bx; i++) {
                const size_t p = (size_t)j * W + i;
                if (T[p] < 1e-4) continue;
                const double du = x0 + i + 0.5 - sp.u;
                const double wu = sp.i00 * du + sp.i01 * dv;  // S^-1 d
                const double wv = sp.i01 * du + sp.i11 * dv;
                const double m = du * wu + dv * wv;
                if (m > 8.0) continue;
                const double ex = std::exp(-0.5 * m);
                const double a = std::min(sp.alpha * (ex - E4) * NE, 0.999999);
                if (a <= 0) continue;
                const double dadm = -0.5 * sp.alpha * ex * NE;
                // spatial: dm/du = 2 w
                const double au = dadm * 2 * wu, av = dadm * 2 * wv;
                // camera: dm/dt = -2 w . dp/dt - w^T dS/dt w
                const double dmta = -2 * wu * sp.du_dt - (sp.dA00 * wu * wu + 2 * sp.dA01 * wu * wv + sp.dA11 * wv * wv);
                const double dmtb = -2 * wv * sp.dv_dt - (sp.dB00 * wu * wu + 2 * sp.dB01 * wu * wv + sp.dB11 * wv * wv);
                const double ata = dadm * dmta, atb = dadm * dmtb;
                const double Tp = T[p];
                const double w = Tp * a;
                for (int k = 0; k < 3; k++) {
                    img[3 * p + k] += w * c[k];
                    gx[3 * p + k] += (dTu[p] * a + Tp * au) * c[k];
                    gy[3 * p + k] += (dTv[p] * a + Tp * av) * c[k];
                    tx[3 * p + k] += (dTa[p] * a + Tp * ata) * c[k];
                    ty[3 * p + k] += (dTb[p] * a + Tp * atb) * c[k];
                }
                edepth[p] += w * sp.Z;
                invd[p] += w * invZ;
                dTu[p] = dTu[p] * (1 - a) - Tp * au;
                dTv[p] = dTv[p] * (1 - a) - Tp * av;
                dTa[p] = dTa[p] * (1 - a) - Tp * ata;
                dTb[p] = dTb[p] * (1 - a) - Tp * atb;
                T[p] = Tp * (1 - a);
                if (q30[p] == 0 && T[p] <= 0.7) q30[p] = sp.Z;
                if (q50[p] == 0 && T[p] <= 0.5) q50[p] = sp.Z;
            }
        }
    }
    std::copy(T.begin(), T.end(), trans);
}

// ---------------------------------------------------------------- light returns in a window
// For each pixel within `radius` of the click, composes the fragments like the renderer. Each fragment is a
// "return": weight = opacity times the transmittance in front; depth = point of the pixel ray where the 3D
// Gaussian is densest; thickness = standard deviation of the Gaussian restricted to that ray.
API int64_t events(const double* gauss, int64_t n, const double* R, const double* t, const double* K, double znear,
                   const double* uv, int radius, int stride, int64_t cap, double* du, double* dv, double* w,
                   double* Zm, double* thick, int32_t* id, int32_t* pixel) {
    std::vector<double> pu, pv;
    for (int j = -radius; j <= radius; j += stride)
        for (int i = -radius; i <= radius; i += stride)
            if (i * i + j * j <= radius * radius) {
                pu.push_back(i);
                pv.push_back(j);
            }
    const int np = (int)pu.size();
    std::vector<Splat> s;
    project(gauss, n, R, t, K, znear, uv[0] - radius - 1, uv[1] - radius - 1, 2 * radius + 3, 2 * radius + 3, s);
    // camera center in model coordinates
    const double C[3] = {-(R[0] * t[0] + R[3] * t[1] + R[6] * t[2]), -(R[1] * t[0] + R[4] * t[1] + R[7] * t[2]),
                         -(R[2] * t[0] + R[5] * t[1] + R[8] * t[2])};
    std::vector<double> T((size_t)np, 1.0), dir((size_t)np * 3), cosz((size_t)np);
    for (int k = 0; k < np; k++) {
        const double x = (uv[0] + pu[k] - K[2]) / K[0], y = (uv[1] + pv[k] - K[3]) / K[1];
        const double nrm = std::sqrt(x * x + y * y + 1.0);
        const double d[3] = {x / nrm, y / nrm, 1.0 / nrm};
        for (int a = 0; a < 3; a++) dir[3 * k + a] = R[a] * d[0] + R[3 + a] * d[1] + R[6 + a] * d[2];
        cosz[k] = d[2];
    }
    int64_t count = 0;
    for (const Splat& sp : s) {
        const double* g = gauss + 13 * (size_t)sp.id;
        bool have = false;
        double P[6] = {0, 0, 0, 0, 0, 0}, Pd[3] = {0, 0, 0};
        for (int k = 0; k < np; k++) {
            if (T[k] < 1e-4) continue;
            const double ex_u = uv[0] + pu[k] - sp.u, ex_v = uv[1] + pv[k] - sp.v;
            if (std::fabs(ex_u) > sp.hx || std::fabs(ex_v) > sp.hy) continue;
            const double m = ex_u * (sp.i00 * ex_u + sp.i01 * ex_v) + ex_v * (sp.i01 * ex_u + sp.i11 * ex_v);
            if (m > 8.0) continue;
            const double a = std::min(sp.alpha * (std::exp(-0.5 * m) - E4) * NE, 0.999999);
            if (a <= 0) continue;
            if (!have) {  // 3D precision matrix of the Gaussian
                const double eps = 1e-12 * (g[3] + g[6] + g[8]) + 1e-24;
                const double a00 = g[3] + eps, a01 = g[4], a02 = g[5], a11 = g[6] + eps, a12 = g[7], a22 = g[8] + eps;
                const double c00 = a11 * a22 - a12 * a12, c01 = a02 * a12 - a01 * a22, c02 = a01 * a12 - a02 * a11;
                const double det = a00 * c00 + a01 * c01 + a02 * c02;
                const double inv = 1.0 / det;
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
            const double rPr = r[0] * (P[0] * r[0] + P[1] * r[1] + P[2] * r[2]) +
                               r[1] * (P[1] * r[0] + P[3] * r[1] + P[4] * r[2]) +
                               r[2] * (P[2] * r[0] + P[4] * r[1] + P[5] * r[2]);
            const double q = std::max(rPr, 1e-30);
            const double along = (r[0] * Pd[0] + r[1] * Pd[1] + r[2] * Pd[2]) / q;
            if (count < cap) {
                du[count] = pu[k];
                dv[count] = pv[k];
                w[count] = T[k] * a;
                Zm[count] = along * cosz[k];
                thick[count] = cosz[k] / std::sqrt(q);
                id[count] = sp.id;
                pixel[count] = k;
            }
            count++;
            T[k] *= (1 - a);
        }
    }
    return count;
}

// ---------------------------------------------------------------- most coherent plane
static bool solve3(double H[3][3], double b[3], int dim, double x[3]) {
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

// Mean-shift on planes. invZ(p) = theta . (1, x, y). Return i: W_i, Z_i, sd_i (view depth).
// theta_io: starts x 3 (starting points as input), L_out: starts.
API void plane_mode(const double* x, const double* y, const double* W, const double* Z, const double* sd, int64_t n,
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

// ---------------------------------------------------------------- complete picker
// Same computation as events + plane_mode, in a single call and with the pixel search limited
// to the box of each Gaussian. Weight of a return:
//     G(pixel) * transmittance in front * alpha / A,    A = max(1, s_mid * s_large / footprint^2)
// with impronta (footprint) = metres per pixel at the median depth of the returns in the window.
struct PickHit {
    double u, v, G, w, Z, thick, area3d;
};

// size: n x 2 = (middle axis, major axis) of the Gaussians, in model units.
// out: [0] view Z, [1] theta1, [2] theta2 (per pixel), [3] support, [4] footprint,
//      [5] Z alternativa, [6] sostegno alternativo, [7] ritorni usati, [8] sd robusta in Z
// Conversion to integer without overflow. A Gaussian almost on the camera plane can have a box of more than 2^31
// pixels: a direct conversion overflows, the right limit becomes negative and the Gaussian is skipped. The value is
// limited to +-1e9 BEFORE the conversion; the max/min that clip to the window are unchanged, so every box below one
// billion pixels gives the same limits as a direct conversion.
static inline int safe_int(double x) { return (int)std::min(1e9, std::max(-1e9, x)); }

API int pick_window(const double* gauss, const double* size, int64_t n, const double* R, const double* t,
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
    // footprint: metres per pixel at the median of the returns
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
    // starting points: quantiles of the weighted depth distribution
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
    // Support: share of the window weight explained by the chosen plane (within its own uncertainties).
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
    // Best distinct hypothesis (more than two footprints away at the click).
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

// Fragments of a set of pixels, in front-to-back order (same render model).
// pix: np x 2 (continuous coordinates). Returns the number of fragments.
API int64_t fragments(const double* gauss, int64_t n, const double* R, const double* t, const double* K, double znear,
                      const double* pix, int np, int64_t cap, int32_t* out_pix, int32_t* out_id, double* out_alpha,
                      double* out_Z) {
    double lo_u = 1e30, lo_v = 1e30, hi_u = -1e30, hi_v = -1e30;
    for (int k = 0; k < np; k++) {
        lo_u = std::min(lo_u, pix[2 * k]);
        hi_u = std::max(hi_u, pix[2 * k]);
        lo_v = std::min(lo_v, pix[2 * k + 1]);
        hi_v = std::max(hi_v, pix[2 * k + 1]);
    }
    std::vector<Splat> s;
    project(gauss, n, R, t, K, znear, lo_u - 1, lo_v - 1, (int)(hi_u - lo_u) + 2, (int)(hi_v - lo_v) + 2, s);
    int64_t count = 0;
    for (const Splat& sp : s) {
        for (int k = 0; k < np; k++) {
            const double du = pix[2 * k] - sp.u, dv = pix[2 * k + 1] - sp.v;
            if (std::fabs(du) > sp.hx || std::fabs(dv) > sp.hy) continue;
            const double m = du * (sp.i00 * du + sp.i01 * dv) + dv * (sp.i01 * du + sp.i11 * dv);
            if (m > 8.0) continue;
            const double a = std::min(sp.alpha * (std::exp(-0.5 * m) - E4) * NE, 0.999999);
            if (a <= 0) continue;
            if (count < cap) {
                out_pix[count] = k;
                out_id[count] = sp.id;
                out_alpha[count] = a;
                out_Z[count] = sp.Z;
            }
            count++;
        }
    }
    return count;
}
