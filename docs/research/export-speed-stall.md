# An export of a sped-up clip stalls at 98%

**Status:** diagnosed and fixed. `@pictor-sdk/video-android`.

The cause was not the speed change. A sped-up shard is where it showed,
because that is a run Media3 sometimes leaves without calling its listener —
but what turned that into a ten-minute hang was `ExportGate`'s cancellation,
and it would have done the same to any run that went quiet.

## What happens

A project containing a **speed-changed clip**, a text overlay and an audio item
reaches `Exporting… 98%` and stops. `Transformer` never settles: `ExportGate` is
parked in `CountDownLatch.await` inside `runProject`, so the export ends only
when its own `timeoutSeconds` expires and reports `timeout after Ns`.

The blocked stack, from an instrumentation thread dump on the device (R8 has
renamed `ExportGate` to `dev.pictor.video.g`):

```
java.util.concurrent.CountDownLatch.await
dev.pictor.video.g.Z
dev.pictor.video.g.a0
dev.pictor.video.g.c0
dev.pictor.video.g.T
dev.pictor.video.PictorVideoModule.runProjectInternal
```

## How often

Two of four runs on a Pixel 7 (Android 17, Media3 1.9.4). The other two produced
a correct file — 4.900 s against 10.005 s for the same project unsped, so when
it completes the speed change is in the output.

## What it is not

- **Not the cancel/retry path.** It stalls the same way on a first export with no
  cancellation.
- **Not the host.** Reproduced from Timxel, whose editor is public SDK calls
  only; nothing of the host's sits between the command and the encoder.
- **Not the overlay or the mix alone.** The same project with the speed change
  removed — same caption, same music bed — exports in about thirty seconds, and
  has not stalled in any run. Music-only and bare exports also complete.

So the ingredient is the speed change, in combination with something else: a
speed change on its own has not been tried in isolation, and should be next.

## Reproducing it

`test/android-probe/scripts/reel-export-speed.json` in the Timxel repository,
against a release build with `EXPO_PUBLIC_REEL_EDITOR=1`. It uses generated
fixtures and needs no gallery media.

## Why this is written down rather than fixed

It was found while verifying a host integration, and fixing it means going into
the shard/concat path with a stall that appears about half the time. Recording
the stack and the narrowing is what stops the next person starting from
"exports sometimes hang".


## The diagnosis

The waiting stack said `CountDownLatch.await`. That is the symptom. Reporting
the wait every four seconds with the shard's own counters is what produced the
cause, from one reproduced run:

```
01:13:48  published a shard transformer            ← the retry's shard starts
01:13:52  waitedMs=4000  cancelled=false  inputs=180 emitted=28
01:14:10  cancelJob …_2  transformer=live latch=live   ← the stall watchdog fires
01:18:36  waitedMs=288000 cancelled=true  inputs=180 emitted=28
```

Three things follow from those four lines.

**The shard had finished its work.** 180 inputs is the whole six-second clip at
30 fps, and 28 emitted frames is exactly what that clip owes once sped up. The
counters were already final four seconds in and never moved again. So this is
not a slow export and not a wrong frame plan: Media3 took every frame and then
never called `onCompleted` or `onError`.

**The watchdog worked.** `cancelJob` arrived ~22 s in — the JavaScript stall
watchdog firing after its seven-second grace — and it found a live transformer
and a live latch. Everything upstream did its job.

**The cancellation is what failed.** With both objects live, the waiter still
sat for another 274 seconds. `cancelJob` read

```kotlin
main.post {
    runCatching { running.cancel() }
    activeLatch?.countDown()
}
```

and `Transformer.cancel()` blocks until Media3 joins its internal threads — on a
wedged pipeline, precisely the threads that are stuck. The countdown was the
line after it, so it never ran. The same blocked main thread is why the app's
accessibility tree went silent during these runs, which had been read as the
app dying.

A second hole was found beside it. Publication was "check `cancelled`, then
assign the fields" and cancellation "set `cancelled`, then read the fields", so
a cancel landing between the check and the assignment cancelled nothing and
released nothing while the run it should have stopped started anyway.

## The fix

`RunRegistry` holds the run and its latch as one object, published and claimed
under one lock, and **releases the waiter before calling anything that can
block**. Stopping the work is best-effort; ending the wait is not.

Both defects have regression tests in `RunRegistryTest`, and both were confirmed
to fail when reintroduced: release-after-stop fails
`the waiter is released even when stopping never returns`, and the non-atomic
publish fails `a publication and a cancel never both miss`.

## What this does not claim

Media3 still sometimes leaves a sped-up shard without a terminal callback. That
is upstream and is not fixed here. What changed is the consequence: the stall
watchdog's cancel now ends the wait in milliseconds, so the export reports
`stalled at shards` in about 25 seconds instead of showing 98% for ten minutes.

## It depends on the rate, and steeply

Measured after the fix, same generated media, same project — two clips, a
caption and a music bed — varying only where the speed slider was dragged to.
Every run consecutive, every run reported.

| clip rate | project length | runs | exported |
| --- | --- | --- | --- |
| ~2× | 7.02 s | 4 | **4** |
| ~4× | 5.24 s | 3 | **1** |
| ~6.8× | 4.88 s | 6 | **1** |

At 2× the exported duration matched the timeline to within a frame — 7.018 s on
the readout against 7.033 s in the container — four times out of four. Above it
the shard wedges more often than not.

The slider offers 0.1× to 10×, so most of its upper range is currently a failed
export. That is a product decision rather than a technical one: the honest
options are to fix or work around the wedge, to bound what the control offers,
or to ship it as it is and let the user retry. **None of them is taken here**,
and the editor stays behind its development flag until one is.

## What to try next

