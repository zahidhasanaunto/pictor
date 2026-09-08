# The pixel freeze

110 golden images of the video timeline, frozen before the renderer was
rewritten, so that a rewrite which changes a pixel has to say so.

## The pieces, and how they fit

| file | what it is |
| --- | --- |
| `golden/` | the references: two regions × 55 states, exact PNGs |
| `MANIFEST.json` | what each reference is, the state it was captured in, and every claim made about the set |
| `verify.py` | compares a directory of captures against `golden/` and checks the positive controls |
| `reverify.py` | re-creates each state **on a device** and hands the result to the same comparison |
| `drive.py` | the device driver: locating controls, placing state, settling, capturing |
| `run2.py` | the acquisition run that produced `golden/` in the first place |
| `pixelcmp.py` | stdlib-only PNG decode, crop and compare |
| `harness.patch` | the diagnostics fixtures and controls needed to reach the 55 states |
| `harness.base` | blob fingerprints of the files the patch was cut against |
| `with-harness.sh` | applies the patch, runs a command, and always takes the patch away |

`verify.py` is the offline half — it needs only PNGs and answers "do these match
the frozen set". `reverify.py` is the device half — it produces the PNGs by
recreating each state from its anchor. Neither regenerates a golden: a reference
that disagrees is a finding.

## Running a gate

The harness is **not** application source. It exists as a patch so that no
build, and no release bundle, can contain it by accident:

```sh
PICTOR_DEVICE=<adb-serial> tools/pixelfreeze/with-harness.sh \
  python3 tools/pixelfreeze/reverify.py 1
```

`with-harness.sh` refuses to start unless the working tree is clean and every
file it touches matches its recorded fingerprint, so a patch cut against a
different revision fails loudly instead of applying in part. It refuses to run
if persisted-session wiring is reachable from the capture screen, because every
gate uses the isolated throwaway session and its bundled fixtures. On success,
failure or interruption it reverses the patch and then verifies the tree came
back — it never resets or checks out, because a destructive cleanup would throw
away whatever else was there and would prove nothing about the harness.

Captures are written to `$PICTOR_CAPTURE_DIR` (default: a temporary directory),
never into the repository.

## When the patch stops applying

It will, the first time someone edits `ReelsEditor.tsx`. That is the intended
behaviour, not a bug: re-cut it against the new revision and update
`harness.base`.

```sh
git apply tools/pixelfreeze/harness.patch     # edit as needed, then
git diff > tools/pixelfreeze/harness.patch
git checkout -- .                             # only after the diff is saved
git hash-object <the three files> > tools/pixelfreeze/harness.base
```

## What the references are references *of*

Two projects, kept apart because one cannot do the other's job.

`fullSource` uses the bundled clips at their full extent, so `sourceIn` is
already 0 and `sourceOut` is already the media duration. Outward trim deltas are
refused as out of bounds and the source clamp collapses to a zero delta. Those
rows are frozen and labelled *already at source boundary*: real states the app
draws, and not evidence about a movable boundary.

`preTrimmed` takes the same media from the middle of its source with headroom on
both sides, and supplies what the other cannot — both edges outward, exact
source zero, exact media duration, and a reversal into an outward target.

`MANIFEST.json` records, per reference, the state it was captured in: project,
duration, selection, playhead and clock, zoom, draft, retained window, presented
frame, and the badge text. The badge is there because it is the field that once
read `0:00.001` while every other number said `0:10.000` — see the
duration-badge section of `docs/research/video-export.md`.
