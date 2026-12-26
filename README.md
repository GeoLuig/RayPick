# RayPick 1.0

RayPick measures 3D points on Gaussian Splatting models with one click. It implements the **Light-Return Picker (LRP)**, a method
that reads the Gaussians along the clicked ray, and five other picking methods on the same click. The points can be compared with a
reference point cloud (E57), a reference mesh (OBJ) or both. Every click can be recorded and measured again.

Project page: https://geoluig.github.io/light-return-picker/

## Requirements

- Windows 10 or 11, 64 bit.
- Google Chrome or Microsoft Edge with WebGPU, and a graphics card that supports it.
- To open E57 point clouds and OBJ meshes: the **Microsoft Visual C++ Redistributable (x64)**, version 14. It is free, and many PCs already
  have it. Get it from the official Microsoft page:
  [Latest supported Visual C++ Redistributable downloads](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist).
  Without it RayPick starts and measures, but it does not open E57 and OBJ files: it shows a message with the same link.
- Nothing else to install: Python and .NET are inside the package. RayPick works without an internet connection.

## Start

1. Download `RayPick-1.0-win64.zip` from the *Releases* of this repository.
2. Extract the complete ZIP into a folder where you can write.
3. Start **RayPick.exe**.

The first time, Windows may show the message "Windows protected your PC". It appears because `RayPick.exe` is not digitally signed.
Choose **More info** and then **Run anyway**.

The version and the licenses are in *About RayPick* (click the logo at the top left).

## First measurement

1. *Project > Open Gaussian PLY*: choose the PLY of the model. To try the app, use the small scene `demo\Survey-panel.ply`. The first
   opening of a scene takes longer; RayPick keeps a cache in the folder `_gspicker_cache` next to the PLY.
2. If the model is lying on its side, set *Project > Up axis*. This changes only the view.
3. Type the target metric threshold **ε** in the toolbar, in the units of the model.
4. Hold **Ctrl** (or **Space**) and click on the surface. Or press **M** to switch measure mode on, and click.
5. The side panel shows one card for each method: distance to the reference, coordinates and time. *Inspector* shows the light along
   the clicked ray.

The button **?** lists the mouse actions and the keys.

## Methods

| Button | Method | On at startup |
|---|---|---|
| LRP | Light-Return Picker | yes |
| SSV | SuperSplat Viewer 1.42.0 picker | yes |
| SSE | SuperSplat Editor 3.10.1 measure tool (its own code, unmodified) | no |
| GC | Gaussian centers: center of the Gaussian whose marker is nearest to the click | yes |
| AT | AutoTriangulate: triangulation from a few rendered views (about 1 to 3 s per click) | no |
| MED | Median depth: depth where the pixel becomes half opaque | yes |

The buttons that are on at startup are chosen in *Options > Methods*. The Record window proposes every method on.

A new method is one Python file: see `ADD_A_PICKING_METHOD.md`.

*Alternative surfaces along the ray* (Tab moves from one to the next) is an option of LRP, off by default, and always off in blind
recordings.

### When LRP gives no point

LRP gives no point instead of a doubtful one, and RayPick does not silently show another method instead. The message line says why:

| Message | `reason` in the session |
|---|---|
| Camera too close: move back and try again | `camera`: most of the light in the click window is stopped by Gaussians around or behind the camera |
| No surface found along the ray | `surface`: the ray returns no light (sky, empty space) |
| Point outside the model: rejected | `outside`: the point is outside the model box (0.5–99.5 % quantiles of the centers, enlarged by half its diagonal) |

## References: E57 and OBJ

- **Point cloud (E57)**, *Project > Open point cloud E57*: distance to the nearest point. Several scans with their poses, integer or floating point data, spherical
  coordinates, colors and intensity are read; invalid points are left out.
- **Mesh (OBJ, one file or all its tiles)**, *Project > Open mesh*: distance to the first face met by the clicked ray, with sign (− in front, + behind).
  Large coordinates are kept in double precision. Meshes above 6 million faces are measured but not displayed.
- *Project > Distances to* chooses the active reference: E57, mesh, both or none. Tables, statistics and exports show the active one;
  with both, the two distances are side by side.

