"""Three controls that name the layer which retains memory across a lifecycle.

Each control runs in its own fresh process, and its six mount/unmount cycles run
inside that one process. Retention from an earlier configuration must not
elevate the next one's baseline, and a shared process is exactly how that would
happen.

    PICTOR_DEVICE=<serial> python3 tools/memgate/memgate.py [empty|fixed|rebuild]

Run under `with-mem-harness.sh`, never alongside the pixel harness.
"""
import json
import os
import re
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'pixelfreeze'))

DEV = os.environ.get('PICTOR_DEVICE', '')
PKG = 'dev.pictor.example'
OUT = os.environ.get('PICTOR_MEMGATE_DIR', '/tmp/pictor-memgate')
os.makedirs(OUT, exist_ok=True)

CONTROLS = {}


def sh(*args):
    """adb, decoding leniently.

    logcat carries whatever any process on the device wrote, and some of it is
    not valid UTF-8. Strict decoding turns one stray byte in half a megabyte of
    unrelated log into a crash that reads like a device failure — it killed a
    control run at position 576498.
    """
    if not DEV:
        raise RuntimeError('set PICTOR_DEVICE')
    return subprocess.run(['adb', '-s', DEV, *args], capture_output=True,
                          text=True, errors='replace')


def tap(x, y, wait=0.8):
    sh('shell', 'input', 'tap', str(x), str(y))
    time.sleep(wait)


def foreground():
    out = sh('shell', 'dumpsys', 'window').stdout
    return PKG in out.split('mCurrentFocus')[1][:120]


