# Video playback research — Video M2

What the **pinned** stack can actually do, established by reading the installed
source rather than the documentation. Companion to
[`ARCHITECTURE.md`](../../ARCHITECTURE.md); the timeline model it plays is
`@pictor-sdk/video-core`, closed in Video M1.

**Purpose.** Decide the adapter architecture before writing it, and record what
was rejected and why. One finding changes what M2 can promise, so it is stated
first rather than buried.

## Method

| | |
| --- | --- |
| Date | 2026-08-29 |
| Evidence | Source of the installed packages under `node_modules`, not release notes |
| Device | Pixel 7 (`35041FDH200554`), attached — used for the later gates, not for these findings |
| Constraint | No pinned version changed, and none proposed |

Labels: **[OBS]** verified by reading installed source, with the file named.
**[INF]** inference. **[UNVERIFIED]** needs a device spike to confirm.

### Versions in force

Read from `apps/example/package.json` and the resolved store. [OBS]

| Package | Pinned | Resolved for the example |
| --- | --- | --- |
| `@shopify/react-native-skia` | `2.2.12` | 2.2.12 |
| `expo` | `~54.0.0` | SDK 54 |
| `react-native` | `^0.81.0` | 0.81 |
| `react-native-reanimated` | `~4.1.1` | 4.1.7 |
| `react-native-worklets` | `0.5.1` | 0.5.1 |

`packages/skia` and `packages/ui` carry `^2.0.0` as a *dev* dependency, which
resolves to 2.11.1 in the store. That copy is used for type-checking and unit
tests only — **the example, and therefore the device, runs 2.2.12.** Anything
below is checked against 2.2.12. [OBS]

## The decisive finding: Skia already ships a native decoder

`@shopify/react-native-skia@2.2.12` exposes a video decoder that yields
`SkImage` frames directly. [OBS]

```ts
// skia/types/Video/Video.d.ts
export interface Video extends SkJSIInstance<"Video"> {
  duration(): number
  framerate(): number
  nextImage(): SkImage | null
  seek(time: number): void          // milliseconds
  rotation(): VideoRotation
  size(): { width: number; height: number }
  play(): void
  pause(): void
  setVolume(volume: number): void
}
// skia/types/Skia.d.ts
Video: (url: string) => Promise<Video> | Video
```

This matters more than any other fact in this document:

- Decoding happens in **native code we do not own and do not ship**. Skia is
  already a peer dependency, so this needs no podspec, no Gradle, no config
  plugin, and no Expo prebuild step of Pictor's own. Invariant 4 is satisfied
  without a Pictor-owned native module existing at all.
- Frames arrive as `SkImage`, so they enter the **same composition path** as
  every other layer. There is no bridge, no texture copy we manage, and no
  second drawing implementation — which is what invariant 1 requires.
- Decoding is **off the JS thread**: `useVideo` drives it from a Reanimated
  frame callback on the UI thread, and the decode itself is native.

That removes the largest risk M2 appeared to carry. It also introduces the
constraint below, which is the real subject of this document.

## The blocking constraint: audio cannot be the master clock on Android

The brief requires "audio as the authoritative clock; video follows it." The
pinned API cannot express that on Android, and the two platforms do not even
share a sync model.

**Android** — `android/…/RNSkVideo.java`. Two independent pipelines inside one
object: [OBS]

- Video: `MediaExtractor` + `MediaCodec` → `ImageReader.acquireLatestImage()` →
  `HardwareBuffer`. `nextImage()` takes **no timestamp** — it returns whatever
  frame has been decoded next.
- Audio: a **separate `MediaPlayer`**. `play()`, `pause()`, `seek()` and
  `setVolume()` each delegate to it.

**iOS** — `apple/RNSkAppleVideo.mm`. A single `AVPlayer` with an
`AVPlayerItemVideoOutput`, and `nextImage()` is
`copyPixelBufferForItemTime:[_player currentTime]`. [OBS]

| | Android | iOS |
| --- | --- | --- |
| Frame source | `MediaCodec`, sequential pull | `AVPlayerItemVideoOutput` at the player's time |
| Audio | separate `MediaPlayer` | same `AVPlayer` |
| Frames follow the audio clock | **No** | **Yes**, inherently |
| Audio position readable | **No** | Not exposed through JS |

`RNSkVideo` has exactly these public methods — `getDuration`, `getFrameRate`,
`getRotationDegrees`, `nextImage`, `seek`, `getSize`, `play`, `pause`,
`setVolume`, `release`. **There is no `getCurrentPosition`.** [OBS]

So on Android the audio clock exists, drives nothing, and cannot be read.

What `useVideo` does instead: it accumulates wall-clock deltas from
`useFrameCallback` and pulls a frame when `delta >= 1000/framerate`. [OBS]

