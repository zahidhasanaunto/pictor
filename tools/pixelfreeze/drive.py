"""Drive the golden capture matrix on the device.

Nothing here decides what the timeline should look like. It places a state,
proves the screen has stopped changing, photographs it, rebuilds the same state
from its anchor and photographs it again, and keeps the result only if every
capture agrees exactly and the recorded state never moved during acquisition.
"""
import json
import os
import re
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import pixelcmp as P  # noqa: E402

DEV = os.environ.get('PICTOR_DEVICE', '')
HERE = os.path.dirname(os.path.abspath(__file__))
# Scratch, never the repo: a gate must leave the tree byte-identical.
OUT = os.environ.get('PICTOR_CAPTURE_DIR', os.path.join(tempfile.gettempdir(), 'pictor-capture'))
os.makedirs(OUT, exist_ok=True)

# The two comparison regions, in device pixels. The preview is the video rect
# itself; the timeline is the ruler and the track together.
REGIONS = {
    'preview': (184, 160, 712, 1264),
    'timeline': (0, 1560, 1080, 290),
}

# Every control is located by its accessibility label, never by a remembered
# coordinate. Two hours went into an invisible control surface whose taps were
# taken by the track's gesture detector above and the rail below; the rail is
# what is reachable, and uiautomator says exactly where each item is.
CONTROLS = {}

def sh(*args, **kw):
    if not DEV:
        raise RuntimeError('set PICTOR_DEVICE to the adb serial of the test device')
    return subprocess.run(['adb', '-s', DEV, *args], capture_output=True, text=True, **kw)


def tap(x, y, wait=0.8):
    sh('shell', 'input', 'tap', str(x), str(y))
    time.sleep(wait)


