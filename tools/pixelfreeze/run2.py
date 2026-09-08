"""Both golden matrices, in one pass.

The two projects are kept apart by name and by an asserted duration, so a
capture can never silently switch fixtures — the full-source clips cannot
express an outward trim, and counting their zero-delta clamps as that coverage
is exactly the claim this split exists to avoid.
"""
import json
import os

import drive as D

SELECTIONS = [('first', 1), ('middle', 3), ('last', 4)]

FULL_SOURCE = ['selected', 's+20', 's+40', 'e-20', 'e-40',
               'clampSource', 'clampMinimum',
               'zoomIn', 'zoomOut', 'offsetPlayback', 'offsetScrub']

# Focused: the states the full-source project cannot reach, plus the baseline
# they are read against.
PRE_TRIMMED = ['selected', 's+20', 's-20', 'e-20', 'e+20',
               'startToZero', 'endToDuration']

if __name__ == '__main__':
    pass

log = []


def matrix(project, cases, trimmed):
    print(f'\n=== {project} project')
    D.boot(trimmed=trimmed)
    if project == 'fullSource':
        try:
            D.capture_case('fullSource-idle', lambda: (D.deselect(), None)[1], log,
                           project='fullSource', clip_index=None)
        except Exception as e:  # noqa: BLE001
            print('  REJECT idle:', e)
            log.append({'case': 'fullSource-idle', 'kept': False, 'error': str(e)})
    for label, n in SELECTIONS:
        for case in cases:
            name = f'{project}-{label}-{case}'
            cmd = None if case == 'selected' else case
            try:
                D.capture_case(name, D.place(n, cmd), log,
                               project=project, clip_index=n - 1)
            except Exception as e:  # noqa: BLE001
                print(f'  REJECT {name}: {e}')
                log.append({'case': name, 'kept': False, 'error': str(e)})
            with open(os.path.join(D.OUT, 'log.json'), 'w') as f:
                json.dump(log, f, indent=2)


def reversal_outward():
    """A draft that overshoots outward and comes back must equal a direct one.

    On the pre-trimmed project, because this is the case the full-source clips
    cannot express: `s+40` then `s-20` passes through a target the other project
    would refuse.
    """
    print('\n=== reversal into an outward target (pre-trimmed)')
    results = []
    for label, n in SELECTIONS:
        D.base(n); D.apply('s+40'); D.apply('s-20')
        D.settle(); a = D.crops(); ia = D.identity(D.state())
        D.base(n); D.apply('s-20')
        D.settle(); b = D.crops(); ib = D.identity(D.state())
        row = {'case': f'preTrimmed-{label}-reversalOutward', 'kind': 'reversal',
               'identityEqual': ia == ib, 'identity': ia, 'comparisons': []}
        for r in D.REGIONS:
            diff, total, worst = D.P.compare(a[r], b[r])
            row['comparisons'].append({'region': r, 'differing': diff, 'worst': worst})
            print(f'  {label:7} {r:9} differing={diff} of={total} worst={worst}')
        row['kept'] = row['identityEqual'] and all(c['differing'] == 0 for c in row['comparisons'])
        results.append(row)
    log.extend(results)


if __name__ == '__main__':
    matrix('fullSource', FULL_SOURCE, trimmed=False)
    matrix('preTrimmed', PRE_TRIMMED, trimmed=True)
    reversal_outward()

    kept = sum(1 for r in log if r.get('kept'))
    print(f'\n=== {kept} of {len(log)} cases kept')
    with open(os.path.join(D.OUT, 'log.json'), 'w') as f:
        json.dump(log, f, indent=2)