```ts
const delta = currentTimestamp - lastTimestamp.value
if (delta >= currentFrameDuration && !isOver) {
  setFrame(video, currentFrame)
  currentTime.value += delta          // wall clock, not the audio clock
}
```

> **[OBS] Video time is wall-clock-derived on Android, and audio runs free.**
> Nothing corrects one against the other, and the correction cannot be written
> in JS because the audio position is not exposed. Drift over the brief's
> five-minute A/V gate is therefore unbounded — a dropped frame, a slow decode
> or a scheduling stall accumulates and never recovers.

This is not a bug to work around in Pictor. It is a missing capability in the
pinned dependency.

### Three further Android constraints, from the same file

1. **`seek()` blocks the calling thread.** After `extractor.seekTo(…,
   SEEK_TO_CLOSEST_SYNC)` it runs `while (isSeeking) { decodeFrame(); … }` until
   it reaches the requested time. [OBS] Called from `useVideo`, that loop runs
   **on the UI thread**. Seeking deep into a long GOP will stall the frame the
   user is scrubbing. This bears directly on the "forward and backward
   scrubbing" gate.
2. **Seeking is keyframe-anchored, then decoded forward.** The extractor seeks
   to the closest sync sample and the loop decodes to the target. [OBS] Accurate,
   but the cost is proportional to GOP length — so scrub cost is content
   dependent, not constant. [INF]
3. **`acquireLatestImage()` discards queued frames.** [OBS] The decoder is not a
   random-access "frame at time T" API; it is a stream you pull from. Any
   frame-accurate stepping has to be built on `seek()` + `nextImage()`. [INF]

Also: on Android each frame must be copied off the texture before it is
invalidated (`makeNonTextureImage()`, then `dispose()` the original). [OBS] Any
frame cache we keep must hold copies, and must dispose them — a cache of live
textures would be a use-after-free, not merely a leak.

## The seam a Pictor-owned decoder needs already exists

If Pictor decodes video itself, its frames must still become `SkImage` without
forking or patching Skia. They can: [OBS]

```ts
// skia/types/Image/ImageFactory.d.ts
MakeImageFromNativeBuffer: (nativeBuffer: NativeBuffer) => SkImage
// skia/types/NativeBuffer/NativeBuffer.d.ts
export type NativeBufferAddr = NativeBuffer<bigint>
```

```cpp
// cpp/api/JsiSkImageFactory.h
JSI_HOST_FUNCTION(MakeImageFromNativeBuffer) {
  jsi::BigInt pointer = arguments[0].asBigInt(runtime);
  void *rawPointer = reinterpret_cast<void *>(pointer.asUint64(runtime));
  auto image = getContext()->makeImageFromNativeBuffer(rawPointer);
```

So the contract is a **raw pointer carried as a JS `BigInt`** — an
`AHardwareBuffer*` on Android, a `CVPixelBufferRef` on Apple. A Pictor decoder
can produce a buffer natively, hand its address across, and get an `SkImage`
that draws through the ordinary composition path. This is the same route Skia's
own `RNSkVideo` takes internally, and it is public API. [OBS]

`Skia.NativeBuffer.MakeFromImage(image)` produces exactly such an address, so
the seam is testable in JS **before any native code is written** — round-trip an
image through it and see whether the pointer survives. That is spike S6.

## Options for the clock

None of these is free, and the choice is the user's because two of them need
something CLAUDE.md says to ask about first.

### A. Wall-clock master, audio free-running — build within the pinned stack

Take `useVideo`'s model: a monotonic clock drives timeline time; each clip's
frames are pulled to follow it; clip audio plays through Skia's `MediaPlayer`
uncorrected.

- **Costs nothing new.** No dependency, no native code, no version change.
- **Fails the A/V gate as written.** Drift is unbounded on Android, and the
  brief's five-minute sync check is exactly the test it would fail. iOS would
  pass, because `AVPlayer` masters itself.
- Honest framing: M2 ships playback with *documented* sync limits on Android,
  and the audio-master requirement moves to M3 behind a decoder contract that
  already exists (`PlaybackClock`, `VideoDecoder` in `video-core/contracts.ts`).

### B. `expo-audio` as the master clock, Skia for frames

Play timeline `AudioItem`s through `expo-audio` (SDK 54 line, `1.x`), read its
position each frame as the master clock, and pull video frames to follow it.
Clip audio is muted via `setVolume(0)`.

- Satisfies "audio is authoritative" for the case that matters most in a Reels
  editor — a music bed over muted clips — which is also the common one.
- **Needs a new runtime dependency** (`expo-audio`), which CLAUDE.md requires
  asking about. It is an Expo-first package, so a bare React Native host gains a
  constraint; keeping it inside a separately installed adapter contains that.