def scan():
    if not foreground():
        raise RuntimeError('another app is in the foreground')
    sh('shell', 'uiautomator', 'dump', '/sdcard/_mg.xml')
    xml = sh('shell', 'cat', '/sdcard/_mg.xml').stdout
    sh('shell', 'rm', '-f', '/sdcard/_mg.xml')
    found = {}
    for m in re.finditer(r'content-desc="([^"]*)"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', xml):
        label = m.group(1).replace('&lt;', '<').replace('&gt;', '>').replace('&amp;', '&')
        if label:
            x1, y1, x2, y2 = (int(m.group(i)) for i in range(2, 6))
            found.setdefault(label, ((x1 + x2) // 2, (y1 + y2) // 2))
    CONTROLS.clear()
    CONTROLS.update(found)
    return found


def press(label, wait=0.8):
    for _ in range(6):
        if label in CONTROLS:
            tap(*CONTROLS[label], wait)
            return
        found = scan()
        if found and label not in found:
            time.sleep(0.6)
    raise RuntimeError(f'no control {label!r}; visible: {sorted(CONTROLS)}')


def meminfo():
    out = sh('shell', 'dumpsys', 'meminfo', PKG).stdout
    got = {}
    for line in out.splitlines():
        for key, name in (('Native Heap', 'native'), ('Java Heap', 'java'),
                          ('Graphics', 'graphics'), ('GL mtrack', 'gl'),
                          ('EGL mtrack', 'egl'), ('TOTAL PSS', 'total'),
                          ('Unknown', 'unknown')):
            if line.strip().startswith(key):
                nums = [p for p in line.split() if p.replace(',', '').isdigit()]
                if nums:
                    got.setdefault(name, int(nums[0].replace(',', '')))
    return got


def pid():
    out = sh('shell', 'pidof', PKG).stdout.strip()
    return out.split()[0] if out else None


SEQ = [-1]
HOST = [None]


def dump():
    """Press the probe and read the acknowledgement this press produced.

    The buffer is cleared first. Reading a fixed tail was fine in isolation and
    failed inside a real run: `dumpsys meminfo` on a half-gigabyte process and
    the platform's own chatter push a line out of the window between the press
    and the read, which looks exactly like a probe that never fired. Clearing
    makes the next line the only line, and the host and sequence checks still
    reject anything stale.
    """
    for _ in range(4):
        sh('logcat', '-c')
        press('mg-dump', 0.6)
        for _ in range(10):
            lines = [l for l in sh('logcat', '-d').stdout.splitlines()
                     if 'MGSTATE ' in l]
            for line in reversed(lines):
                event = json.loads(line.split('MGSTATE ', 1)[1])
                if HOST[0] is not None and event.get('host') != HOST[0]:
                    continue
                if event.get('seq', -1) <= SEQ[0]:
                    continue
                SEQ[0] = event['seq']
                return event
            time.sleep(0.3)
    raise RuntimeError('the memory gate never reported its state')


def open_gate():
    sh('shell', 'am', 'force-stop', PKG)
    subprocess.run(['adb', '-s', DEV, 'shell', 'monkey', '-p', PKG,
                    '-c', 'android.intent.category.LAUNCHER', '1'], capture_output=True)
    time.sleep(7)
    scan()
    target = next((k for k in CONTROLS if k.startswith('Memory Gate')), None)
    if target is None:
        raise RuntimeError(f'no Memory Gate entry; menu: {sorted(CONTROLS)}')
    tap(*CONTROLS[target], 8)
    # The first launch after an install is slow, and a probe pressed before the
    # screen is up produces no line at all.
    time.sleep(4)
    scan()


def traverse():
    """Interact with the mounted editor using only ordinary app controls.

    The pixel harness is deliberately absent — its patch must never be applied
    at the same time as this one — so the traversal is a real selection through
    the accessible clip list rather than an injected command.
    """
    scan()
    if 'Clips' in CONTROLS:
        press('Clips', 2.5)
        rows = scan()
        row = next((rows[k] for k in rows if k.startswith('Clip ')), None)
        if row:
            tap(*row, 2.0)
        # Closed until it is closed. A single tap can land mid re-layout, and a
        # modal left open sits over the probe — which reads as "the gate never
        # reported its state" and aborts the leg three cycles in.
        for _ in range(8):
            found = scan()
            if 'Close clip list' not in found:
                break
            tap(*found['Close clip list'], 1.5)
        else:
            raise RuntimeError('the clip list would not close')
    time.sleep(3)


def run(control):
    open_gate()
    HOST[0] = None
    SEQ[0] = -1
    first = dump()
    HOST[0] = first['host']
    start_pid = pid()
    press(f'mg-{control}', 3)
    time.sleep(3)

    rows = []
    for cycle in range(1, 7):
        if control == 'rebuild' and cycle > 1:
            press('mg-replace', 3)
            time.sleep(3)

        pre = meminfo()
        before = dump()

        press('mg-toggle', 6)          # mount the editor
        time.sleep(8)
        mounted_mem = meminfo()
        mounted = dump()

        traverse()
        post = meminfo()
        traversed = dump()

        press('mg-toggle', 4)          # unmount the editor
        time.sleep(10)
        at10 = meminfo()
        time.sleep(20)
        at30 = meminfo()
        after = dump()

        rows.append({
            'cycle': cycle,
            'sameProcess': pid() == start_pid,
            'identity': {
                'providerId': after['providerId'],
                'storeId': after['storeId'],
                'projectId': after['projectId'],
                'clips': after['clips'],
                'canUndo': after['canUndo'],
                'canRedo': after['canRedo'],
                'editorMountGeneration': mounted['editorMountGeneration'],
            },
            'levels': {
                'preMount': {k: before[k] for k in ('strips', 'tiles', 'decodes')},
                'traversed': {k: traversed[k] for k in ('strips', 'tiles', 'decodes')},
                'afterUnmount': {k: after[k] for k in ('strips', 'tiles', 'decodes')},
            },
            'generations': after['generations'],
            'memoryKb': {
                'preMount': pre, 'mounted': mounted_mem, 'postTraversal': post,
                'unmounted10s': at10, 'unmounted30s': at30,
            },
        })
        r = rows[-1]
        print(f'  cycle {cycle}: store={r["identity"]["storeId"]} '
              f'project={r["identity"]["projectId"]} clips={r["identity"]["clips"]} '
              f'undo={r["identity"]["canUndo"]} mountGen={r["identity"]["editorMountGeneration"]}')
        print(f'    levels pre={r["levels"]["preMount"]} '
              f'traversed={r["levels"]["traversed"]} after={r["levels"]["afterUnmount"]}')
        print(f'    total kB pre={pre.get("total")} mounted={mounted_mem.get("total")} '
              f'post={post.get("total")} u10={at10.get("total")} u30={at30.get("total")}')
        print(f'    native kB pre={pre.get("native")} u30={at30.get("native")} '
              f'pid={"same" if r["sameProcess"] else "CHANGED"}')

    a = rows[0]['memoryKb']['unmounted30s']
    z = rows[-1]['memoryKb']['unmounted30s']
    summary = {
        'control': control,
        'totalGrowthKb': z.get('total', 0) - a.get('total', 0),
        'nativeGrowthKb': z.get('native', 0) - a.get('native', 0),
        'perCycleTotalKb': (z.get('total', 0) - a.get('total', 0)) / 5,
        'storeHeld': len({r['identity']['storeId'] for r in rows}) == 1,
        'projectHeld': len({r['identity']['projectId'] for r in rows}) == 1,
        'levelsReturnToZero': all(
            all(v == 0 for v in r['levels']['afterUnmount'].values()) for r in rows),
        'rows': rows,
    }
    print(f"\n{control}: total {a.get('total')} -> {z.get('total')} kB "
          f"({summary['totalGrowthKb']:+d} kB, {summary['perCycleTotalKb']:+.0f}/cycle)  "
          f"native {summary['nativeGrowthKb']:+d} kB")
    print(f"  same store across cycles: {summary['storeHeld']}   "
          f"same project: {summary['projectHeld']}   "
          f"levels return to zero: {summary['levelsReturnToZero']}")
    with open(os.path.join(OUT, f'memgate-{control}.json'), 'w') as f:
        json.dump(summary, f, indent=2)
    return summary


if __name__ == '__main__':
    which = sys.argv[1] if len(sys.argv) > 1 else 'empty'
    print(f'=== control: {which}')
    run(which)
