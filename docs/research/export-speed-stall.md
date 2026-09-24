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


---

# Third pass: the UI freeze, and whether Media3 can re-time on its own

## The freeze was the cancel, and the first measurement of it was wrong

A stalled export left the app showing `Exporting… 98%` for as long as anyone
waited. React had already rendered the failure — the session's phase was logged
from the render that produced it, `phase=failed … failure=stalled` — so the
propagation was fine and the screen was simply not being updated.

The first probe for this posted a runnable to the main looper and logged how
late it ran. That can only report a looper that is **slow**. A looper that is
*blocked* runs nothing, the check never executes, and the log stays empty — and
empty was read as healthy, which is how the second pass came to state that
`Transformer.cancel()` does not block the main thread. It does.

Re-instrumented so that main only stamps a clock and a daemon thread decides
whether the stamp is stale:

```
the main looper has run nothing for 251 ms
the main looper is answering again
the main looper has run nothing for 491 ms      ← and never again
```

`Transformer.cancel()` blocks until Media3 joins its internal threads, Media3
requires build/start/cancel on one Looper thread, and that thread was main. The
Transformer lifecycle now runs on its own `HandlerThread`. Afterwards every
block has a matching recovery, and `reel-export-recover` passes: the sheet
leaves `Exporting`, shows the real error, Undo and Redo still work, and Retry
starts a new job.

## Can Media3's speed mapping replace the cadence effect?

`Media3ExporterOptions.videoSpeedVia` switches between the shipped path
(`'cadence'`: an emit plan from `resampleClip`, applied by a GL effect) and
`'media3'` (no plan, so no cadence effect, and `setSpeed` alone). One clip, no
caption, no music, so the only thing that can move a frame is the re-timing.

| rate | path | timeline | frames | container | monotonic |
| --- | --- | --- | --- | --- | --- |
| 1× | cadence | 0:06.000 | 180 | 5.967 s | yes |
| 1× | media3 | 0:06.000 | 180 | 5.967 s | yes |
| 0.24× | cadence | 0:24.022 | **721** | 24.000 s | yes |
| 0.24× | media3 | 0:24.009 | **180** | 23.876 s | yes |
| 2× | cadence | 0:03.018 | **91** | 3.000 s | yes |
| 2× | media3 | 0:03.018 | **181** | 3.001 s | yes |
| 4× | cadence | 0:01.241 | **37** | 1.200 s | yes |
| 4× | media3 | 0:01.241 | **111 003** | 1.226 s | yes |
| 6.8× | cadence | 0:00.884 | **27** | 0.867 s | yes |
| 6.8× | media3 | 0:00.921 | — | **no export** | — |

**Project time survives both**, everywhere a file was produced: the container's
duration matches the editor's readout to within a frame. That is the one thing
`setSpeed` does well.

**Frame semantics do not.** Slow motion is the clearest case: the cadence path
fills 24 seconds with 721 frames — 30 fps, which is what the project asks for —
while Media3 stretches the 180 source frames across the same 24 seconds, giving
7.5 fps of judder. At 2× Media3 keeps every source frame in a three-second
container, roughly doubling the rate instead of dropping to it. At 4× it emitted
**111 003 frames** for 1.2 seconds of video, and at 6.8× it produced nothing at
all.

So the cadence effect is load-bearing, and removing it is not a fix for the
encoder stall — it is worse at exactly the rates that were already failing.
`videoSpeedVia` stays, defaulted to `'cadence'`, as the switch this comparison
was run through rather than as a choice anyone should make.

## What the frame-identity instrument did and did not establish

`fixtures/make-indexed.py` writes a clip whose every frame carries its own index
as eight black-or-white luma bands, and `read-frames.py` reads them back. On the
source it is exact: 180 frames, indices 0…179, in order.

It did **not** survive the export round trip. Exported frames decode as long
runs of 0 and 255, and a frame pulled out as a PNG is uniform mid-grey — the
bands have been averaged away somewhere between the compositor and the file.
Three encodings have now failed for three different reasons (steps of 1 lost to
codec noise, two channels lost to 4:2:0 chroma, bands lost to whatever this is),
and the honest position is that **which source frames were selected is still
unmeasured**. The frame counts, container durations and timestamp monotonicity
above are measured and are what the table reports.


