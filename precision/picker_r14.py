"""R14 correction stage. Inputs and output are GS-only, on the click ray.

previous is the R13 result: depth and changed (explicit correction flag).
context/branch are archived geometric and optical features, not labels.
"""
from groups import prepare
from mechanisms_c import propose

def pick(a, context, branch, previous):
    result = propose(a, context, branch, previous, prepare(a, branch))
    result['xyz'] = (a['C'] + result['depth'] * a['r']).tolist()
    return result