- Does not fix sync for a clip's *own* audio. [INF]
- Position-polling granularity is [UNVERIFIED] and decides whether this is
  genuinely better than A or merely differently wrong.

### C. A Pictor-owned native adapter

Write `@pictor-sdk/video-decoder-android` (and an Apple twin) exposing
`frameAt(sourceTime)` and a readable audio clock — `MediaCodec` plus `AudioTrack`
on Android, `AVPlayer` on iOS.

- The only option that satisfies the brief exactly on both platforms, and the
  only one that gives true random-access frame lookup rather than a stream pull.
- Permitted: CLAUDE.md allows native code in separately installed video adapter
  packages, and only there.
- **Much the largest.** Two native implementations, a prebuild step for the
  example, and a body of code with no unit-testable surface in Node — against a
  milestone whose other four sections are all buildable now.

## Proposed package architecture

Independent of the clock decision, so it does not have to be revisited when that
is made. Three new packages, none of which touches `@pictor-sdk/video-core`.

```
@pictor-sdk/video-skia        time-aware composition. Zero native. Peer: Skia.
                          renderVideoFrame(project, time, frames) — the ONE
                          function preview and export both call.
@pictor-sdk/video-playback    decoder, clock, lifecycle, frame cache. Optional,
                          separately installed. Native only via its own peers.
@pictor-sdk/video-ui          controls. Public APIs only. (M3 — not this milestone.)
```

- **`renderVideoFrame` is the single render path.** It takes a project, a time,
  and a map of already-decoded frames, and draws. It never decodes and never
  waits, so export can call it with frames fetched at whatever pace it likes and
  preview can call it with whatever arrived this vsync. Preview-vs-export differs
  only in scale and source of frames, never in scene meaning — invariant 1.
- **The adapter implements `video-core`'s existing contracts** — `VideoDecoder`,
  `PlaybackClock`, `VideoRuntime` — which were declared in M1 for this. The
  clock decision above changes only which `PlaybackClock` ships, so A can be
  built now and B or C added later as a second implementation without touching
  the renderer or the core.
- **Frame cache**: bounded, keyed by `(sourceDescriptor, generation)`. A seek or
  a source change bumps the generation, so in-flight frames from before it are
  dropped on arrival rather than drawn. That is the mechanism for "no old frame
  flash", and it belongs in the adapter, not the example.
- **Nothing per-frame goes through React or history.** Frames land in a
  Reanimated shared value read by the Skia render loop; the document is never
  written during playback. Consistent with what Milestone 2 established for
  gestures.

### Rejected alternatives

| Rejected | Why |
| --- | --- |
| `expo-video`'s `VideoView` for preview | It renders into its own native view. Frames cannot reach the Skia canvas, so overlays could not composite over video and preview would stop being export — invariant 1. Usable only as a clock, and `expo-audio` is the smaller dependency for that |
| Decoding in JS (WASM/`mp4box`) | Rules out hardware decode, puts frame work on the JS thread, and contradicts the brief |
| Making `@pictor-sdk/video-core` aware of frames | It must run in plain Node. Frames are `SkImage`; the contracts already keep them the adapter's business |
| Extending `@pictor-sdk/skia`'s `renderDocument` to video | Two document models with different time semantics behind one function. `video-skia` keeps the split the packages already have |
| Using `useVideo` directly in `video-skia` | It owns a clock, a loop and a looping policy, and assumes one video. A timeline needs frames from the clip under the playhead and a seam handover; `Skia.Video` is the right level to build on |
| Frame cache in the example | The brief forbids it, and rightly: the example is a host |

## Spike results — Pixel 7, release APK, 2026-08-29

Run on `35041FDH200554` (Android 17, API 37) from a bundled ARM64 release
build. Fixtures generated with ffmpeg: 1080×1920 30fps, burned-in frame
counters, second-boundary beeps, and a long-GOP variant. No personal media.

| ID | Question | Result |
| --- | --- | --- |
| **S6** | Does a native-buffer pointer round-trip? | **PASS.** Type is `bigint`; `MakeImageFromNativeBuffer` returned a valid 64×64 `SkImage` and the process stayed up |
| S1 | 1080p decode pace | **Not measurable** — see below |
| S2 | `seek()` cost vs GOP | **Not measurable** |
| S3 | Wall-clock drift over 5 min | **Not measurable** |
| S5 | Two decoders live at once | **Not measurable** |
| S7 | Bad and remote sources | **Not measurable** |

### S6 passed, and it is the one that mattered

The seam Option C depends on is real on device. A Pictor-owned decoder can
produce a buffer natively, pass its address as a `BigInt`, and get an `SkImage`
that draws through the ordinary composition path — no Skia fork, no patch. [OBS]

### `Skia.Video` is unusable on Android in the pinned version

