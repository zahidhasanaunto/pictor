# An export of a sped-up clip stalls at 98%

**Status:** reproduced, not diagnosed. `@pictor-sdk/video-android`.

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
