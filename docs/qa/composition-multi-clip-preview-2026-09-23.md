# Trimmed multi-clip preview

## Reproduction and cause

Timxel real gallery route, three generated videos (grey moving marker, SMPTE
bars, moving test pattern), first clip trimmed from 6 s to about 4.81 s.
The original release renders the first clip but holds its last picture through
both subsequent clips. Native position and presented PTS continue advancing:
1.915/1.943333 s, 7.304/7.310 s, 11.203/11.176666 s. No readiness timeout.

CompositionPlayer's metadata listener used `FrameClock.offer`, which stamps the
legacy player's mutable `windowIndex`. CompositionPlayer never updates that
index. Every frame was therefore marked window 0. The compositor correctly
refused it when the scene asked for windows 1 and 2, retaining the last picture.

## Fix

The bridge carries the playlist compiler's exclusive project-time window ends
(including trim/speed). The native callback maps each frame's own project PTS
against these ends and offers it with an explicit window index. The identity
stays with that metadata sample through latching; it is not inferred from a
later playhead or mutable current-clip field. The legacy player/JNI offer seam
is unchanged. The compositor's mismatch guard is preserved.

Nine native regressions cover first/second/third windows, exact seams, final
endpoint, invalid PTS/empty timeline, backwards seeking and a pending frame
retaining its identity despite a global window change. The TypeScript bridge
test checks three compiled ends and independent source durations.

## Device evidence

`test/android-probe/scripts/reel-three-clip-playback.json` in Timxel recreates
the project using exact generated filenames. `analyse-three-clips.py` compares
the preview interior with decoded source frames, not the timeline/readout.
The original run fails for both subsequent clips (RGB errors about 89/111
against their expected fixtures, about 7 against the incorrectly held first
fixture). This prevents a moving clock from passing the regression.

Fixed minified release built and installed with `adb install -r` (no app-data
clear). On Pixel 7/API 36, `reel-three-clips-fixed-2` passes both transitions,
then a backwards scrub to the beginning and both transitions again:

| Sample | Expected fixture | Mean RGB error against that fixture |
| --- | --- | --- |
| clip-one | grey marker | 6.43 |
| clip-two | SMPTE bars | 5.80 |
| clip-three | moving pattern | 14.19 |
| replay-one | grey marker | 2.73 |
| replay-two | SMPTE bars | 5.80 |
| replay-three | moving pattern | 14.30 |

Other-fixture errors are 88–119, outside the acceptance threshold. Native
latched-frame windows are `[0, 1, 2, 0, 1, 2]`, all while playing, with no
readiness timeout or error. Visual inspection also confirms bars and moving
pattern in the preview, not only in the timeline thumbnails.

The preceding fixed-build attempt stopped after Add 2 clips because it could
not find Play; it never reached this playback test and is not counted as
acceptance. The following scenario additionally verifies no add-error alert
and that the picker is closed. The initial attempt's cause is not established.

Checks: 132 native tests, 533 adapter tests, 44 Timxel reel tests; SDK build,
API check, adapter/Timxel typechecks and touched TypeScript lint pass. Three
generated gallery fixtures were removed by exact path after each run. No
personal media selected, no publication. SDK mode remains local; these fixes
are not published.