Every Video-based measurement is blocked by an **unconditional process abort**.
Tombstone, `/data/tombstones/tombstone_02`: [OBS]

```
Abort message: 'terminating due to uncaught exception of type std::runtime_error:
                Unable to retrieve jni environment. Is the thread attached?'
pid: 17412, tid: 17472, name: hades
  #04 std::terminate()
  #05 librnskia.so
  #06 RNSkia::RNSkAndroidVideo::~RNSkAndroidVideo()+76
  #07 RNSkia::JsiSkWrappingHostObject<shared_ptr<RNSkVideo>>::~JsiSkWrappingHostObject()+68
  #08 libhermes.so   ← GC finalizer
```

`~RNSkAndroidVideo` calls JNI. Hermes' **concurrent GC thread — `hades` —**
finalizes the host object, that thread is not JNI-attached, the destructor
throws, and a throwing destructor terminates the process. Video decoding does
start first (`mediaserver`/`mediaswcodec` appear in the log), so this is not a
decode failure; it is a lifetime bug in the binding, and it fires whenever the
GC collects a `Video` rather than at a moment the caller controls.

> **[OBS] This turns the M2 decision from a preference into a necessity.** The
> fallback option in this document — build on `Skia.Video` and accept
> wall-clock sync — is not available on Android at all. A Pictor-owned decoder
> is now the only route, which is the option already chosen for other reasons.

It also hands the adapter a hard design rule: **nothing that touches JNI may run
in a destructor reachable from Hermes' GC thread.** Release has to be explicit,
on a thread we attach, with the JS wrapper holding no JNI-touching finalizer.

### `minSdk` must be at least 26

`NativeBuffer.MakeFromImage` first failed with "HardwareBuffers are only
supported on Android API 26 or higher! Set your minSdk to 26 (or higher)". [OBS]
Skia compiles its `AHardwareBuffer` path out below API 26 and Expo SDK 54
defaults `minSdkVersion` to 24, so the device's own API level is irrelevant —
what matters is what the app was compiled against. S6 passes only with
`android.minSdkVersion=26`.

**This is a constraint Pictor must publish**, not a spike detail: any host using
Pictor video needs minSdk 26, and the adapter should fail with that sentence
rather than a null image.

### One trap, recorded so the lab does not repeat it

Fixtures pushed with `adb push` to `/sdcard/Android/data/<pkg>/files` are owned
by `shell`, and `MediaExtractor` failed on **every** source — valid, missing and
malformed alike — with `Permission denied`. That is indistinguishable from
"Skia cannot open this file" at the JS boundary, and it cost a build cycle. The
fixtures now ride in the APK as raw resources and are read through the app's own
`ContentResolver`.

## What a spike still cannot answer

Decode pace, seek cost, drift and cache memory are **still open**, and are now
questions about *our* decoder rather than Skia's — they cannot be measured until
it exists. The spike answered the one that gates the design (S6) and removed the
option that would have avoided the work (`Skia.Video`), which is what a spike is
for.

## Superseded — what still needed a device spike

None of these can be settled by reading source, and each is [UNVERIFIED]:

- Cost of `seek()` on the UI thread for a typical GOP, which decides whether
  scrubbing needs a coarser preview path.
- Whether `nextImage()` keeps pace with a 1080p clip inside one vsync.
- Actual A/V drift over five minutes on Android under option A — the number that
  decides whether A is shippable with documented limits or not shippable.
- Memory ceiling for a bounded cache of `makeNonTextureImage()` copies.
- Behaviour of a second `Skia.Video` opened at a clip seam: whether both can be
  live briefly, which the seam handover depends on.

## Decision

**Option C — a Pictor-owned native decoder — with a device spike first.**
Recorded 2026-08-29; the recommendation in this document had been A, and was
overruled deliberately.

The reasoning that carries it: C is the only option meeting the brief on both
platforms, and it is the only one giving **random-access `frameAt(sourceTime)`**
rather than a stream you pull from. Every hard requirement in M2 —
frame-stepping, exact seam handover, no stale frame after a seek, trim windows —
is easier against random access than against `nextImage()`, so the cost buys
more than A/V sync alone. `MakeImageFromNativeBuffer` means it needs no fork,
and CLAUDE.md permits native code in a separately installed adapter, which is
where it goes.

The spike still runs first, because several of its answers shape the native
design rather than merely validating Skia's:

| | Question | Why it still matters under C |
| --- | --- | --- |
| S6 | Does the native-buffer pointer round-trip? | **Decides whether C is possible at all.** Run first |
| S1 | 1080p decode pace, and cost of `makeNonTextureImage` | Sets the frame budget our decoder must beat, and the cache's copy cost |
| S2 | `seek()` cost against GOP length | Tells us whether `frameAt` must be async off the UI thread — almost certainly yes |
| S3 | Wall-clock drift over five minutes | Quantifies what C is being built to fix, so the fix can be shown to work |
| S4 | Memory for a bounded cache of frame copies | Same ceiling applies whoever decodes |
| S5 | Two decoders live at once | A seam handover needs the next clip primed before the current one ends |
| S7 | Missing, malformed and remote sources | The failure paths the lab must handle |