---

# Fourth pass: pixel identity, resource cleanup, and where the fault is

## The pixel oracle was mine, not the pipeline's

Three hand-rolled frame markers failed and the third produced uniform grey,
which the third pass left as "lost somewhere between the compositor and the
file". That attribution was wrong and it was the wrong instrument: this repo
already ships `encodeFrameMarker`/`decodeFrameMarker` in `@pictor-sdk/video-core`,
with `scripts/make-marker-clip.mjs` to generate clips and a Node test against
synthesised bands.

Using the published codec, the very same export path reads **180 of 180 frames
legible**. Nothing was lost between the compositor and the file. The marker was.

Two things make the published codec work where the hand-rolled ones did not: it
carries white and black reference blocks, so it calibrates against the frame it
is reading rather than an assumed level, and it returns `illegible` or
`ambiguous` instead of a plausible number.

One real finding did come out of the fixture work: the marker clip had **no
audio track**, and an export of it fails deterministically at 1× with
`failed at encoding` within a second. Adding a tone fixed it. That is a
separate, reproducible defect from the stall — a video-only source is refused
by the export path even at unity rate.

## Which frames each path selects

Same clip, one clip, no caption, no music.

| rate | path | frames | legible | selected |
| --- | --- | --- | --- | --- |
| 1× | cadence | 180 | 180/180 | 0, 1, 2, 3, … 179 |
| 1× | media3 | 180 | 180/180 | 0, 1, 2, 3, … 179 |
| 2× | **cadence** | 91 | 91/91 | **0, 1, 3, 5, 7, … 178** |
| 2× | media3 | 180 | 180/180 | 0, 1, 2, 3, … 179 |
| 4× | **cadence** | 37 | 37/37 | **0, 4, 9, 14, 19, … 174** |
| 4× | media3 | 111 013 | 111 013/111 013 | **0×620, 1×620, 2×620, …** |

Never backwards, in any of them.

The cadence path selects every other source frame at 2× and every fifth at 4×,
which is what the rate asks for. The Media3 path keeps every source frame at
every rate, so the output plays at the wrong rate — and at 4× it emits each
source frame **620 times**: 179 distinct frames, all legible, in order, in a
1.226-second container. That is a frame-rate explosion of roughly 90 000 fps,
not corruption, and it is now read out of the pixels rather than inferred from
a frame count.

This rejects **the current `videoSpeedVia: 'media3'` implementation** — sending
no plan and leaving `setSpeed` to carry the video. It does not establish that no
Media3 speed mapping could work; a mapping that also set an output frame rate,
or that used `FrameDropEffect` rather than an emit plan, has not been tried.

## Cleanup after a stall, with the stall made deterministic

A wedged export could not be produced on demand — it is intermittent and only
above about 2× — so recovery was being tested against a failure that had to
happen by luck. `ExportGate` already has the control for this, and it is
deliberately **out of band**: `stallAfterFrames` is set through
`exportGateEnableDiagnostics` rather than through the shard descriptor, because
the production exporter builds those and must not gain a fault field. A first
attempt added `stallAfterEmits` to `Media3ExporterOptions` and was reverted for
exactly that reason; `exportGateFaults` exposes the supported controls instead,
and they are refused unless the adapter was built with `-PpictorDiagnostics=true`.

Three injected stalls in one process, each followed by a dismissal and another
export:

```
begin _1  threads=78  transformerInternal=0  exoPlayer=6  codecsLive=0 tempLive=0
end   _1  threads=87  transformerInternal=1  exoPlayer=8  codecsLive=0 tempLive=0
begin _2  threads=78  transformerInternal=0  exoPlayer=6  codecsLive=0 tempLive=0
end   _2  threads=86  transformerInternal=1  exoPlayer=8  codecsLive=0 tempLive=0
begin _3  threads=76  transformerInternal=0  exoPlayer=6  codecsLive=0 tempLive=0
end   _3  threads=84  transformerInternal=1  exoPlayer=8  codecsLive=0 tempLive=0
```

