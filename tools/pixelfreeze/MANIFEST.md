# Timeline pixel references

Captured from the isolated diagnostics session with bundled fixture clips. No
personal media, no full-device screenshots: every reference is cropped to the
timeline band so the status bar, the clock and unrelated system pixels cannot
invalidate it.

| | |
| --- | --- |
| APK commit | `cb6dd1e` |
| device | Pixel 7, `35041FDH200554` |
| density | 1080 px / 411 dp = 2.625 |
| orientation | portrait |
| viewport | 1080 × 2400 |
| font scale | 1.0 |
| crop | x 0, y 1650, 1080 × 250 |
| project | 4 clips, two taps of the bundled `Fixtures` control |
| zoom | default (`pxPerSecond` 40) |
| playhead | 0 |
| diagnostics overlay | off (`DIAGNOSTICS = false`) |

## Comparison contract

**Exact pixel equality.** No tolerance and no masks, because the measured null
floor is zero — see below. `pixelcmp.py diff` exits non-zero on any differing
pixel and refuses an empty comparison region, so an absent clip cannot pass.

```
python3 tools/pixelfreeze/pixelcmp.py crop shot.png crop.png 0 1650 1080 250
python3 tools/pixelfreeze/pixelcmp.py diff tools/pixelfreeze/reference-idle.png crop.png
```

## The measured null floor

| control | differing | of | worst channel |
| --- | --- | --- | --- |
| two captures, same process, no interaction | 0 | 270 000 | 0 |
| capture after force-stop, relaunch and re-seed | 0 | 270 000 | 0 |

Static states are byte-identical across processes, so the contract is exact
equality. Nothing in the band proved nondeterministic, so nothing is masked —
in particular the filmstrip and the clip edges, which are exactly what the
refactor can move, are compared in full.

## What is frozen, and what is not

Frozen: `reference-idle.png` (no selection) and `reference-selected.png` (first
clip selected). They differ from each other by 24 737 pixels, so the pair also
demonstrates the comparison is sensitive to the chrome the refactor touches.

**Not frozen: every mid-trim state.** Two capture methods were tried and both
failed, and the failures are recorded here rather than worked around:

- `input motionevent DOWN/MOVE/UP` never reaches the gesture handler. The four
  captures it produced were **pixel-identical to `selected`** — freezing them
  would have given the refactor four copies of a still frame to pass against
  while never rendering a trim at all.
- `input swipe` with a long duration and a concurrent capture *does* reach it,
  but is not repeatable: two identical runs differed in **270 000 of 270 000
  pixels**. The capture instant relative to the interpolated swipe is not
  controllable from the host.

The fix is to freeze the presentation for a **given draft** rather than for a
given finger: a harness control that sets the trim shared value to an exact
`deltaPx` and holds it, captured while held. That is deterministic by
construction, and it is the right reference anyway — the refactor's obligation
is to render identical pixels for an identical draft, and how the draft was
produced is not part of that claim.