## M2C results — UI-runtime playback, Pixel 7, release APK, 2026-08-29

The frame path moved entirely onto the UI runtime: one `useFrameCallback`
worklet reads the native media clock, selects the due frame, builds its
`SkImage` and retires the previous slot. No `requestAnimationFrame`, no bridge
call, no React render and no disposal on the JS thread.

### Three defects that each stopped playback dead

Each was silent — every control reported success while nothing worked.

1. **`useFrameCallback(cb, enabled)` never re-arms.** The hook registers the
   closure it is given once. Passing `enabled`, which was `false` until the
   player was prepared, produced a callback that never ran; capturing
   `controller` baked in the `undefined` from first render. Nothing was ever
   drawn. Found by declaring the identical worklet in app code as a control:
   it counted 1556 UI callbacks while the library's counted 0. Both hypotheses
   that seemed more likely — a missing babel worklet transform, and two copies
   of Reanimated — were checked against the bundle and refuted first: the
   worklet was compiled (`__workletHash`, `__initData`, `__closure` all
   present) and both call sites resolved to the same module id.

2. **The input pacing gate latched shut.** It was reopened only by the
   `positionUs` setter, which JS used to write per frame. With JS off the frame
   path nothing re-evaluated it: holding an input buffer means no input is fed,
   so no output arrives, so nothing wakes the decode thread to notice the
   playhead has moved. Decoding stopped at 8 frames while audio ran on.

3. **Retired buffers were never returned.** `drainRetired()` was called only
   from the codec's output callback and the reader's image callback — both
   downstream of the frames it was supposed to unblock. The renderer retires
   slots on the UI runtime but only the decode thread may close an `Image`, so
   the producer ran out of buffers and stopped.

(2) and (3) are the same mistake: a wake-up that is downstream of what it
unblocks. Both are now served by one self-rearming housekeeping tick on the
decode thread, which re-posts only while input is retained or images are held.

### Measurements

| Gate | Result |
| --- | --- |
| Steady offset, 90 s, n=389 | p50 18.9 / **p95 33.5** / p99 35.4 / max 42.7 ms |
| Steady offset, 5 min, n=1207 | p50 21.5 / **p95 34.9** / p99 37.1 / max 42.7 ms |
| One frame at 30 fps | 33.3 ms |
| Frames, 5 min clip | 9000 decoded / 9000 expected, 0 evicted, 0 gen-flushed |
| Decode | p50 0.5 / p95 1.0 ms |
| Acquire latency | 0.2 ms |
| Acquire → visible | 0.1 ms |
| Ownership ledgers | balanced throughout (`img 8996/8994` + 2 held) |
| Fatal logs | none |

**p95 is one frame.** The distribution is close to what pure frame
quantisation predicts: presenting the newest frame whose pts has passed makes
the shown frame on average half a frame old, giving p50 ≈ 16.7 and p95 ≈ 31.6.
There is no systematic lateness left on top of that, so the remaining offset is
not something presentation policy can improve without showing frames early.

### Open failure: native heap grows ~1.07 MB/s and is not reclaimed

This gate fails and the cause is **not identified**. Measured slopes:

| Condition | Slope |
| --- | --- |
| Playing, images on | 1.07 MB/s (34 → 130 MB in 90 s) |
| Playing, `SkImage` creation disabled | 0.36 MB/s |
| Paused — decoder idle, `select()` returning −1 | 0.77 MB/s |
| No controller mounted, so no Skia `<Canvas>` | flat |

`release()` returns ~1 MB of 282 MB. EGL and GL mtrack are flat (77 / 86 MB),
so it is malloc, not a GPU cache. The growth tracks UI ticks rather than
decoding.

Three hypotheses were tested and **all three refuted**:

- *Per-frame host functions.* `SessionHostObject::get()` builds a fresh
  `jsi::Function` per property read, four per frame. Caching them per runtime
  changed the slope by nothing (1.07 before and after) and crashed on Hermes'
  `hades` GC thread, because a cached `jsi::Function` outlives its runtime's
  collection. Reverted.
- *Per-tick host-object re-wrap.* Reading the controller out of a shared value
  each tick was removed in favour of capturing it in a component mounted only
  once the controller exists. No change. (An intermediate run appeared flat and
  was not: the stage container collapsed without its canvas, the taps missed,
  and the app was idle. A flat heap and a dead pipeline look identical.)
- *Property reads.* Ten extra host-object property reads per tick did not raise
  the slope (0.30 MB/s against a 0.77 MB/s baseline), so property access is not
  the mechanism.