**Nothing accumulates.** Every job starts from the same baseline; the extra
Transformer and ExoPlayer threads present at `end` are unwinding and are gone
before the next job begins. Codec and temporary-file ledgers reconcile at every
boundary, and the single `pictor-export-transformer` thread stays one. All three
cycles passed their UI assertions — the sheet left `Exporting`, Undo was present,
Done worked.

So the `HandlerThread` fix leaves cleanup complete for a stall of this shape.

## But the real encoder wedge is different

The same churn against the **real** high-rate wedge behaved differently: the
first export stalled, and cycles two, three and four never settled at all within
ninety seconds each. Only the first job reached `endJob`.

One observation, so it is a lead rather than a result — but it distinguishes the
two: a cadence program that goes quiet is cancelled and cleaned up completely,
while the vendor encoder that drops its output end-of-stream appears to leave the
process unable to complete a later export. That, rather than the cancellation
path, is where the next investigation belongs.

## Not done

A minimal Media3 export — no Skia effect, no cadence, no overlay — with Pictor's
stages added back one at a time. The 111 003-frame result is verified from pixels
and ordering as described above, but the smallest failing pipeline has not been
bisected.


## The high-rate failure rate, across every batch measured

| when | result |
| --- | --- |
| before the `HandlerThread` fix | 1 of 6, then 1 of 5 |
| after it | 3 of 5, then 2 of 6, then **0 of 4** |

That is noisy enough that **the fix cannot be credited with improving it**, and
the 0-of-4 batch is not evidence of a regression either: the 1× baseline exported
correctly on the same device minutes later, with the thermal status at 1, and the
device had been exporting continuously for hours. Separating "got worse" from
"the phone is warm" needs a cold re-measure that has not been done.

What the fix did change is what a failure costs: before it, a wedged export took
the app with it; after it, the sheet leaves `Exporting`, names the error, keeps
the draft and offers Retry — measured deterministically, three times in one
process, by injecting the stall rather than waiting for one.

---

# Fifth pass: the minimal reproduction, and what it rules out

## A video-only clip is a valid input, and it used to fail at 1×

The first thing found this pass had nothing to do with rate. A project whose
only clip has no audio track failed at **1×**, reported as

    audio mix: c: no audio track in file:///…/timxel-fixture-marker.mp4

which is the *mix* stage, not the encode — `AudioMixer.decodeToOutputFormat`
raised `DecodeFailure(stage = "find-track")` and the whole export failed with
it. Nothing about a silent source is invalid, and the product must not answer
it by asking the user to add music.

The fix is narrow on purpose: a span whose source has no audio track
contributes **silence** for its length, and the span's id is recorded in
`silentForNoTrack` in the mix result so this is visible rather than inferred.
Every other decode failure still fails the mix — a file that has a track and
cannot be read is a real error and is still reported as one.

Verified twice on device, end to end: `codec_type=video`, `codec_type=audio`,
`duration=6.016104`; 180 frames, 180/180 legible, indices 0–179 in order.

## The ladder

`GateLadder` is the reproduction the previous pass kept deferring. It is not
`ExportGate` with switches — using that would have carried the suspect into the
experiment. Rung 1 is a plain `Transformer` over one clipped `MediaItem`, and
every later rung adds exactly one stage to it:

| rung | what it adds |
| --- | --- |
| `plain` | nothing |
| `speed` | `EditedMediaItem.setSpeed(SpeedProvider)` |
| `cadence` | Pictor's `CadenceEffect`, walking `resampleClip`'s plan |
| `skia` | `SkiaPassThroughEffect` |
| `speed+cadence` | both |
| `speed+cadence+skia` | what production builds |

Rates and spans are **given**, never derived from a slider label: the caller
passes the configured speed and the source span, and the cadence rungs get the
emission plan `resampleClip` compiled in TypeScript.

## The first run's answer was wrong, and the ladder is what showed it

Run without production's two audio settings, the ladder reported
`firstFailure: "speed"` — `setSpeed` aborting at ten seconds with Media3's own
`7002: no output sample written in the last 10000 milliseconds`, and the
cadence trace showing `inputs=0`: not one frame had reached the GL chain.

