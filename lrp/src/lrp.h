/* Light-Return Picker (LRP): surface point under a clicked pixel of a 3D Gaussian Splatting model.
 * Plain C interface, no dependencies. See README.md.
 *
 * Copyright (c) 2026 Luigi Barazzetti. SPDX-License-Identifier: MIT
 * Article: L. Barazzetti, "Reading the ray: the Light-Return Picker for single-click 3D point measurement
 * on trained Gaussian Splatting models". Please cite it if you use this code (see CITATION.cff). */
#ifndef LRP_H
#define LRP_H
#include <stdint.h>

#if defined(_WIN32) && defined(LRP_BUILD_DLL)
#define LRP_API __declspec(dllexport)
#elif defined(__GNUC__)
#define LRP_API __attribute__((visibility("default")))
#else
#define LRP_API
#endif

#ifdef __cplusplus
extern "C" {
#endif

/* Gaussians with the raw values stored in a standard 3DGS PLY file.
 * Strides are in floats between consecutive Gaussians; 0 means tightly packed. */
typedef struct {
    int64_t count;
    const float* position;      int64_t position_stride;  /* x, y, z                                  */
    const float* log_scale;     int64_t log_scale_stride; /* scale_0..2, natural logarithm            */
    const float* rotation;      int64_t rotation_stride;  /* rot_0..3 = w, x, y, z (any norm)         */
    const float* opacity_logit; int64_t opacity_stride;   /* opacity before the sigmoid               */
} lrp_gaussians;

/* Pinhole camera, x_cam = R * x_model + t, axes: x right, y DOWN, z FORWARD.
 * Pixels are framebuffer pixels, origin at the top-left corner; the center of pixel (i, j) is (i+0.5, j+0.5). */
typedef struct {
    double R[9]; /* row-major */
    double t[3];
    double fx, fy, cx, cy;
} lrp_camera;

enum { LRP_OK = 0, LRP_NO_GAUSSIANS = 1, LRP_NO_SURFACE = 2, LRP_BAD_INPUT = 3 };

typedef struct {
    int32_t status;            /* LRP_OK or the reason why there is no point: never use xyz if not LRP_OK */
    int32_t warning;           /* 1 if support < 0.3 or alternative_ratio >= 0.5: check the point          */
    double xyz[3];             /* picked point, model coordinates, always on the clicked ray               */
    double depth;              /* distance from the camera center along the ray, model units               */
    double origin[3], ray[3];  /* camera center and unit direction of the clicked ray                      */
    double normal[3];          /* unit normal of the selected plane, towards the camera                    */
    double support;            /* S, share of the light-return weight explained by the plane (0..1)        */
    double alternative_depth;  /* depth of the best distinct hypothesis, 0 if none                         */
    double alternative_ratio;  /* rho, score of that hypothesis divided by the score of the selected one   */
    double spread;             /* dispersion of the returns about the plane, along the ray, model units    */
    double footprint;          /* size of one pixel at the surface, model units                            */
    int64_t returns;           /* light returns in the window                                              */
    int64_t gaussians;         /* Gaussians selected around the click                                      */
} lrp_result;

typedef struct lrp_model lrp_model;

/* Copies the data (about 48 bytes per Gaussian). Rows with non-finite values are ignored; an opacity logit of
 * +infinity is read as fully opaque. Returns NULL on bad input. */
LRP_API lrp_model* lrp_create(const lrp_gaussians* gaussians);
LRP_API void lrp_destroy(lrp_model* model);

/* One click. u, v: pixel coordinates (see lrp_camera). near_plane: Gaussians whose center is closer than this along
 * the optical axis are ignored; 0 uses the default 0.001. Thread-safe on the same model. Returns result->status. */
LRP_API int lrp_pick(const lrp_model* model, const lrp_camera* camera, double u, double v, double near_plane,
                     lrp_result* result);

/* Camera from 4x4 column-major matrices in the OpenGL / WebGL / three.js / PlayCanvas convention.
 * model_view = view * model (rotation, translation and uniform scale); perspective projection only.
 * width, height: framebuffer size in pixels. Returns LRP_OK or LRP_BAD_INPUT. */
LRP_API int lrp_camera_from_matrices(const double model_view[16], const double projection[16], double width,
                                     double height, lrp_camera* camera);

#ifdef __cplusplus
}
#endif
#endif