The one condition that is genuinely flat is having no Skia `<Canvas>` mounted,
which makes Skia's own per-frame render path the next place to look — outside
these packages. `RNSkia: updateAndRelease() failed` logs continuously during
playback at ~4.7/s, which is a failure path worth understanding but does not
match the per-tick rate.

**The leak drove Android to reclaim memory across the device twice**, killing
the example process and other applications. The debug cutoff in
`memoryGuard.ts` did not fire either time: it required 8 MB/s, calibrated
against an earlier 1.5 GB/60 s failure, and was blind to 1.07 MB/s. It now
trips on ~0.8 MB/s sustained over ten seconds with a 250 MB ceiling, with tests
pinning both the sensitivity and the plateau cases. **Do not run long playback
on a device until the leak is found.**

### Not yet run

The remaining endurance gates — full seek matrix, 20 create/play/release,
20 create/seek/release, background/resume, rate changes, ledgers to zero after
release — were stopped when the process was killed mid-run. They should follow
the leak fix, not precede it.

## Factorial isolation of the heap slope — Pixel 7, 2026-08-29

Three hypotheses had been refuted one at a time, each costing a rebuild. This
runs the whole factorial from one build: nine conditions differing in exactly
one thing, same mounted layout, same 45 s window, same prepared pipeline.
`apps/example` → Video Isolation Lab. Results go to logcat under `[ISO]`.

| Condition | dec/s | ticks/s | MB/s | KB/frame |
| --- | ---: | ---: | ---: | ---: |
| 1 static canvas, no frame callback | 0 | 0 | 0.020 | — |
| 2 empty frame callback, no canvas | 0 | 61.9 | 0.006 | — |
| 3 empty callback + static canvas | 0 | 60.0 | 0.032 | — |
| 4 controller captured, never accessed | 0 | 60.2 | 0.030 | — |
| 5 host-object property reads only | 0 | 60.1 | 0.058 | — |
| 6 host-object methods called | 0 | 60.1 | 0.034 | — |
| 7 one imported image held | 0 | 60.1 | 0.049 | — |
| 6 with sustained decoding | 30.2 | 60.1 | 0.030 | **1.0** |
| 8 full presentation, playing | 30.2 | 61.0 | **0.777** | **26.4** |
| 9 as 8, imports cached per buffer | 30.2 | 31.0 | **0.288** | **9.6** |

Canvas, frame callback, controller capture, property resolution, method
invocation and image retention are all cleared. The entire slope is
`MakeImageFromNativeBuffer` called once per frame.

**This settles the HostObject question.** Conditions 5 and 6 measure the whole
property-and-method surface — including sustained decoding — at ~1.0 KB/frame,
against 26.4 for the image import. Redesigning `get()` to avoid manufacturing
host functions would address about 4% of the problem, so it was not done.
Caching `jsi::Function` values in the shared host object is separately unsafe:
it was tried earlier, changed the slope by nothing, and crashed on Hermes'
`hades` collector because the same object materialises in more than one runtime.

### Allocation-site evidence

`<profileable android:shell="true"/>` on the release build, then heapprofd via
Perfetto and `trace_processor`.

`apps/example/android` is generated and gitignored, so that manifest line is
not committed and a prebuild drops it. To profile again, add it inside
`<application>` in `apps/example/android/app/src/main/AndroidManifest.xml`,
then:

```
adb push heap.cfg /data/misc/perfetto-configs/heap.cfg   # not /data/local/tmp: traced cannot read it
adb shell perfetto --txt -c /data/misc/perfetto-configs/heap.cfg \
  -o /data/misc/perfetto-traces/heap.pftrace
adb pull /data/misc/perfetto-traces/heap.pftrace
curl -LO https://get.perfetto.dev/trace_processor && chmod +x trace_processor
```

with a `heapprofd_config` naming `process_cmdline: "dev.pictor.example"`. Net unfreed over 20 s of playback, 14 MB, with
this stack dominating:

```
worklets AnimationFrameQueue.executeQueue → AnimationFrameCallback::onAnimationFrame
  → worklets::runOnRuntimeGuarded → hermes (the worklet body)
    → RNSkia::JsiSkImageFactory::MakeImageFromNativeBuffer
      → RNSkia::OpenGLContext::MakeImageFromBuffer
        → RNSkia::MakeGLBackendTexture(GrDirectContext*, AHardwareBuffer*, …)
          → gles_texture_egl_image_target_texture_common
            → gles_texturep_replica_set_egl_template
              → gles_texturep_replica_create_surface_data   [libGLES_mali]
```

Every import wraps the *same* recycled buffer in a fresh GL texture, and the
Mali driver's per-texture surface data accumulates. Bucketed by stack, per 20 s:

