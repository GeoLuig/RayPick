# Add a picking method to RayPick

A picking method is **one Python file** in `picking_methods/` with one function, `pick(click)`, plus **one entry** in
`picking_methods/methods.json`. RayPick does the rest: button in the toolbar, marker color, table of the methods, Record, session
statistics, exports, and the comparison with the reference point cloud (E57) and with the mesh.

## 1. Write the method

`picking_methods/example_median.py` is a complete, working example: the built-in Median depth (MED) rewritten with this
interface. It returns the same points as the built-in MED, bit for bit.

```python
import numpy as np


def pick(click):
    """Depth along the clicked ray where the accumulated transmittance falls to 0.5."""
    ray = click.ray                                  # primitives met by the clicked pixel, in compositing order
    if not ray.n:
        return click.no_point("no Gaussian along the clicked pixel")
    transmittance_after = 1.0 - np.cumsum(ray.weight)
    crossed = np.flatnonzero(transmittance_after <= 0.5)
    if not len(crossed):
        return click.no_point(f"the transmittance never falls to 0.5: {100 * ray.weight.sum():.0f}% of the light is stopped")
    k = int(crossed[0])
    return click.point_at_depth(ray.depth[k], fragment=k, transmittance=float(transmittance_after[k]))
```

## 2. Register it

Add one entry to the list in `picking_methods/methods.json` and restart RayPick:

```json
{"file": "example_median.py", "abbreviation": "MEDX", "name": "Median depth, rewritten as an added method (example)",
 "color": "#c7b8ff", "enabled": true}
```

`abbreviation`: 2 to 8 capital letters or digits, not LRP, SSV, SSE, MED, GC or AT. `color`: `#rrggbb`. The example is
shipped with `"enabled": false`; set it to `true` to see it in the toolbar. Results are stored in the session files under
the key `added:<abbreviation>`, so do not change the abbreviation of a method that has recorded sessions.

## What the method receives

| Field | Content |
|---|---|
| `click.epsilon` | target metric threshold ε, project units |
| `click.pixel`, `click.size` | clicked point and image size, framebuffer pixels |
| `click.camera` | `R`, `t`, `fx`, `fy`, `cx`, `cy`: `x_cam = R @ x + t` (x right, y down, z forward) |
| `click.C`, `click.r` | center of projection and unit direction of the clicked ray |
| `click.ray` | light returns on the clicked pixel, front to back in the compositing order |
| `click.window(radius)` | light returns on all pixels within `radius` (0 to 9) of the click |
| `click.gaussians` | Gaussians that reach the window: `xyz`, `sigma` (three axes), `rotation` (w, x, y, z), `opacity` |
| `click.origin` | coordinates of the local frame; file coordinates = local + `origin` |

All coordinates are in the local frame (large coordinates have the origin removed). `click.ray` and `click.window()` hold
arrays of length `n`: `weight` (light of the pixel stopped by the splat), `depth` (along the clicked ray), `view_depth`,
`du`, `dv` (pixel offset from the click), `pixel`, `gaussian` (row of `click.gaussians`), `thickness`.

A method receives nothing about the reference data, so it cannot use them by mistake.

## What the method returns

- `click.point_at_depth(depth, **diagnostics)`: the point `C + depth · r`, on the clicked ray by construction; or
- `{"xyz": [x, y, z], "diagnostics": {...}}`: a point in the local frame. RayPick refuses it if it is not on the clicked
  ray (half a pixel); or
- `click.no_point("reason", **diagnostics)`: no point. The reason is shown and recorded.

`diagnostics` are numbers, texts or lists, and are saved with the click. An error in a method gives *program error* for that method
only; the other methods of the click are not affected.

## 3. Test it

```powershell
.\runtime\python\python.exe -B .\tests\test_picking_methods.py
```

The test runs every method listed in `methods.json`, enabled or not, on synthetic clicks. It checks that the point lies on
the clicked ray, that the answer has the right format, that "no point" carries a reason, and that the example returns the
same points as the built-in MED.

A session that is already recorded does not gain the new method by itself: use *Sessions > Replay session* or
*Run target list* to measure the same clicks again.