That is the **documented** no-audio-track failure, not the stall. `ExportGate`
forces an audio track onto every shard for exactly this reason. Adding
`experimentalSetForceAudioTrack(true)` and `setRemoveAudio(true)` — the two
settings a production shard is built with — changes the result completely.

## With production's settings, nothing fails

At the configured rate the editor actually produces for the "double" detent,
**2.012617349624634**, and again at the top of the supported range, **10×**:

| rung | 2.0126× | 10× |
| --- | --- | --- |
| `plain` | ok, 711 ms, 180 frames | ok, 708 ms, 180 frames |
| `speed` | ok, 638 ms, 180 frames | ok, 592 ms, 180 frames |
| `cadence` | ok, 738 ms, 89 frames | ok, 807 ms, 18 frames |
| `skia` | ok, 779 ms, 180 frames | ok, 749 ms, 180 frames |
| `speed+cadence` | ok, 590 ms, 89 frames | ok, 534 ms, 18 frames |
| `speed+cadence+skia` | ok, **625 ms**, 89 frames | ok, **504 ms**, 18 frames |

The production video arrangement — Media3's speed mapping, the cadence program
and the Skia stage together — encodes this fixture at ten times speed in half a
second, on the same device, in the same release build, with the same encoder
(`c2.exynos.h264.encoder`).

**So the stall is not in the video pipeline's configuration.** Not the rate,
not `setSpeed`, not the cadence effect, not the Skia stage, and not any pair of
them. Whatever wedges the export is in what surrounds this: the rest of
`ExportGate`'s shard path, the audio mix, the concatenation, or the state of
the process the export runs in — an editor is mounted, with a preview player
holding its own decoder and a Skia surface, and the ladder runs with no UI at
all.

## Frame selection reconciles with the contract

A legible marker proves identity is measurable; it does not prove the right
frames were chosen. `reconcile.mjs` compiles the expected source-frame indices
with `resampleClip` at the **exact configured rate** and diffs them against the
markers read out of the export.

| speed | contract | exported | verdict |
| --- | --- | --- | --- |
| 1 | 180 frames | 180 | every frame is the one the contract names |
| 2.012617349624634 | 89 frames | 89 | every frame is the one the contract names |
| 10 | 18 frames | 18 | every frame is the one the contract names |

Duration agrees too, within a millisecond at 1× and 2.0126× (contract
2 981 193 µs, `ExportResult.durationMs` 2982). At 10× the container reports
590 ms against a contract of 600 000 µs — ten milliseconds short, which the
concatenation's `spanUs` clipping already normalises, and which is a container
duration rather than a frame that was not selected.

The rate matters and the label does not: the "double" detent is
**2.0126173785241637**, and at that rate the contract selects 89 frames, not
the 90 that an exact 2 would give. A check written against the label would have
reported a defect that is not there.

## What the ladder does not carry

`plain` transmuxes — `videoEncoder` comes back empty — so it is not an encoder
floor. `skia` is: it re-encodes all 180 frames through
`c2.exynos.h264.encoder` and passes.

## After a real wedge: the process is not poisoned

The recovery evidence in the fourth pass was from an *injected* stall, which
the previous pass said plainly was not the same thing. This is a real one:
the editor at a configured 6.12× (a 6 s clip reduced to 0:00.980), export never
completing, `expected 'Export complete' on screen` — caught on the first
attempt of a repeat loop after the previous scenario had *passed* at 5.44×, so
the fault remains intermittent at these rates.

The ledger, read in the process that wedged:

    runs   started 1  succeeded 0  cancelled 1  failed 0
           active 0   released 1   currentlyAllocated 0
    temp   created 1  released 1   live 0  reconciles true
    liveTemporaries []
    heartbeats cadence count=29 maxGapMs=62 idleMs=131395

Three things follow. The run was **cancelled and fully released** — nothing
outstanding, no live temporary, and the file ledger reconciles. The cadence
program emitted **all 29 frames it owed**, with a worst gap of 62 ms, and then
the pipeline went quiet for 131 seconds: every frame was delivered and nothing
downstream ever finished, which is the same shape the second pass described.
And the resource line at the job's end shows what did survive —
`codecsLive=0 transformerInternal=1 exoPlayer=5` against `0 / 0 / 3` at its
beginning, so one Transformer-internal thread and two ExoPlayer threads, and
no codec.