| Bucket | Uncached | Imports cached |
| --- | ---: | ---: |
| `MakeGLBackendTexture` | 5 MB | 2 MB |
| draw-time vertex copy (`gles_vertexp_copy_client_buffers`) | 7 MB | 2 MB |
| other | 1 MB | 1 MB |

Caching helps the draw bucket too: a stable texture per buffer is also what
lets Skia keep per-texture state across draws.

### The fix, and what it leaves

`useVideoFrame` now imports one `SkImage` per native buffer, keyed by address,
and reuses it. The reader recycles a fixed pool, so the cache held **nine**
entries for a 1080p clip regardless of length, against one import per frame
before.

Reuse is correct, and was verified rather than assumed: a cached image whose
buffer has been rewritten displays the new frame — the texture samples the
buffer. The isolation harness drew a live, advancing frame throughout.

Measured on the real playback path over 60 s: offset p50 18.6 / p95 34.0 /
p99 35.9 / **max 36.1 ms** (was 42.7), 1920 frames in 63.7 s, nothing evicted,
ownership ledgers balanced, no fatal logs. Sync is unaffected.

**The plateau gate still fails.** Steady growth is ~0.35 MB/s, down from 1.07.
The residue is the two smaller buckets above, both inside `librnskia` and the
Mali driver rather than this repository. Per-frame allocation on our side is
1.0 KB. No long soak has been run while growth remains unbounded.

## Cache lifetime and the plateau gate — Pixel 7, 2026-08-30

### Coordinated teardown

`useVideoFrame` returns `shutdown(): Promise<void>`. The host awaits it before
releasing the player, because React effect cleanup cannot express this ordering:
the stage and the player are siblings, not parent and child, and the disposal
happens on a different thread from the release. Order, UI runtime first:

1. stop the frame callback (`active`), so no tick can run during teardown
2. clear the displayed `SkImage`, so the canvas stops referencing it
3. dispose every cached image, exactly once
4. retire the displayed slot

then, on the decode thread, `VideoDecoder.release()` drains retirements,
flushes every held `Image` and `HardwareBuffer`, and frees the reader, codec,
extractor and session.

The cache rules live in `frameCache.ts` — pure, and tested in Node rather than
inferred from a device: bounded by unique addresses, one import per address,
a session change disposes the previous session's images so a recycled address
can never return another source's buffer, and `disposeAll` is idempotent so an
unmount racing an explicit shutdown cannot dispose anything twice. A closed
cache refuses to import, so a tick arriving mid-teardown leaks nothing.

### A seek crash the gate caught

Five seeks in a row killed the process:
`java.lang.IllegalStateException: index 3 is not owned by client`, thrown by
`getInputBuffer` on the decode thread. `MediaCodec.flush()` reclaims every input
index the client holds, and in asynchronous mode a callback carrying a pre-flush
index can still be dispatched afterwards. Retained indices now carry the codec
epoch and are dropped when it moves on, and `feed` treats an index as a claim
rather than a fact. Unrelated to the image cache; exposed by testing it.

### Lifetime gates

| Gate | Result |
| --- | --- |
| Unmount while playing | passes, no fatal |
| Unmount while paused | passes, no fatal |
| Seek matrix with a cached buffer displayed | passes, content correct at the target |
| Repeated mount/unmount ×8 | passes, ledger balanced every time |
| Cache bounded by live buffer addresses | 9–10 entries, whatever the clip length |
| Every cached image disposed exactly once | pinned by unit test |
| Address reuse across sessions | pinned by unit test |

Every `[LEDGER]` line at release: `imgA == imgC`, `bufA == bufC`, `held=0`,
`retained=0` — including after a five-minute soak at `imgA=imgC=8990`.

### Five-minute guarded soak

Sampled every 10 s with liveness alongside, so a stopped pipeline cannot pass
as a plateau. Decoded climbed ~30/s and ticks ~90/s throughout; cache stayed 9.

**Native heap plateaus, and the shape is a sawtooth rather than a line** — it
rises for ~100 s, drops sharply (109 → 89 MB at t=150, again at t=280), and
repeats. Post-warm-up (t ≥ 120 s): min 87.2 MB, max 106.7 MB, range 19.5 MB,
**overall slope −0.064 MB/s**. Peak 106.7 MB, well under the 250 MB cutoff.
Rolling 30 s slopes swing between +0.31 and −0.58 MB/s and average out.

This corrects the earlier "~0.35 MB/s residue": that was a 60-second window
that happened to sit on a rising phase. A sawtooth needs a window longer than
its period, and 60 s was not.

EGL (398 960 kB) and GL (~22 400 kB) were **flat for the whole five minutes**.

### What still does not come back

Bounded during a session is not the same as returned after one. After
coordinated release and a short idle, against a fresh launch:

