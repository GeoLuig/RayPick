"""Example of an added picking method: Median depth (MED) rewritten with the added-method interface.

It returns the same points as the built-in MED. See ADD_A_PICKING_METHOD.md.
"""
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