The wedge is downstream of a chain that only exists when the rate is not 1:
`setSpeed(ConstantSpeed)` re-times through Media3's own path, and a
`SonicAudioProcessor` with `setPitch(1/rate)` is composed after it to undo the
tape effect. At 6.8× that pitch shift is 0.147, and the plausible next
experiment is whether the wedge survives `speedMode = "resample"`, which drops
the Sonic stage. That changes what a speed change *sounds* like, so it is a
diagnostic rather than a candidate fix — it would say whether the stall is in
the audio tail or somewhere else entirely.


---

# Second pass: the pipeline fault itself

The first pass fixed the *hang* and claimed the shard "had finished its work"
on the strength of `inputs=180 emitted=28`. That was a counter inside a GL
effect, not evidence that anything downstream completed. Tracing end-of-stream
properly changed the picture.

## End-of-stream, traced through every stage this package owns

Added to the cadence effect's trace: `endIn` (Media3 declared the input stream
over), `endOut` (the effect forwarded it) and `pendingAtEnd` (copies still
outstanding when it did). From a wedged run:

```
inputs=180 emitted=28 endIn=1 endOut=1 pendingAtEnd=0 peakPending=1 stalls=0 skiaFrames=28
```

So the stream *was* declared over, the effect *did* forward it with nothing in
flight, and the Skia stage downstream saw all 28 frames. Nothing in this
package's own effects is holding the stream open.

## Where it actually stops

With Media3's own logging enabled (`-PpictorDiagnostics=true`), the vendor
encoder says it plainly:

```
03:31:11.730  ExynosC2H264EncComponent: [doQueue] input detects EOS flag !!
03:31:11.731  ExynosVideoEncoder:       MFC_Encoder_Enqueue_Inbuf: EMPTY DATA
03:31:11.773  CCodecBuffers: [c2.exynos.h264.encoder#803:1D-Output] received null buffer
              … nothing further; TransformerInternal e119d78 is never released
```

The encoder acknowledges end-of-stream on its **input**, emits one null output
buffer, and never produces an output end-of-stream. Media3 therefore never
completes the video track, the muxer never finalises, and `Transformer.Listener`
is never called — which is why the latch was never counted down by any of the
paths that normally would.

## It is the rate, not the length

A sped-up shard is mostly a *short* encode, so the obvious question is whether
shortness alone does it. It does not:

| case | output frames | runs | exported |
| --- | --- | --- | --- |
| 1 s clip, 1× | ~30 | 4 | **4** |
| 6 s clip, ~2× | ~90 | 4 | **4** |
| 6 s clip, ~4× | ~37 | 3 | 1 |
| 6 s clip, ~6.8× | 28 | 6 | 1 |

A 1-second clip at 1× produces about the same number of output frames as a
6-second clip at 6.8× and exports every time. What differs is the **input**
burst: at 6.8× the decoder pushes 180 frames through in under a second and
end-of-stream arrives immediately behind them.

## A candidate fix that did not work, kept as a result

`ExportGate` notes that `setRemoveAudio` beside a speed change asks Media3 to
re-time a stream it has been told to discard — "the deadlock this slice was
warned about" — and every sped-up shard does exactly that, because shard audio
is generated silence and the real audio comes from a separate mix. Giving the
re-timing the *real* stream instead (`removeAudio` only at 1×) is free in
principle: `GateMux` copies video from this pipeline and audio from the mix, so
the shard's track is discarded either way.

Measured: 3 exports in 6 runs, against 1 in 6 before — and the failing runs
stopped at exactly the same place, with the same `received null buffer`. With
n=6 that difference is not evidence (p≈0.24), and the change costs an encode of
a track nobody hears. **Reverted.** The hazard it removes is real but it is not
this fault.

## Cancellation is not blocking the main thread

The first pass guessed that `Transformer.cancel()` blocking the main looper was
why the app's accessibility tree went silent. Measured, it is not: a runnable
posted to main every second through a whole stalled export never came back more
than 250 ms late, and `cancel()` itself never exceeded that either. The earlier
attribution was wrong.

What *is* true is that UiAutomator cannot read the app's accessibility tree in
this state — a screenshot taken at the same moment shows the editor fully drawn,
with the Undo control plainly visible, while `expect "Undo"` found nothing. The
app is fine; the harness cannot see it.

## The defect that blocks retry

A screenshot taken about twelve seconds *after* the session logged
`stalled at shards — The export stopped responding. Try again.` still shows the
sheet at `Exporting… 98%` with a Cancel button. The session reached its failed
state — the log line is driven by `state.failure` — and the sheet did not
follow. So the Retry the failure is supposed to offer is never reachable, and
"the export reports a failure in ~25 s" is true of the session and not of the
screen.

This is the next thing to fix, and it is in the JavaScript layer rather than in
Media3.

## The architectural decision this needs

The supported path cannot currently complete above about 2×, and the reason is
a vendor encoder that drops output end-of-stream when fed a short burst. None of
these is mine to choose:

1. **Bound what the control offers.** Ship Speed at 0.1×–2×, the range measured
   reliable, and revisit. Cheapest, and narrows a published control.
2. **Stop dropping frames in a GL effect for speed-ups.** The cadence effect
   exists to emit an exact plan; for a speed-up it discards most of what the
   decoder produces, which is what creates the burst. Letting Media3's own
   `setSpeed` carry the video timing would change what the scene interpreter
   sees and needs its own pixel-conformance work.
3. **Retry a wedged shard inside the gate.** The stall is intermittent, so one
   bounded retry would convert most failures into a slower success. It hides a
   platform fault rather than addressing it, and doubles the worst case.
4. **Ship as it is.** Above 2× the export fails, reports in ~25 s and offers
   Retry — once the sheet defect above is fixed.

Nothing here is decided, and the editor stays behind its development flag.