The reference and the model must be in the same coordinate system.

The threshold **ε** (key `T` in the files) only judges the results against the reference: green ≤ ε, yellow ε–2.5ε, red 2.5ε–5ε,
violet > 5ε. No method uses ε to choose its point.

## Recording and replay

- **Record** writes a session: a folder with `session.json` and `clicks.jsonl` (one click per line, written at once). The camera, the
  clicked pixel and the results of all methods are saved. The first time RayPick proposes the folder `recordings` next to the app.
- When the recording stops, the statistics are written in the same folder (`statistiche.md`, `.json`, `.csv`).
- *Sessions > Open session* shows a saved session; *Replay session* measures the same clicks again with the same cameras;
  *Run target list* measures a list of clicks from a JSON file.

If one of the two local programs of RayPick stops, a box says so and offers *Restart*; the measured points stay. A click made in the
meantime is marked *program error* or *interrupted*, never *no point*. Logs: `logs\launcher.log`, `logs\host.log`,
`logs\python_service.log`.

## Exports

*Export > Records & exports*:

| Button | File |
|---|---|
| Export points (CSV) | `RayPick-points.csv`: every measured point, recorded or not |
| Full session (JSON) | `RayPick-session.json` |
| Gaussians along the ray (CSV) | `RayPick-<click>-gaussians.csv` |
| Ray profile (SVG) | `RayPick-<click>-ray-profile.svg` |
| Methods (CSV) | `RayPick-methods.csv` |
| Depth groups (CSV) | `RayPick-depth-groups.csv` |
| Nearest reference points (CSV) | `RayPick-nearest-reference-points.csv` |
| Records (JSON) | `RayPick-records.json` |

## Scene files

- Binary PLY with `x y z`, `opacity`, `scale_0..2`, `rot_0..3` (and color terms).
- Gaussians with non-finite values (`inf`, `nan`) are removed when the scene is opened, except an opacity of +infinity, which is read
  as fully opaque. The message line says how many. The cleaned copy is kept in the cache; the original file is not changed.
- `opacity_linear` instead of `opacity` (SuperSplat exports) is read as alpha and converted.

## Use only the picker in your software

The folder [`lrp`](lrp) holds the Light-Return Picker alone: one C++17 file with a C interface and a Python wrapper, without
dependencies. It has its own README.

## Build from source

The repository holds the sources. The compiled files and the bundled runtimes (Python 3.11.9 with NumPy and a reduced Open3D, .NET 10,
OpenCV) are large and are only in the Release package. To build:

1. Install the .NET 10 SDK and Visual Studio or its Build Tools with the C++ x64 tools.
2. Clone the repository.
3. From `RayPick-1.0-win64.zip` copy into the clone: the folder `runtime`, and from the folder `viewer` the files
   `OpenCvSharp.dll` and `OpenCvSharpExtern.dll`.
4. Run

   ```powershell
   powershell -ExecutionPolicy Bypass -File source\build.ps1
   ```

   It compiles `RayPick.exe`, the .NET host, the centers service and the native libraries, and copies them to their place. It downloads
   nothing.
5. Start `RayPick.exe`.

Test of the picking methods: `.\runtime\python\python.exe -B .\tests\test_picking_methods.py`

## Datasets

The models, reference data and recorded clicks are in the Gaussian Splatting Picker Benchmark (GSPB), on the project page:
https://geoluig.github.io/light-return-picker/

## Citation

> Barazzetti, L. (2026). Reading the ray: the Light-Return Picker for single-click 3D point measurement on trained Gaussian
> Splatting models. Preprint. Zenodo. https://doi.org/10.5281/zenodo.25659678

```bibtex
@misc{barazzetti_raypick,
  author    = {Barazzetti, Luigi},
  title     = {Reading the ray: the Light-Return Picker for single-click 3D point measurement on trained Gaussian Splatting models},
  year      = {2026},
  note      = {Preprint},
  publisher = {Zenodo},
  doi       = {10.5281/zenodo.25659678}
}
```

## License

RayPick is released under the MIT License (`LICENSE`). The components of others keep their own licenses: `THIRD_PARTY_NOTICES.md` and
the folder `licenses`.