def scan():
    """Read every labelled control's centre from the accessibility tree.

    Refuses outright if something else owns the screen. TalkBack's training
    activity came to the front mid-run and every dump returned an empty tree,
    which reads exactly like a Pictor screen with no controls on it — the run
    rejected four cases before the cause was visible.
    """
    if not foreground():
        raise RuntimeError('another app is in the foreground; refusing to read the tree')
    sh('shell', 'uiautomator', 'dump', '/sdcard/_px.xml')
    xml = sh('shell', 'cat', '/sdcard/_px.xml').stdout
    sh('shell', 'rm', '-f', '/sdcard/_px.xml')
    found = {}
    for m in re.finditer(r'content-desc="([^"]*)"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', xml):
        label = m.group(1).replace('&lt;', '<').replace('&gt;', '>').replace('&amp;', '&')
        x1, y1, x2, y2 = (int(m.group(i)) for i in range(2, 6))
        if label:
            found.setdefault(label, ((x1 + x2) // 2, (y1 + y2) // 2))
    CONTROLS.clear()
    CONTROLS.update(found)
    return found


def await_control(predicate, tries=8, why=''):
    """Rescan until the tree contains what the next step needs.

    The clip list slides in, and a dump taken during the animation returns a
    tree without its rows. That reads exactly like a list that never opened, so
    it is retried rather than trusted once.
    """
    for _ in range(tries):
        found = scan()
        hit = predicate(found)
        if hit is not None:
            return hit
        time.sleep(0.8)
    raise RuntimeError(f'never saw {why}; visible: {sorted(CONTROLS)}')


def press(label, wait=0.8, rescan=True):
    """Tap a control by its label, refusing rather than guessing if it is gone.

    A dump that comes back empty is a failed dump, not a screen with no
    controls on it — uiautomator returns nothing while the tree is busy. It is
    retried, and only a tree that is genuinely populated and genuinely lacks the
    control is treated as an error.
    """
    for attempt in range(6):
        if label in CONTROLS:
            x, y = CONTROLS[label]
            tap(x, y, wait)
            return
        if not rescan:
            break
        found = scan()
        if found and label not in found:
            # A populated tree that really does not have it: one more look in
            # case something is still animating, then give up.
            if attempt >= 2:
                break
        time.sleep(0.6)
    raise RuntimeError(f'no control labelled {label!r}; visible: {sorted(CONTROLS)}')


def foreground():
    return 'dev.pictor.example' in sh('shell', 'dumpsys', 'window').stdout.split('mCurrentFocus')[1][:120]


def screencap(path):
    if not foreground():
        raise RuntimeError('Pictor is not in the foreground; refusing to capture')
    raw = subprocess.run(['adb', '-s', DEV, 'exec-out', 'screencap', '-p'], capture_output=True)
    if len(raw.stdout) < 10000:
        raise RuntimeError('screencap returned nothing usable')
    with open(path, 'wb') as f:
        f.write(raw.stdout)


_SEQ = [0]


def crops():
    """Capture once and cut both regions. Returns {region: decoded image}."""
    _SEQ[0] += 1
    full = os.path.join(OUT, f'_full-{os.getpid()}-{_SEQ[0]}.png')
    screencap(full)
    img = P.read_png(full)
    os.remove(full)
    return {name: P.crop(img, box) for name, box in REGIONS.items()}


def same(a, b):
    """Exact equality. No tolerance, no mask."""
    diff, total, worst = P.compare(a, b)
    return diff == 0, diff, worst


DUMP, PREV, NEXT, APPLY, CLEAR = '\u00b7d', '\u00b7<', '\u00b7>', '\u00b7!', '\u00b7x'


# The process the acknowledgements must come from, and the highest sequence
# already consumed. Widening the log tail fixed omission and introduced a
# stale-match risk in its place, so no line is ever believed twice: a run id
# rejects a previous process, and a strictly increasing sequence rejects a
# previous press. "The button fired" can no longer be inferred from a line that
# predates the press.
RUN = [None]
SEQ = [-1]


def _events(kind, tail=4000):
    """Harness lines of one kind, newest last, parsed."""
    out = []
    for line in sh('logcat', '-d', '-t', str(tail)).stdout.splitlines():
        marker = f'PX{kind} '
        if marker not in line:
            continue
        try:
            out.append(json.loads(line.split(marker, 1)[1]))
        except ValueError:
            continue
    return out


def expect(kind, tries=10, wait=0.3):
    """The next acknowledgement of this kind from this run, or nothing."""
    for _ in range(tries):
        for event in reversed(_events(kind)):
            if RUN[0] is not None and event.get('run') != RUN[0]:
                continue
            if event.get('seq', -1) <= SEQ[0]:
                continue
            SEQ[0] = event['seq']
            return event
        time.sleep(wait)
    return None


def state():
    """Ask the harness what it is showing, and read the tagged answer back."""
    for _ in range(4):
        press(DUMP, 0.6)
        got = expect('STATE')
        if got is not None:
            return got
    raise RuntimeError('the harness never reported its state')


IDENTITY = ('frameUs', 'frameWindow', 'clockUs', 'headUs', 'sel', 'selIndex',
            'gen', 'strips', 'tiles', 'decodes', 'zoom', 'draft', 'clips',
            'durationUs', 'project', 'modalOpen', 'strip', 'badge', 'handles',
            'follow')


DURATIONS = {'fullSource': 32_000_000, 'preTrimmed': 18_000_000}

# The committed badge each clip must read when nothing is drafted, named here
# rather than read back from the app. The badge is the field that was wrong
# while every other number was right, so a capture is not allowed to define its
# own expectation for it: the fixtures declare their durations, and these are
# what those durations spell.
COMMITTED_BADGE = {
    'fullSource': ['0:10.000', '0:06.000', '0:10.000', '0:06.000'],
    'preTrimmed': ['0:06.000', '0:03.000', '0:06.000', '0:03.000'],
}


def confirm(s, project, clip_index, applied):
    """The state dump is the authority, not the tap that caused it.

    A tap can land on the wrong row, a modal can stay open over the editor, an
    injection can be refused, and every one of those looks like success from the
    outside. Each was met on the device. So the post-action dump has to agree
    about the project, the selection, the playhead, the exact draft, the
    retained window and the modal before a capture counts — and a disagreement
    invalidates the case rather than being retried over its own files.
    """
    problems = []
    if s.get('project') != project:
        problems.append(f'project is {s.get("project")!r}, wanted {project!r}')
    if s.get('durationUs') != DURATIONS[project]:
        problems.append(f'duration {s.get("durationUs")} is not {DURATIONS[project]}')
    if s.get('clips') != 4:
        problems.append(f'{s.get("clips")} clips, wanted 4')
    if s.get('modalOpen'):
        problems.append('the clip list is still open')
    if s.get('refusal') is not None:
        problems.append(f'something was refused: {s["refusal"]}')
    if clip_index is None:
        if s.get('selIndex') != -1:
            problems.append(f'expected no selection, got index {s.get("selIndex")}')
    else:
        if s.get('selIndex') != clip_index:
            problems.append(f'selection is index {s.get("selIndex")}, wanted {clip_index}')
        if not s.get('sel'):
            problems.append('no selected clip id')
    if s.get('clockUs') is None or s.get('headUs') is None:
        problems.append('no playhead reading')
    if s.get('gen') is None:
        problems.append('no retained-window generation')
    # The badge, explicitly. A case whose state manifest does not name it is
    # rejected rather than frozen — a reference is only as trustworthy as the
    # fields it records, and this is the field that lied.
    badge = s.get('badge')
    if clip_index is not None and not badge:
        problems.append('the state names no badge text')

    draft = s.get('draft')
    # Zoom and playhead commands set no draft, so "a draft is expected" follows
    # from what the harness actually accepted rather than from the fact that
    # something was applied.
    wanted = applied.get('edge') if applied else None
    if wanted is None:
        if draft is not None:
            problems.append(f'expected no draft, got {draft}')
        elif clip_index is not None:
            # Inactive badge states must read the committed text, and must say
            # so. This is the exact defect the freeze was rebuilt for.
            expected = COMMITTED_BADGE[project][clip_index]
            if badge != expected:
                problems.append(
                    f'badge reads {badge!r} with no draft active; the committed '
                    f'duration is {expected!r}')
    elif draft is None:
        problems.append(f'{applied["name"]} was accepted but left no draft')
    elif draft['edge'] != applied['edge'] or draft['deltaPx'] != applied['deltaPx']:
        problems.append(
            f'draft is {draft["edge"]} {draft["deltaPx"]}, the harness '
            f'accepted {applied["edge"]} {applied["deltaPx"]}')
    return problems


# `gen` counts committed windows over the process's life — a total, like the
# frame count, not a description of what is retained now. Requiring it to be
# equal across a recreation rejected every zoom case: re-zooming commits a
# window again, so the counter advances even when the picture is identical
# (measured: gen 8 -> 10 with all four regions at zero differing). It is still
# recorded, and still required not to go backwards; what describes the retained
# window is the levels — strips, tiles and decodes — and those must match
# exactly.
MONOTONIC = ('gen',)


def identity(s):
    return {k: s.get(k) for k in IDENTITY if k not in MONOTONIC}


def counters(s):
    return {k: s.get(k) for k in MONOTONIC}


def settle(tries=10):
    """Wait until two consecutive photographs and two readings all agree."""
    prev = None
    for _ in range(tries):
        s_before = state()
        before = identity(s_before)
        a = crops()
        time.sleep(0.5)
        b = crops()
        s_after = state()
        after = identity(s_after)
        ok = before == after and all(same(a[r], b[r])[0] for r in REGIONS)
        if ok:
            return before
        prev = (before, after)
        time.sleep(0.6)
    raise RuntimeError(f'never settled; last readings {prev}')


def capture_case(name, place, log, project=None, clip_index=None, draft=None):
    """The three-capture protocol for one state.

    `place` rebuilds the state from its anchor and is called twice: once for the
    first pair, once for the recreation. A case is kept only if all three
    photographs are identical in both regions and the recorded identity never
    moved.
    """
    applied = place()
    settled = settle()
    a = crops()
    s_a = state()
    ident_a = identity(s_a)
    counts = [counters(s_a)]
    b = crops()
    s_b = state()
    ident_b = identity(s_b)
    counts.append(counters(s_b))
    problems = []
    if project is not None:
        problems += confirm(s_a, project, clip_index, applied)
        problems += confirm(s_b, project, clip_index, applied)

    rows = []
    for r in REGIONS:
        eq, diff, worst = same(a[r], b[r])
        rows.append((r, 'pair', eq, diff, worst))

    # Recreate from the anchor and photograph again.
    applied_again = place()
    settle()
    c = crops()
    s_c = state()
    ident_c = identity(s_c)
    counts.append(counters(s_c))
    if project is not None:
        problems += confirm(s_c, project, clip_index, applied_again)
    for r in REGIONS:
        eq, diff, worst = same(a[r], c[r])
        rows.append((r, 'recreated', eq, diff, worst))

    stable = ident_a == ident_b == ident_c == settled
    for k in MONOTONIC:
        seen = [c[k] for c in counts]
        if any(b < a for a, b in zip(seen, seen[1:])):
            problems.append(f'{k} went backwards: {seen}')
    kept = stable and not problems and all(row[2] for row in rows)
    log.append({
        'case': name, 'kept': kept, 'stable': stable,
        'project': project,
        'confirmationProblems': problems,
        'identity': ident_a,
        'counters': counts,
        'identityDrift': None if stable else [settled, ident_a, ident_b, ident_c],
        'comparisons': [{'region': r, 'kind': k, 'equal': e, 'differing': d, 'worst': w}
                        for r, k, e, d, w in rows],
    })
    if kept:
        for r in REGIONS:
            P.write_png(os.path.join(OUT, f'{name}-{r}.png'), a[r])
    print(f'  {"KEPT " if kept else "REJECT"} {name:34} ' +
          ' '.join(f'{r}/{k}={d}' for r, k, _, d, _ in rows) +
          (f'  problems={problems}' if problems else ''))
    return kept, a


def boot(trimmed=False):
    """Fresh process, isolated throwaway session, four bundled fixture clips.

    `trimmed` picks the pre-trimmed project, whose clips keep headroom on both
    sides. The duration is checked against the expected one, so a run can never
    quietly photograph the wrong fixtures.
    """
    sh('shell', 'am', 'force-stop', 'dev.pictor.example')
    subprocess.run(['adb', '-s', DEV, 'shell', 'monkey', '-p', 'dev.pictor.example',
                    '-c', 'android.intent.category.LAUNCHER', '1'], capture_output=True)
    time.sleep(7)
    tap(539, 798, 8)     # Reels Editor (empty state) — never a persisted session
    scan()
    RUN[0] = None
    SEQ[0] = -1
    button = 'Fixtures*' if trimmed else 'Fixtures'
    press(button, 3)
    press(button, 7)
    # Adopt this process's run id from its first acknowledgement, so every later
    # line from an earlier process is rejected outright.
    press(DUMP, 0.6)
    for probe in reversed(_events('STATE')):
        RUN[0] = probe['run']
        SEQ[0] = probe['seq']
        break
    if RUN[0] is None:
        raise RuntimeError('the harness never identified its process')
    learn_commands()
    s = state()
    if s['clips'] != 4:
        raise RuntimeError(f'expected 4 fixture clips, got {s["clips"]}')
    want = 18_000_000 if trimmed else 32_000_000
    if s['durationUs'] != want:
        raise RuntimeError(
            f'wrong fixture project: duration {s["durationUs"]} not {want}. '
            'A capture must never silently switch fixtures.')
    return s


def select(n):
    """Select clip n through the accessible list, by label rather than by row.

    The list reflows: the selected clip's card opens its trim controls, so a
    remembered y hits a different clip's header. That failure is silent — the
    editor simply stays where it was — and it is what put four identical
    photographs into an earlier attempt at this freeze.
    """
    scan()
    if 'Done' in CONTROLS:
        press('Done', 2.0)
        scan()
    await_control(lambda f: f.get('Clips'), why='the Clips control')
    press('Clips', 2)
    x, y = await_control(
        lambda f: next((f[k] for k in f if k.startswith(f'Clip {n} of')), None),
        why=f'a row for clip {n}')
    tap(x, y, 2.0)
    # Closed until it is closed. A single tap sometimes lands mid re-layout —
    # the row that was just selected expands its trim controls — and a modal
    # left open makes every later rail tap land on a list row instead, which
    # mutates the project silently.
    for _ in range(8):
        found = scan()
        if 'Close clip list' not in found:
            break
        tap(*found['Close clip list'], 1.5)
    else:
        raise RuntimeError('the clip list would not close')
    got = state()
    if got['selIndex'] != n - 1:
        raise RuntimeError(f'asked for clip {n}, selection landed on index {got["selIndex"]}')
    if got.get('modalOpen'):
        raise RuntimeError('the clip list reports itself open after closing')
    scan()


def deselect():
    scan()
    if 'Done' in CONTROLS:
        press('Done', 3)
        scan()


def arm(name):
    """Step the armed command until an acknowledgement from *this* press says so.

    The armed name is never read from a line that predates the press, so a
    button that did not fire cannot be mistaken for one that did — which is
    exactly how a shrunken log window failed silently before.
    """
    want = COMMANDS.index(name)
    # One press to learn where the cycle is from a *fresh* acknowledgement —
    # never from a line that predates it — then exactly as many more as the
    # known order requires. Checking after every press instead cost a full
    # seventeen-step lap whenever the command was already armed, which was most
    # of the run.
    press(NEXT, 0.7)
    got = expect('ARM')
    if got is None:
        raise RuntimeError(f'the arm button did not acknowledge while seeking {name}')
    steps = (want - got['index']) % len(COMMANDS)
    if steps:
        # Sent as one shell command, and verified once at the end. Reading an
        # acknowledgement after every press cost about a second each and made
        # arming most of the run; the guarantee comes from the final line naming
        # the target, which a dropped tap cannot produce.
        x, y = CONTROLS[NEXT]
        sh('shell', '; '.join(f'input tap {x} {y}' for _ in range(steps)))
        time.sleep(0.5 + 0.15 * steps)
        for _ in range(30):
            events = [e for e in _events('ARM')
                      if e.get('run') == RUN[0] and e.get('seq', -1) > SEQ[0]]
            if events and len(events) >= steps:
                got = events[-1]
                SEQ[0] = got['seq']
                break
            time.sleep(0.3)
        else:
            raise RuntimeError(f'only saw part of the hop while seeking {name}')
    if got['name'] != name:
        raise RuntimeError(
            f'stepped to index {got["index"]} named {got["name"]}, wanted {name}. '
            'The driver and the harness disagree about the command order.')
    return got


# Learned from the harness, never written down twice. A hand-kept copy drifted
# the moment the harness list changed, and the driver stepped confidently to the
# wrong command — the failure looks like a disagreement about order because that
# is exactly what it is.
COMMANDS = []


def learn_commands():
    """Cycle once and record what the harness says is armed at each index."""
    press(NEXT, 0.7)
    first = expect('ARM')
    if first is None:
        raise RuntimeError('the arm button never acknowledged')
    names = {first['index']: first['name']}
    while True:
        press(NEXT, 0.7)
        got = expect('ARM')
        if got is None:
            raise RuntimeError('the arm button stopped acknowledging')
        if got['index'] in names:
            break
        names[got['index']] = got['name']
    COMMANDS[:] = [names[i] for i in sorted(names)]
    return COMMANDS



def apply(name):
    """Arm and fire, and require the acknowledgement to name what ran."""
    arm(name)
    press(APPLY, 1.2)
    got = expect('APPLY')
    if got is None:
        raise RuntimeError(f'{name} was applied but never acknowledged')
    if got['name'] != name:
        raise RuntimeError(f'asked to apply {name}, the harness ran {got["name"]}')
    if got.get('refusal') is not None:
        raise RuntimeError(f'{name} was refused: {got["refusal"]}')
    return got


def base(n):
    """Put the editor on clip n's anchor: selected, no draft, default zoom."""
    select(n)
    apply('reset')


def place(n, cmd=None):
    """Rebuild a state from its anchor, returning what was accepted."""
    def go():
        base(n)
        if cmd is None:
            return None
        return apply(cmd)
    return go
