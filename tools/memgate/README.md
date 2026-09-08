# The memory gate

Three controls that name the layer retaining memory across an editor lifecycle.

## Why it is separate from the pixel freeze

Different question, different patch, different discipline. The pixel harness
places states so they can be photographed; this one keeps a provider mounted
while the editor comes and goes. It produces no golden images, so it needs no
clean-path equivalence — nothing it adds is ever photographed as a reference.

**Never apply both at once.** Two patch systems on one tree is how a partial
application happens, and it already caused one false alarm.

| file | what it is |
| --- | --- |
| `memory.patch` | the `MemoryGate` screen and its menu entry |
| `memory.base` | blob fingerprint of the file the patch was cut against |
| `with-mem-harness.sh` | applies it, runs one command, always reverses it |
| `memgate.py` | the driver: one control, six cycles, one process |

## Running

```sh
PICTOR_DEVICE=<adb-serial> tools/memgate/with-mem-harness.sh \
  python3 -u tools/memgate/memgate.py empty
```

One control per invocation, each in a fresh process. Retention from an earlier
configuration must not elevate the next one's baseline, and a shared process is
exactly how that would happen.

## The controls

**empty** — one empty project, never mutated, zero dispatches. Six editor
mount/unmount cycles beneath a provider that never unmounts.

**fixed** — one 96-clip project, built *directly as data* before the first
cycle and reused unchanged. Same store, same project object, all six cycles.

**rebuild** — a new project per cycle, built directly.

None of them seeds by pressing an add button ninety-six times. That conflates
project size with command and history allocation, which is what the first
attempt at this measurement did and why it could not attribute anything.

## Reading the result

| observation | the layer that retains |
| --- | --- |
| empty grows | editor, provider or player lifecycle |
| empty flat, fixed grows | render and Reanimated lifecycle |
| both flat, rebuild grows | project objects, store history, fixture creation |
| growth tracks clip count only in rebuild | per-clip project or history retention |

`storeHeld` and `projectHeld` in the output confirm the fixed control genuinely
reused one object rather than quietly rebuilding — a control that cannot prove
it held the thing is not a control.

## What `rebuild` cannot avoid

The command set is closed and has no project-replace: `project/patch` carries
size, fps, background, duration policy and meta, never clips. Replacing a
project directly therefore means a new store, and `rebuild` reports a new store
id each cycle. That is the architecture rather than a shortcut, and it is why
the store id is in every dump.
