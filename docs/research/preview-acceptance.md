# Preview transition acceptance, v1

## What was accepted

On 2026-09-12 the unheld shared-clock preview was watched and listened to on a
Pixel 7, on the Music acceptance project, and accepted for v1.

This is **human acceptance of the demonstrated behaviour** and an **explicit v1
exception to the strict 60 ms transition gate**. It is not an automated gate
pass, and it does not extend to anything that was not watched.

## The behaviour that was accepted

Measured on the same build, over the runs that preceded the decision.

| | |
| --- | --- |
| Steady 1x playback | p50 33.2 ms, p95 33.3 ms, no missed deadlines |
| Seam at 10.0 s | 119–168 ms with no new picture |
| Seam at 13.0 s | 119–157 ms with no new picture |
| Picture lag after a seam | 68–76 ms, recovering within a few frames |
| Startup | one instant ~83 ms behind, cause `not-delivered` |
| Audio | continuous across both seams; no gap, no doubling |
| Rendering parity | passes — worst background level error 1 of 255, worst bar position 3.5 rows of 960 |

The picture stalls briefly at each clip change and runs slightly behind for the
first tenth of a second. The audio does not stop.

## What this exception does **not** cover

- **Steady playback.** The existing requirement stands unchanged. The exception
  is for transitions — startup and clip seams — and nothing else.
- **Automated gates.** The submission gate still fails at 67–82 ms and the
  cadence check still reports `fail` on the marker clip. Those numbers are not
  renamed. A run that reports `invalid` measured nothing and is never a pass.
- **Regressions.** Acceptance is of the behaviour measured here. A change that
  makes transitions worse is a regression against this record, not a
  continuation of it.
- **Checks nobody performed.** The decision was made by watching playback. It
  says nothing about export, supersession, resource bounds or anything else in
  the release checklist.

## Follow-ups this leaves open

- The seam gap itself: 119–168 ms in which Media3's renderer produces nothing,
  with `videoPrewarmingEnabled` on and both clips in an identical format. Both
  hold variants were measured and neither is usable — pausing deadlocks, and the
  paused-seek variant prepares but makes continuity worse. Deeper player
  preparation and handoff work is the next scope if transitions are tightened.
- Startup delivery: the first instants want frames the ring does not yet hold.
- Automated scorer coverage. The acceptance project's clips carry no marker
  band, so identity there is unverified and the cadence check reports `invalid`.
  Only the generated marker clip can be scored in pixels today.
- Stricter transition accuracy, if v2 wants it.
