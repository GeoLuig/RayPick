"""Checks every picking method listed in picking_methods/methods.json, enabled or not, on synthetic clicks.

  .\\runtime\\python\\python.exe -B .\\tests\\test_picking_methods.py

For each method: (1) the answer has the right format; (2) a valid point lies on the clicked ray; (3) "no point" carries a
reason; (4) the same click gives the same answer. The example (MEDX) must give the points of the built-in MED bit for bit.
A second part checks that wrong answers are refused.
"""
import json
import math
import sys
from pathlib import Path

import numpy as np

APP = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(APP))
import picking_methods  # noqa: E402
import ray_baselines  # noqa: E402
from nuovo_picker.bridge import NuovoPicker  # noqa: E402
from prepare_scene import FIELDS  # noqa: E402

EPS = 0.01
ORIGIN = [512345.678, 5034567.891, 122.5]


def scene(seed=7):
    """Two wavy sheets of flat splats (the far one complete, the near one with a gap) and a few faint floaters."""
    g = np.random.default_rng(seed)
    parts = []
    for z, n, keep in ((0.0, 9000, lambda x: x < 9), (0.6, 5000, lambda x: x < 0.1)):
        x, y = g.uniform(-1, 1, n), g.uniform(-1, 1, n)
        k = keep(x)
        x, y = x[k], y[k]
        m = len(x)
        q = np.c_[np.ones(m), 0.08 * g.standard_normal((m, 3))]
        parts.append(np.c_[x, y, z + 0.05 * np.sin(4 * x) + 0.004 * g.standard_normal(m), g.normal(1.0, 1.0, m),
                           np.log(g.uniform(0.01, 0.04, (m, 2))), np.log(g.uniform(0.001, 0.004, m)), q / np.linalg.norm(q, axis=1)[:, None]])
    m = 60
    parts.append(np.c_[g.uniform(-1, 1, (m, 2)), g.uniform(0.7, 1.6, m), np.full(m, -3.0), np.log(np.full((m, 3), 0.02)), np.ones(m), np.zeros((m, 3))])
    return np.concatenate(parts)          # columns: FIELDS


def capture(px, py, w=800, h=600, eye=(0.3, -0.5, 3.0)):
    eye = np.array(eye, float)
    f = -eye / np.linalg.norm(eye)
    right = np.cross(f, [0.0, 1.0, 0.0])
    right /= np.linalg.norm(right)
    up = np.cross(right, f)
    V = np.eye(4)
    V[:3, :3] = [right, up, -f]
    V[:3, 3] = -V[:3, :3] @ eye
    t = 1 / math.tan(math.radians(25))
    P = np.zeros((4, 4))
    P[0, 0], P[1, 1], P[2, 2], P[2, 3], P[3, 2] = t * h / w, t, -1.002, -0.02, -1
    d = np.array([(2 * px / w - 1) / P[0, 0], (1 - 2 * py / h) / P[1, 1], -1.0])
    r = V[:3, :3].T @ d
    return dict(P=P.T.ravel().tolist(), V=V.T.ravel().tolist(), M=np.eye(4).ravel().tolist(), w=w, h=h, u=px / w, v=py / h,
                frame=dict(origin=ORIGIN), record=dict(C=eye.tolist(), r=(r / np.linalg.norm(r)).tolist()))


def main():
    picker = NuovoPicker(scene(), list(FIELDS))
    g = np.random.default_rng(3)
    clicks = [capture(*p) for p in g.uniform([250, 150], [550, 450], (60, 2))] + [capture(2.5, 2.5), capture(797.5, 3.5)]
    entries = picking_methods.listing(all_methods=True)
    print(len(entries), "method(s):", ", ".join(e["abbreviation"] for e in entries))
    failed = 0
    count = {e["key"]: [0, 0] for e in entries}
    same = 0

    def check(ok, text):
        nonlocal failed
        if not ok:
            failed += 1
            print("FAIL", text)
    for n, cap in enumerate(clicks):
        one, two = (picking_methods.compute(picker, cap, EPS, entries=entries) for _ in range(2))
        for e in entries:
            q, a = one[e["key"]], f"click {n + 1}, {e['abbreviation']}: "
            check(not q.get("error"), a + str(q.get("reason")))
            check(q["status"] in ("VALID", "FAILED"), a + "status")
            json.dumps(q, allow_nan=False)
            check({k: v for k, v in q.items() if k != "durationMs"} == {k: v for k, v in two[e["key"]].items() if k != "durationMs"}, a + "not repeatable")
            count[e["key"]][q["status"] != "VALID"] += 1
            if q["status"] == "VALID":
                C, r = np.array(cap["record"]["C"]), np.array(cap["record"]["r"])
                X = np.array(q["local_xyz"]) - C
                off = np.linalg.norm(X - (X @ r) * r)
                check(len(q["xyz"]) == 3 and q["depth"] > 0 and off <= 1e-9 * q["depth"], a + f"point off the clicked ray by {off}")
                check(np.allclose(np.array(q["xyz"]) - ORIGIN, q["local_xyz"], atol=2e-9, rtol=0), a + "file coordinates")
            else:
                check(bool(q.get("reason")), a + "no reason")
        if "added:MEDX" in one:
            m, x = ray_baselines.compute(picker, cap)["MedianDepth"], one["added:MEDX"]
            ok = m["status"] == x["status"] and (m["status"] != "VALID" or (m["xyz"] == x["xyz"] and m["depth"] == x["depth"])) and \
                (m["status"] == "VALID" or m["reason"] == x["reason"])
            same += ok
            check(ok, f"click {n + 1}: MEDX differs from the built-in MED: {x.get('depth')} {m.get('depth')} {x.get('reason')} {m.get('reason')}")
    for e in entries:
        print(f"{e['abbreviation']}: {count[e['key']][0]} points, {count[e['key']][1]} without a point")
    if "added:MEDX" in count:
        print(f"MEDX = MED (bit for bit): {same}/{len(clicks)}")

    # answers that must be refused
    import lrp_layers
    import lrp_profile
    cap = clicks[0]
    cam, u, v = lrp_profile.camera(cap)
    click = picking_methods.Click(cap, cam, u, v, lrp_layers.table_for_capture(picker, cam, u, v), EPS)
    side = np.cross(click.r, [0, 0, 1.0])
    bad = {"None": None, "no reason": dict(no_point=""), "negative depth": click.point_at_depth(-1), "NaN": click.point_at_depth(math.nan),
           "point off the ray": dict(xyz=click.C + 3 * click.r + 0.05 * side), "two coordinates": dict(xyz=[1, 2])}
    for name, answer in bad.items():
        try:
            picking_methods.checked(click, answer, "added:TEST", cap, cam)
            check(False, "accepted a wrong answer: " + name)
        except ValueError:
            pass
    good = picking_methods.checked(click, dict(xyz=click.C + 3 * click.r), "added:TEST", cap, cam)
    check(abs(good["depth"] - 3) < 1e-12, "xyz on the ray")
    print("wrong answers refused:", len(bad))
    print("FAILED" if failed else "OK", failed or "")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
