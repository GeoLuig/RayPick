"""Compares the compiled library with results stored from the original implementation (small synthetic scene)."""
import json
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "python"))
import lrp  # noqa: E402

scene = np.load(HERE / "scene.npz")
model = lrp.Model(scene["position"], scene["log_scale"], scene["rotation"], scene["opacity"])
worst, failed = 0.0, 0
expected = json.loads((HERE / "expected.json").read_text())
for i, e in enumerate(expected):
    camera = lrp.look_at(e["position"], e["forward"], e["up"], e["fov_y"], e["width"], e["height"])
    r = model.pick(camera, e["u"], e["v"])
    ok = r["status"] == e["status"]
    if ok and r["status"] == "OK":
        d = float(np.linalg.norm(r["xyz"] - e["xyz"]))
        worst = max(worst, d)
        ok = d < 1e-6 and abs(r["support"] - e["support"]) < 1e-5 and r["warning"] == e["warning"]
    if not ok:
        failed += 1
        print("click", i, "differs:", r["status"], e["status"])
print(f"{len(expected) - failed} of {len(expected)} clicks agree, largest distance {worst:.1e} model units")
sys.exit(1 if failed else 0)
