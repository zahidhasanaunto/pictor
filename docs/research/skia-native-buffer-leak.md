# Audit: the native-buffer image leak in React Native Skia

Read-only. No `package.json`, lockfile, override or native version was touched;
the comparison versions were unpacked from published npm tarballs into a
scratch directory.

## What we measured first

Five sequential playback sessions on a Pixel 7 retain **+26.9 MB of EGL memory
each, linearly**, while Pictor's own ownership ledgers balance exactly. With
image import disabled and nothing else changed, the drift is **+0.0 MB**. The
amount is one YUV420 buffer per cached image (27 576 kB ÷ 9 = 3 064 kB =
1088×1920×1.5). See `video-playback.md`.

## The cause, in the pinned source

`@shopify/react-native-skia@2.2.12`, `cpp/api/JsiSkHostObjects.h`:

```cpp
JSI_HOST_FUNCTION(dispose) {
  // This is a no-op on native
  return jsi::Value::undefined();
}
```

`SkImage.dispose()` does nothing on native. It exists for the CanvasKit
backend. The `sk_sp<SkImage>` is released only when Hermes collects the
`JsiSkImage`, and only then does the release proc run.

The release path itself is correct — `android/cpp/rnskia-android/GrAHardwareBufferUtils.cpp`:

```cpp
~GLTextureHelper() {
  glDeleteTextures(1, &fTexID);
  // eglDestroyImageKHR will remove a ref from the AHardwareBuffer
  eglDestroyImageKHR(fDisplay, fImage);
}
```

and it is wired up: `OpenGLContext::MakeImageFromBuffer` passes `deleteImageProc`
to `SkImages::BorrowTextureFrom`. Nothing is wrong with the teardown. It is
simply never reached, because the only thing that would reach it is a garbage
collection that does not come. The intended nudge is
`setExternalMemoryPressure` at construction, which is evidently not enough on
the UI runtime.

**This is why calling `dispose()` more carefully could not help, and why
deferring it past a canvas re-render changed the figure by exactly nothing.**

## 1. Is it fixed upstream?

Yes, by two independent changes.

**`dispose()` became real.** From 2.5.0, `cpp/api/JsiSkHostObjects.h`:

```cpp
JSI_HOST_FUNCTION(dispose) {
  if (!isDisposed()) {
    thisValue.asObject(runtime).setExternalMemoryPressure(runtime,
                                                          kMinMemoryPressure);
  }
  safeDispose();
  return jsi::Value::undefined();
}
```

`safeDispose()` calls a virtual `releaseResources()`, which drops the wrapped
pointer. Disposal no longer waits for a collector.

**GPU deletion became thread-correct.** `~JsiSkImage` now hands the image to a
`Dispatcher` bound to the thread that created it:

```cpp
~JsiSkImage() override {
  if (!isDisposed()) {
    // GPU resources (like SkImage) must be deleted on the same Thread they
    // were created on, so in this case we schedule deletion to run on the
    // Thread this Object was created on.
    auto image = getObjectUnchecked();
    if (image && _dispatcher) { _dispatcher->run([image]() {}); }
    releaseResources();
  }
}
```

That is the same hazard that crashed this project earlier on Hermes' `hades`
collector.

**Bonus, in the Android import path.** 2.2.12 has a dropped assignment —

```cpp
case AHARDWAREBUFFER_FORMAT_R5G6B5_UNORM:
  GrBackendFormats::MakeGL(GR_GL_RGB565, GR_GL_TEXTURE_EXTERNAL);  // result discarded
```

— fixed later, along with deriving `colorType` per buffer format instead of
hardcoding `kRGBA_8888_SkColorType`, and a null-context guard.

## 2. Which version

| version | `dispose()` |
| --- | --- |
| 2.2.12 (pinned) | no-op |
| 2.3.0, 2.4.0, 2.4.4, 2.4.5, 2.4.6, 2.4.7 | no-op |
| **2.5.0** | **releases (`safeDispose`)** |
| 2.7.0, 2.9.1, 2.11.1 | releases |

The change lands in **2.5.0**. This is bracketed by diffing published tarballs,
not by a commit id: GitHub was not reachable from this environment (`gh`
unauthenticated, raw and blob URLs returned 404), so the commit SHA and its
issue thread are **not** part of this audit and should be confirmed before
anyone cites one.

## 3. Can it be backported into Pictor's adapter?

**No.** The fix is inside React Native Skia's own JSI host objects. Pictor's
adapter links `ReactAndroid::jsi`, `log` and `android` — it does not link
`librnskia` and has no seam into those classes. We consume the JS API only.

There is no way to make `dispose()` work from our side, and forcing a GC is
excluded. The only alternatives are a newer Skia, or an architecture that never
needs to dispose — a bounded pool of imported images reused across sessions.