Then the same process was asked for a known-good encode, through the ladder,
with no editor mounted:

| when | result |
| --- | --- |
| same process, after the wedge | ok, 820 ms, 180 frames, 714 621 bytes |
| after relaunch | ok, 847 ms, 180 frames, 714 621 bytes |

Same encoders (`c2.exynos.h264.encoder`, `c2.android.aac.encoder`), same output
size to the byte. After a relaunch the ledger is empty and the thread count is
70, against 83 at the wedged job's end and 74 at its beginning.

**What this establishes, exactly: the tested 1x export recovered in the same
process.** One encode, at 1x, through the ladder's `skia` rung, after one
wedge. That is what was measured and it is all that was measured.

It is *not* a claim that the process is unpoisoned in general. It says nothing
about a second high-rate export after a wedge, nothing about a wedge that
happens twice in one process, and nothing about whether the residue —
`transformerInternal=1`, `exoPlayer=5` at the job's end — is released later or
accumulates. Those are open, and the next section measures them.

Two things are being counted here and they must not be conflated. **Job-ledger
completion** — started, cancelled, released, `currentlyAllocated 0`, temporary
files reconciling — is `ExportGate`'s own accounting, and it is clean.
**Native resource release** is whether the threads, codecs and surfaces those
jobs allocated have actually gone, and the ledger does not measure it: a run
can be marked released while a Transformer thread it created is still joined
inside an encoder that never finished.

## The fault controls, checked in the binary rather than in the sources

Timxel reaches the gate through `TurboModuleRegistry` because the SDK
deliberately will not — a test asserts that no adapter source calls any
`exportGate*` method. That is a boundary for the SDK, and it is not by itself a
boundary for the binary: the TurboModule is registered in every build and the
method names are in the spec, so "the adapter's TypeScript does not call it"
says nothing about what a host can call.

So the claim was checked where it has to hold. A release APK built **without**
`-PpictorDiagnostics=true`, with the editor's own flag still on so the call
site exists, asked the adapter for every mutating control there is:

    refusedCount 6  totalCount 6  allRefused true

      exportGateEnableDiagnostics   diagnostics unavailable in this build
      exportGateStallAfterFrames    diagnostics unavailable in this build
      exportGateHoldMediaCopy       diagnostics unavailable in this build
      exportGatePublishFault        diagnostics unavailable in this build
      exportGateProvenance          diagnostics unavailable in this build
      exportGateLadder              diagnostics unavailable in this build

Arming is attempted first on purpose: in a build that *did* have the controls
it is the call that makes the rest effective, so a run where arming was refused
and the others still answered would be visible here rather than inferred. The
read-only ledger still answers, which is the other half of the design.

And the guard does not kill the product, which is the regression this suite
exists for — `exportRunProjectAsync` once routed through `exportGateRunProject`,
and guarding the gate surface killed every real export in a release build. The
same non-diagnostics APK exported the fixture end to end: video and audio
tracks, 6.016104 s, 180 frames, every one the frame the contract names. That
also exercises the no-audio-track fix in a shipped-shape build, since the
fixture has no audio of its own.

---

# Sixth pass: found

## The reproduction, without an editor

`?headless=<rate>&repeat=<n>` runs `createMedia3VideoExporter` — the same call
the editor makes — on a route that mounts nothing, n times in one process. At
the configured **6.122448979591837**, six of six wedged:

    1  stalled during concatenating      7 729 ms
    2  stalled during shards           600 010 ms
    3  stalled during shards           600 016 ms
    4  stalled during shards           600 019 ms
    5  stalled during shards           600 013 ms
    6  stalled during shards           600 012 ms

That settles the question the fifth pass left open. The ladder passes at this
rate — `speed+cadence+skia` completes in 644 ms with the contract's 29 frames —
so the fault is not the rate, not Media3's speed mapping, not cadence and not
Skia; and it is not the mounted preview either, because there is no editor in
this process at all. It is in what `ExportGate` adds.