| | fresh | after release + idle |
| --- | ---: | ---: |
| Native Heap PSS | 13.8 MB | 90.7 MB |
| Native Heap Alloc | 17.1 MB | 69.6 MB |
| EGL mtrack | 20.7 MB | 357.5 MB |
| GL mtrack | 8.5 MB | 11.0 MB |

The ownership ledgers are exactly balanced, so this is not a lost `Image` or
`HardwareBuffer`. Two candidates, neither yet measured: Skia's `GrDirectContext`
resource cache holding the textures the disposed images used, and the allocator
retaining freed pages.

The EGL figure also suggests the pool is simply oversized: `MAX_IMAGES = 24` at
1088×1920 RGBA is ~200 MB of `ImageReader` buffers on its own, and the
presentation ring only uses about twelve. Worth sizing deliberately, with its
own measurement, rather than assuming.

The three controls (cycling ordinary images, cycling cached native-buffer images
without decoding, decoding while holding one image) were **not run**: they exist
to explain continued linear growth, and growth after warm-up is not linear.

## Post-release retention — Pixel 7, 2026-08-30

Balanced ownership ledgers were never going to settle this: they cover Pictor's
own references, and EGL, Skia and driver caches sit outside them. The question
is whether what the process keeps after a session is reusable high-water memory
or grows with every session.

Five sessions, each: prepare → 30 s play → UI shutdown (canvas still mounted) →
release (canvas unmounted) → navigate away → background → idle. Native heap,
EGL, GL and total PSS at every step, each preceded by a liveness read.

**Additive.** Retained EGL after each session: 34.9, 61.9, 88.8, 115.7,
142.7 MB — **+26.9 MB per session, dead linear**. Peaks track it exactly
(75.4 → 183.1 MB). Native heap drifts +1.5 MB a session; peaks stay flat at
51–56 MB. Every ledger balanced: `imgA == imgC`, `bufA == bufC`, `held=0`.

The size names the cause: 27 576 kB ÷ 9 cached images = 3 064 kB each, which is
1088×1920 at 1.5 bytes per pixel — one YUV420 buffer per imported image. Each
session strands exactly the textures it imported.

### The control

The same protocol with image import disabled and everything else identical:

| | imports on | imports off |
| --- | ---: | ---: |
| retained EGL drift per session | **+26.9 MB** | **+0.0 MB** |
| retained EGL | 34.9 → 142.7 MB | 8.0 MB, flat |
| retained native drift per session | +1.5 MB | +2.1 MB |

`Skia.Image.MakeImageFromNativeBuffer` strands its EGL memory permanently, and
`dispose()` does not reclaim it. The native drift is the same with and without
imports, so it is something else and is small.

Deferring disposal until the canvas had re-rendered without the image — two
frames, with a timeout — was tried on the theory that Skia still referenced it.
It changed the figure by nothing: +26.9 MB per session either way. The ordering
is still correct and was kept; it just is not the cause.

### Pool sizing

Measured at 12, 14, 16 and 24 against continuous 30 fps playback plus a seek
burst:

| pool | ready depth | max held | evicted | decoded | peak EGL | peak native |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 12 | 7 | 10 | 0 | 1353 | 80 304 kB | 62.0 MB |
| 14 | 7 | 10 | 0 | 1353 | 80 304 kB | 62.2 MB |
| 16 | 7 | 10 | 0 | 1348 | 80 304 kB | 62.2 MB |
| 24 | 8 | 10 | 0 | 1354 | 80 304 kB | 62.3 MB |

**Peak EGL is identical at every size**, because `ImageReader` allocates buffers
as they are needed rather than up front. An earlier note here guessed that 24
slots cost ~200 MB of buffers; that was wrong, and this replaces it. Pool size
is a ceiling, not an allocation.

The default is now **16**: six over the measured maximum ownership of ten, four
over the ring's twelve. Not 24, which was only ever an unchecked number.
`prepare(uri, { maxImages })` makes it explicit for hosts that want to tune it.

(The p95 column from this sweep is not reported: the seek burst is part of the
run, so those samples include seek discontinuities and are not a sync
measurement.)

### Consequence

Per the decision rule, retained memory increasing per session is a leak, so the
twenty-cycle and endurance gates are **not** run. The leak is upstream of this
repository — inside `librnskia`'s native-buffer import and the Mali driver — and
is bounded per session but unbounded across them: roughly 27 MB per prepared
clip on this device.

What is not yet tried, and is the next thing to try: a single persistent
external texture. Decoding into one `SurfaceTexture` and sampling it, instead of
importing an `SkImage` per `AHardwareBuffer`, would make the import count one
per process rather than nine per session. It needs a way to hand Skia an
external OES texture, which the pinned RN Skia API does not expose, so it is a
real spike rather than a small change.
