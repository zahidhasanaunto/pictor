"""Photograph every frozen state again and compare against the committed goldens.

Independently recreated: a cold process, the fixtures re-seeded from the rail,
and each state rebuilt from its anchor through the accessible list. Nothing is
re-read from the acquisition run — the point is that the same renderer, asked
the same question a second and a third time, gives the same pixels.

Stops on the first mismatch. A golden that disagrees is a finding, and
regenerating it on the spot would erase the finding and keep the disagreement.
"""
import json
import os
import subprocess
import sys

import drive as D
from run2 import FULL_SOURCE, PRE_TRIMMED, SELECTIONS

GOLD = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'golden')
PASS = int(sys.argv[1]) if len(sys.argv) > 1 else 1
ONLY = sys.argv[2:] if len(sys.argv) > 2 else None

PLAN = [('fullSource', 'idle', None, None)]
for project, cases in (('fullSource', FULL_SOURCE), ('preTrimmed', PRE_TRIMMED)):
    for label, n in SELECTIONS:
        for case in cases:
            PLAN.append((project, f'{label}-{case}', n, None if case == 'selected' else case))

manifest = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'MANIFEST.json')))
frozen = {r['case'] for r in manifest['references']}

checked, failures, booted = 0, [], None
for project, suffix, n, cmd in PLAN:
    name = f'{project}-{suffix}'
    if name not in frozen:
        continue
    if ONLY and name not in ONLY:
        continue
    if booted != project:
        D.boot(trimmed=(project == 'preTrimmed'))
        booted = project
    if n is None:
        D.deselect()
        applied = None
    else:
        applied = D.place(n, cmd)()
    D.settle()
    imgs = D.crops()
    s = D.state()
    problems = D.confirm(s, project, None if n is None else n - 1, applied)
    for region, img in imgs.items():
        gold = D.P.read_png(os.path.join(GOLD, f'{name}-{region}.png'))
        differing, total, worst = D.P.compare(gold, img)
        checked += 1
        if differing:
            problems.append(f'{region}: {differing} of {total} differ, worst {worst}')
    if problems:
        failures.append({'case': name, 'problems': problems})
        print(f'  MISMATCH {name}: {problems}')
        print(f'\nstopping on the first disagreement after {checked} comparisons')
        break
    print(f'  ok {name}')

print(f'\npass {PASS}: {checked} comparisons, {len(failures)} mismatches')
json.dump({'pass': PASS, 'compared': checked, 'failures': failures},
          open(os.path.join(D.OUT, f'reverify-{PASS}.json'), 'w'), indent=2)
sys.exit(1 if failures else 0)
