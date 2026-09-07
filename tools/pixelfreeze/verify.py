#!/usr/bin/env python3
"""Check a set of captures against the committed golden references.

Exact equality, no tolerance and no masks — the same contract the references
were frozen under. A mask is a place to hide a regression, and a tolerance is a
number somebody will raise once and never lower.

    python3 tools/pixelfreeze/verify.py <candidate-dir>

`<candidate-dir>` holds files named exactly as the golden set does. A candidate
that is missing a file fails; so does one that carries a file the golden set
does not name, because a refactor that renames a state has changed the matrix
and that is a reviewable event rather than a passing run.

The positive controls are checked too. Each region has a pair of references that
are *required to differ*, so a comparison that silently reads the wrong bytes —
an empty region, a mask covering everything, a crop landing on black — fails
here rather than passing everything forever.
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import pixelcmp as P  # noqa: E402

ROOT = os.path.dirname(os.path.abspath(__file__))
GOLD = os.path.join(ROOT, 'golden')
MANIFEST = os.path.join(ROOT, 'MANIFEST.json')


def load(path):
    return P.read_png(path)


def main(candidate):
    with open(MANIFEST) as f:
        manifest = json.load(f)

    names = sorted(r['file'] for r in manifest['references'])
    present = sorted(n for n in os.listdir(candidate) if n.endswith('.png'))
    failures = []

    missing = [n for n in names if n not in present]
    extra = [n for n in present if n not in names]
    for n in missing:
        failures.append(f'missing: {n}')
    for n in extra:
        failures.append(f'not in the golden set: {n}')

    checked = 0
    for ref in manifest['references']:
        name = ref['file']
        if name in missing:
            continue
        a = load(os.path.join(GOLD, name))
        b = load(os.path.join(candidate, name))
        if a[:3] != b[:3]:
            failures.append(f'{name}: size {b[:3]} against {a[:3]}')
            continue
        differing, total, worst = P.compare(a, b)
        checked += 1
        if differing:
            failures.append(
                f'{name}: {differing} of {total} pixels differ, worst channel {worst}')

    # The controls: pairs that must NOT match. A comparison that cannot tell two
    # deliberately different pictures apart is not measuring anything.
    for control in manifest['positiveControls']:
        a = load(os.path.join(GOLD, control['a']))
        b = load(os.path.join(GOLD, control['b']))
        differing, total, _ = P.compare(a, b)
        if differing < control['minimumDiffering']:
            failures.append(
                f'positive control for {control["region"]} is dead: '
                f'{control["a"]} and {control["b"]} differ in {differing} pixels, '
                f'expected at least {control["minimumDiffering"]}')

    print(f'{checked} references compared, {len(manifest["positiveControls"])} controls checked')
    for f in failures:
        print(f'  FAIL {f}')
    return 1 if failures else 0


if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    raise SystemExit(main(sys.argv[1]))