## 4. Does it need an ABI change?

**No, within 2.5.0–2.9.1.**

- Peer dependencies are *identical* to the pinned 2.2.12: `react >=19.0`,
  `react-native >=0.78`, `react-native-reanimated >=3.19.1`, and no
  `react-native-worklets` peer.
- Skia is vendored inside the package, and our native library does not link
  against `librnskia`, so there is no shared ABI to break.

**2.10.0 and later do change it**: they require `react-native-worklets >=0.7.0`.

## 5. Expo SDK 54 compatibility

`https://api.expo.dev/v2/sdks/54.0.0/native-modules` pins, and this project has
installed:

| module | Expo SDK 54 | installed |
| --- | --- | --- |
| `@shopify/react-native-skia` | **2.2.12** | 2.2.12 |
| `react-native-reanimated` | ~4.1.1 | 4.1.7 |
| `react-native-worklets` | 0.5.1 | 0.5.1 |

- **2.5.0–2.9.1**: no hard incompatibility — same peers, no ABI coupling — but
  it *deviates from the pin*. `expo-doctor` and `expo install --check` will
  flag it, and it sits outside the combination Expo tests.
- **2.10.0+**: genuinely incompatible. It needs worklets `>=0.7.0` against
  Expo's pinned `0.5.1`, so taking it would drag a second pinned native module
  along. Not viable under the current constraints.

## Options

**A — upgrade to 2.9.1** (highest with unchanged peers). Fixes the cause rather
than working around it, and picks up the thread-correct GPU deletion and the
import-path bug fixes. Costs: deviation from the Expo SDK 54 pin, seven minor
versions of unrelated change, and a re-run of the playback, lifetime and
plateau gates. Note that `dispose()` becoming real also makes teardown ordering
load-bearing in a way it currently is not — the drain-before-dispose already in
`useVideoFrame` becomes necessary rather than merely correct.

**B — stay pinned, make imports once-per-process.** Keep one `ImageReader` and
its buffer pool alive across sequential sessions, reconfigure codecs onto the
same Surface, and reuse the already-imported `SkImage`s. Never disposing means
never depending on a `dispose()` that does nothing. Costs: real lifecycle
complexity, and it is only acceptable if memory stays one bounded pool per
playback lane — not per project, source or resolution. Different source
dimensions and context recreation are the parts most likely to sink it.

These are not exclusive: B is worth having regardless for clip-seam prewarming
across two lanes, and A removes the underlying defect.

## Compatibility note (read this before simplifying anything below)

- `SkImage.dispose()` is **inert on native** in the pinned Skia 2.2.12. Imported
  textures are released only by a garbage collection that does not come on the
  UI runtime.
- The persistent presentation pool is the **Expo SDK 54 compatibility path**. It
  exists to avoid needing `dispose()` at all, not because it is a better design.
- **Skia 2.5+ fixes disposal** (`safeDispose()`), and later versions add
  thread-correct GPU deletion. Neither is authorised on this pinned branch.
- Revisit — and probably delete — the pool when Pictor targets an Expo SDK whose
  supported Skia includes the fix. Leaving it in place afterwards would be
  carrying a workaround for a bug that no longer exists.

## Attempt: process-scoped presentation pool — and why it does not work

Implemented as specified: `PresentationPool` owns at most two
`PresentationLane`s, each holding an `ImageReader` and its `Surface` for the
life of the process. A session owns only its `MediaExtractor`, `MediaCodec`,
`AudioTrack` and timeline, closes every `Image` it borrows, and returns the lane
without closing the reader. Imported `SkImage`s live on the UI runtime's global,
keyed `laneId:laneGeneration`, so they outlive the component that made them.

Five sequential sessions on the same source:

| | session 1 | 2 | 3 | 4 | 5 |
| --- | ---: | ---: | ---: | ---: | ---: |
| retained EGL | 34.9 MB | 61.9 | 88.8 | 115.7 | 142.7 |
| imported images held | 9 | 18 | 27 | 36 | **45** |

**+26.9 MB per session — unchanged.** The lane was genuinely reused: every one
of 154 samples reports `lane=0:0 lanes=1/1`, so the reader was never rebuilt and
the generation never moved. And yet the cache grew by exactly nine entries a
session.

**Nine new buffer addresses per session, out of the same never-closed
`ImageReader`.** Persisting the reader object does not persist its buffers.

The buffers belong to the `Surface`'s `BufferQueue`, and their lifetime is tied
to the *producer* connection, not to the consumer object. Each session builds a
new `MediaCodec` and calls `configure(format, lane.surface(), …)`, which
connects a new producer; the previous disconnect freed the queue's slots. New
producer, new allocations, new addresses — and, because `dispose()` is inert,
the images imported from the old addresses are stranded exactly as before.

