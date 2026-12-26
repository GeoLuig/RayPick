# -*- coding: utf-8 -*-
"""The threshold is called «ε» / «target deviation» in the readable texts written by Python, as in the app (relabel).
Only text for readers (.md files): JSON keys, CSV column names, file names (statistiche_T<value>, confronto_laser_T<value>,
soglie_T.json) and arguments (--T) keep `T`.

Rule (the same as in the app):
- phrases: «project tolerance T» -> «target deviation ε», «Project tolerance» -> «Target deviation», «class of T» -> «class of ε»,
  «tolleranza di progetto T» -> «scarto obiettivo ε»;
- the letter T alone as a symbol -> ε; never inside words or names: AT, Tab, T01, soglie_T.json, `--T`, paths with \\T\\;
- T attached to a number (2.5T) -> 2.5ε.
"""
import re

PHRASES = [("project tolerance T", "target deviation ε"), ("Project tolerance T", "Target deviation ε"),
           ("Project tolerance", "Target deviation"), ("project tolerance", "target deviation"),
           ("class of T", "class of ε"), ("tolleranza di progetto T", "scarto obiettivo ε")]
SYMBOL = re.compile(r"(^|[^A-Za-z0-9_<>/\\.\-`])T(?=$|[^A-Za-z0-9_>(\\`])", re.M)
GLUED = re.compile(r"(\d)T\b")


def eps(text):
    """Readable text with ε in place of the threshold T (see the rule at the top of the module)."""
    if not text:
        return text
    for a, b in PHRASES:
        text = text.replace(a, b)
    text = SYMBOL.sub(lambda m: m.group(1) + "ε", text)
    text = SYMBOL.sub(lambda m: m.group(1) + "ε", text)  # two passes: «T–2.5T», «≤ T T» next to each other
    return GLUED.sub(lambda m: m.group(1) + "ε", text)
