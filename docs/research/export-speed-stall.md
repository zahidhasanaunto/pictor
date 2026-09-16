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
watchdog's cancel now ends the wait in milliseconds, so the export reports a
failure a person can retry instead of showing 98% for ten minutes.