### Why this blocks the specified architecture

The brief assigns `MediaCodec` to the session and the pool to the process. That
split cannot deliver buffer reuse, because **the `MediaCodec` is the thing whose
connection owns the buffer allocations**. Keeping the consumer alive while
replacing the producer keeps nothing that matters.

This fails before the dimension matrix is even reached: it fails for five plays
of one identical source. Testing 1080×1920 against 720p, square and 1088-aligned
output would not change the outcome, so that matrix was not run.

### The one variant that could work, and what it costs

Give the **lane a long-lived `MediaCodec`** as well. For a source whose format
matches the lane's, `flush()` and feed samples from a new extractor without
reconfiguring — the producer connection never drops, so the queue keeps its
slots and the addresses hold. A format that does not match forces
`reset()`/`configure()`, which reallocates: bounded by *distinct formats*
rather than by sessions.

That contradicts the stated ownership split, and it is a materially larger
change: codec lifecycle, format matching and error recovery all move into the
lane. It is a decision to take deliberately, not a detail to slide in.

Otherwise the remaining route is the persistent external-OES texture against
`GrDirectContext`, where a single `SurfaceTexture` is imported once per process
and never re-imported regardless of producer churn.

### Kept regardless

The pool itself is retained. Both remaining routes need lane ownership, bounded
at two for clip-seam prewarming, and it is a prerequisite either way. What it
does not do — on its own — is fix the leak.

## Attempt 2: lane-owned codec — bounded memory, corrupt pictures

The first attempt failed because the buffers belong to the `Surface`'s
`BufferQueue` and its slots are freed when the *producer* disconnects. So the
codec, its callback thread and the reader all moved into the lane, and sessions
bind and unbind against a decoder that outlives them.

**Memory: exactly what was wanted.** Five sequential sessions, one lane:

| | s1 | s2 | s3 | s4 | s5 |
| --- | ---: | ---: | ---: | ---: | ---: |
| peak EGL | 78.4 MB | 78.4 | 78.4 | 78.4 | 78.4 |
| retained EGL | 37.9 MB | 37.9 | 37.9 | 37.9 | 37.9 |

**+0.0 MB per session.** Imports capped at ten instead of nine more each time,
ledgers balanced every session (`imgA=928 imgC=928 bufA=928 bufC=928 held=0`),
one lane at generation 0 throughout, no fatals.

**Pictures: wrong.** A second source on a reused lane renders **flat green**,
then — after re-importing — **noise**. Timing stays perfect throughout: offset
−66.6 ms, p95 34 ms, pts advancing, decode 0.5/1.0 ms. Nothing in the metrics
says anything is wrong.

Three things were tried and none of them fixed it:

1. **Per-source state reset.** `lastQueuedPtsUs` survived `bind()`, so pacing
   compared a ten-second-old value against a fresh clock and held the input gate
   shut. Real bug, fixed — and it had also hidden the failure, because the
   counters were cumulative and made dead sessions look alive. Not the cause of
   the corruption.
2. **Pinning buffers.** The lane now retains one `HardwareBuffer` reference per
   address for its whole life, so an address always names the same allocation —
   the invariant "never close a buffer while its cached `SkImage` can reference
   it", which the old per-frame `close()` was breaking. Correct, kept, and the
   picture stayed green.
3. **Re-importing per session.** Bumping the lane generation so no image is
   reused. Still corrupt, now noise instead of green.

Since it is wrong whether images are reused *or* freshly imported, the image
cache is not the problem: **a `MediaCodec` reattached to an existing
`ImageReader` Surface does not produce usable output here.** `MakeImageFromBuffer`
also obtains an `updateImageProc` — the `glEGLImageTargetTexture2DOES` rebind —
and discards it rather than passing it to `SkImages::BorrowTextureFrom`, so
there is no way to refresh a binding from outside the library either.

### Where this leaves the branch

`bind()` now reconfigures the codec unconditionally. Correct pictures win:
source B on a reused lane renders properly (`L 00178`, offset −18.9 ms, p50/p95
18.0/30.7 ms), and the 27 MB per session is back. The one-line change to try the
flush path again is marked in `VideoDecoder.bind`.

The lane, the pool, the pinned buffers, the per-source reset and the bind/unbind
split are all kept: they are prerequisites for the external-OES path, and the
pinning and reset fixed genuine bugs.

**This is the failure that triggers the external-OES/`GrDirectContext` route.**
A single `SurfaceTexture` imported once per process sidesteps both problems at
once — no per-session import to strand, and no reattachment, because the
producer target never changes.
