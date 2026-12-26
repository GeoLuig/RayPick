# Light-Return Picker (LRP)

Given a click on the rendered view of a 3D Gaussian Splatting model, the LRP returns the 3D point of the surface under the
clicked pixel. It reads the Gaussians directly: no training, no reference data, no metric tolerance.

The code is one C++17 file (`src/lrp.cpp`) with a plain C interface (`src/lrp.h`) and no dependencies. It runs on the CPU.
It can be added to a project as it is, or compiled as a library and called from Python, C#, Rust, JavaScript (WebAssembly)
or any language that can call C.

This folder is the method alone, for those who want to add it to their own software. The complete application, with the other
picking methods and the comparison with reference data, is [RayPick](https://github.com/GeoLuig/RayPick).

## Preprint

The method is described and tested in:

> Barazzetti, L. (2026). Reading the ray: the Light-Return Picker for single-click 3D point measurement on trained Gaussian
> Splatting models. Preprint. Zenodo. https://doi.org/10.5281/zenodo.25659678

Project page, with the datasets of the Gaussian Splatting Picker Benchmark (GSPB): https://geoluig.github.io/light-return-picker/

If you use this code, please cite the preprint:

    @misc{barazzetti_raypick,
      author    = {Barazzetti, Luigi},
      title     = {Reading the ray: the Light-Return Picker for single-click 3D point measurement on trained Gaussian Splatting models},
      year      = {2026},
      note      = {Preprint},
      publisher = {Zenodo},
      doi       = {10.5281/zenodo.25659678}
    }

## Contents

| File | Content |
|---|---|
| `src/lrp.h`, `src/lrp.cpp` | the picker |
| `examples/minimal.cpp` | smallest complete example |
| `python/lrp.py` | Python wrapper with a reader for 3DGS PLY files (needs NumPy) |
| `tests/test_lrp.py` | test against stored results |
| `CITATION.cff`, `LICENSE` | how to cite, MIT license |

## Build

    cmake -S . -B build
    cmake --build build --config Release
    python tests/test_lrp.py

The library is written to `build` (`build/Release` with Visual Studio), where the Python wrapper looks for it.
Tested on Windows 11 (64 bit) with the Visual Studio 2026 Build Tools (MSVC 14.51) and CMake: all 40 clicks of `tests/test_lrp.py` agree.
Without CMake: `g++ -std=c++17 -O2 -shared -fPIC -Isrc src/lrp.cpp -o liblrp.so`, or simply add the two files in `src` to
the project.

## Use

    lrp_model* model = lrp_create(&gaussians);        // once per scene
    lrp_result r;
    if (lrp_pick(model, &camera, u, v, 0, &r) == LRP_OK) {
        // r.xyz is the picked point
    }
    lrp_destroy(model);

    model = lrp.Model.from_ply("scene.ply")           # Python
    r = model.pick(lrp.look_at(position, forward, up, fov_y, width, height), u, v)

## Integration: what to check

1. **Gaussians.** Use the raw PLY values: logarithm of the scales, opacity before the sigmoid, quaternion in the order
   w, x, y, z. If the application already stores exponentiated scales, sigmoid opacities or x, y, z, w quaternions, convert
   them back. Color and spherical harmonics are not used. Compressed formats must be decoded first.
2. **Coordinates.** Gaussians, camera and result share the same system: the model coordinates. If the application rotates,
   moves or scales the model, include that transform in the camera (`lrp_camera_from_matrices` takes view * model) and apply it to
   the result. Positions are 32-bit floats: with large coordinates, such as map coordinates, subtract an origin first.
3. **Camera.** x right, y down, z forward, `x_cam = R x + t`. For OpenGL, WebGL, three.js or PlayCanvas matrices use
   `lrp_camera_from_matrices`. Only perspective cameras are supported.
4. **Pixel.** Use framebuffer pixels, not CSS or logical pixels: on high-density displays multiply by the device pixel ratio, and
   pass width and height of the framebuffer. The origin is the top-left corner and the center of pixel (i, j) is (i+0.5, j+0.5).
5. **Same content.** Pass the Gaussians that are drawn. Hidden, cropped or deleted ones must be left out.

Quick check: project `r.xyz` with the camera of the application. It must fall on the clicked pixel. If it does not, the camera or the
pixel convention is wrong. This check does not verify the depth.

## Result

- `status`: use the point only if it is `LRP_OK`. In the other cases there is no point: tell the user, and do not replace it with another value.
- `warning`: 1 when `support < 0.3` or `alternative_ratio >= 0.5`. Show it to the user: the point deserves a check, for example with
  another click from a different view. It is an indicator, not a probability of error: a point without a warning can still be wrong.
- `alternative_depth`: depth of the second hypothesis, when there is one.
- `normal`, `spread`, `footprint`: orientation of the local plane, dispersion of the returns, size of a pixel on the surface.

`spread` is not the accuracy of the point.

## Method, and where to find it in the preprint

| Step | What the code does | Preprint |
|---|---|---|
| 1 | takes the clicked ray and a window of radius 9 px around the click | Section 2, Eqs. 1-2 |
| 2 | composites the Gaussians in every pixel of the window: each contribution is a *light return*, opacity times transmittance in front | Eq. 3 |
| 3 | places each return along the ray of its pixel, where the Gaussian is densest, with its width | Eqs. 4-5 |
| 4 | divides the weight by the area of the primitive in the image, so that large faint Gaussians do not prevail over the small ones on the surface | Eq. 6 |
| 5 | describes each layer as a local plane and scores it by the density of the returns around it | Eqs. 7-8 |
| 6 | searches the planes from 16 starting depths, takes the one with the highest score, and intersects it with the clicked ray | Eq. 9 |
| - | `support`, `alternative_ratio` and the warning | Section 4.3 |

Projection and compositing follow the PlayCanvas / SuperSplat renderer. Other renderers use slightly different rules for very small
Gaussians and for the cut-off, so small differences are possible. The parameters of the method are fixed in the code: with other
values the results are no longer those of the LRP described in the article.

## Limits

- The point can only be as accurate as the model. Where the training left few Gaussians on the surface, or several layers, a click can
  return a wrong point: the article shows where this happens. Check the model with independent measurements before relying on it.
- The first selection of the Gaussians uses an approximate bound on their size in the image. In wide views it can leave out a few primitives
  that only touch the window with their faint edge. On 1182 clicks of four models of the article the point moved by at most 0.07 times
  the accuracy threshold of the project, and the warning changed on two clicks.

## Speed

Each pick scans all the Gaussians once and then works only on those near the click. The time depends on the size of the model and on how
many Gaussians overlap at the click. Picks on the same model can run in parallel threads.

## License

MIT, see `LICENSE`. Copyright (c) 2026 Luigi Barazzetti, Politecnico di Milano.