## The first failing configuration

The ladder's last two rungs are the production shard's audio path, added
separately, because "both of them together" names a pair rather than a cause:

| rung | 6.122448979591837 |
| --- | --- |
| `speed+cadence+skia` | ok, 644 ms, 29 frames |
| `+ ChannelMixingAudioProcessor` | ok, 776 ms, 29 frames |
| `+ SonicAudioProcessor(1/speed)` | **wedged**, 90 s timeout, thread still alive |

The wedged rung's cadence trace is the signature every stalled export has had:

    inputs=180 emitted=29 endIn=1 endOut=1 pendingAtEnd=0
    glCreated=1 glDeleted=0 peakPending=1 stalls=0

Every frame delivered, end-of-stream seen going in and coming out, nothing
pending — and the GL program never released, because the pipeline never shut
down. The passing rungs all read `glDeleted=1`.

## Why it was there, and why it goes

Sonic with the reciprocal pitch is the correction that keeps a sped-up voice
from becoming a tape effect. On a **shard** it corrects generated silence: the
shard's own audio is removed and a silent track forced in its place, purely so
Media3's speed path has something to re-time, and the final mux takes only this
pipeline's video. The audible stretch happens in `AudioMixer.stretch`, over the
real PCM, where `setSpeed` preserves pitch by construction.

So the correction stays where it is heard and leaves the path where it is
silent, discarded, and fatal. One condition: `!item.removeAudio`.

## Measured against the batch that failed

Same rate, same fixture, same process, six attempts:

| | before | after |
| --- | --- | --- |
| succeeded | 0 of 6 | 6 of 6 |
| each | 7.7 s, then 600 s × 5 | 805–1102 ms |
| ledger | started 6, cancelled 6, released 6 | started 12, succeeded 12, released 12 |

Through the editor at the rate that used to wedge, four consecutive runs all
exported; two of them decode to 29 frames, every one the frame the contract
names at 6.122448979591837, in a 0.981396 s file with video and audio. Slow
motion is unaffected — 0.5× exported twice, 2 479 ms and 2 339 ms.

## The residue, and what it does not do

Threads sampled every ten seconds across the six consecutive wedges, in one
process:

    threads 70–73    transformer=1    exo=3    codec=9

Flat. One Transformer-internal thread, three ExoPlayer threads and nine codec
threads survive a wedge, and the residue after six is the same as after one —
it does not accumulate. After the fix the same process settles at 65–66
threads with `transformer=0` and `exo=1`.

This is deliberately reported apart from the job ledger, which was clean
through every wedge — started equals cancelled equals released, nothing active,
nothing allocated, temporaries reconciling. A clean ledger is not a measurement
of native release.

## Still open

The **600-second settle**. A shard that wedges is detected in about seven
seconds and `exportCancelJob` is called; the native call nevertheless returns
only at its own 600 s timeout, so a caller waits ten minutes for a failure
already known. A stall in `concatenating` settles in 7.7 s, so the difference
is in how the shard stage unwinds rather than in the watchdog. Not addressed
here, and it is what a user would feel on any wedge that still happens.

## The retired thread is a cost, not a cure

Worth stating plainly, because "the next export works" reads like cleanup and
is not.

When a cancel does not come back within three seconds the transformer looper is
retired and a fresh one takes its place. The retired thread is **abandoned**:
nothing interrupts a blocked native join, and quitting a looper does not
unblock the call sitting inside it. So an unrecoverable wedge leaks one thread
for the life of the process.

What that buys is that the next export starts at all — before it, one wedge was
enough to hang the following export before it began, because every run builds,
starts and cancels on the same looper. What it does not do is release anything
the wedged run is holding.

The residue measured flat across six consecutive wedges in one process — one
`Transformer:Internal`, three `ExoPlayer`, nine codec threads, the same after
six as after one — so it did not accumulate there. That is one measurement on
one device, not a guarantee, and it is a different claim from "the resources
were released". `retiredTransformerThreads` counts the retirements; nothing yet
surfaces that count where a person would see it, which is tracked rather than
done.
