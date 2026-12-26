"""One table of the picking methods for the Python side: key in the session files -> abbreviation, full name.

The keys never change (old sessions stay readable). The viewer has the same table in viewer/app/method-names.mjs."""
BUILT_IN = [("Nuovo picker", "LRP", "Light-Return Picker"), ("S", "SSV", "SuperSplat Viewer"), ("SE", "SSE", "SuperSplat Editor"),
            ("MedianDepth", "MED", "Median depth"), ("Centres", "GC", "Gaussian centers"), ("AT", "AT", "AutoTriangulate")]
LEGACY = [("MaxContribution", "MAX", "Max-contribution Gaussian")]


def added():
    try:
        import picking_methods
        return [(m["key"], m["abbreviation"], m["name"]) for m in picking_methods.listing(True)]
    except Exception:  # noqa: BLE001  (a broken methods.json must not stop the statistics)
        return []


def rows():
    return BUILT_IN + LEGACY + added()


def short():
    return {k: s for k, s, _ in rows()}


def full():
    return {k: n for k, _, n in rows()}


def label(key):
    return short().get(key) or (key.split(":", 1)[1] if str(key).startswith("added:") else key)
