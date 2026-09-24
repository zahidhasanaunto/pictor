# Composition preview after start trim

## Cause

Timxel's Pixel 7 displayed `Preview unavailable — IllegalArgumentException: null`
after start trimming. The release mapping resolves the stack to
`EditedMediaItem.getPresentationDurationUs` at Media3 1.9.4 line 405:
`checkArgument(clippingConfiguration.endPositionUs <= durationUs)`.

`CompositionSpike.clipItem` supplied `endUs - startUs` to `setDurationUs`, even
though clipping bounds remained absolute source timestamps. For a six-second
source trimmed from 1.191 seconds, the declared duration became 4.809 seconds
while the clipping end remained six seconds. This is rejected by Media3.

## Fix

The composition spec now carries `sourceDurationUs` from clip metadata. Native
passes it unchanged to Media3. Trim and speed remain separate transformations.
For legacy specs without metadata, the explicit source end is used as a known
extent, sufficient for computing the explicitly clipped presentation duration.

## Regression evidence

- Five JVM tests call Media3's actual `getPresentationDurationUs`, covering
  untrimmed, start trim, end trim, both edges, and legacy explicit-end input.
- Restoring the old `end - start` calculation fails three of those five tests;
  restoring the fix passes. All 117 native tests pass.
- Three bridge tests preserve the original duration across trim and speeds
  0.5x, 1x, and 2x. All 532 adapter tests pass.
- API check, adapter typecheck and targeted ESLint pass.

## Device acceptance

Pixel 7, API 36, minified Timxel release built against the local fix. The
`reel-trim-source-duration` scenario passes through the real gallery route using
generated media: start trim 6.000 → 4.809 seconds, Undo/Redo, playback, and adding
two more clips while retaining the trimmed first clip. No preview error after
these actions and no PictorSpike errors in logcat. The playing readout advances
0.694 → 1.762 seconds; screenshots independently show the fixture's moving line
advancing (preview-only scaled RGB absolute difference 571260).

The earlier Timxel scenario checked trim values but missed the preview failure;
it must not count as acceptance. Updated assertions now reject that error after
trim and history actions and require playback progression after trimming.

An additional both-edge run trims 4.824 → 3.855 seconds and restores/reapplies
that end trim with Undo/Redo without an error. Its final immediate seek→Play
check did not start playback (the screen still showed Play at 0.150 seconds).
That run is recorded as failed. Waiting for the seek also failed. A read-only
native-state probe measured `attached=true`, `playbackState=3` (ready),
`intentPlaying=true`, `releasePending=true`, `epochTargetUs=0`, and
`presentedUs=null`: the gate had no frame record on which to release playback.

## Duplicate-seek readiness

`seek()` unconditionally cleared FrameClock, even for the final scrub callback
repeating the same position. Media3 can no-op such a seek and emit no additional
frame. Native now preserves the frame/pending metadata when the requested
millisecond already equals the player's position in READY or BUFFERING. It
still pauses and arms readiness; changed positions, IDLE, and ENDED retain the
normal seek path. Six more JVM tests cover those distinctions (123 native tests
pass).

The same both-edge device scenario now passes on the rebuilt release:
4.810 → 3.829 seconds, Undo/Redo, seek, Play. Native reports `playing=true`,
`releasePending=false`, `presentedUs=344333`, `readinessTimeouts=0`, `holdMs=7`.
The readout advances 1.304 → 2.340 seconds and preview-only screenshot RGB
difference is 453180. An independent cold run with **no settling delay** between
scrub and Play also passes (`reel-trim-both-immediate-fixed`): native
`playing=true`, `presentedUs=310000`, zero readiness timeouts, hold 16 ms;
readout 1.283 → 2.341 seconds. Generated fixtures were removed after every run.
