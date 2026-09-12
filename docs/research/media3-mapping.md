# Pictor ↔ Media3 mapping

Written before implementation, per the M2E brief. Nothing here is built yet.

## Why Media3

The custom decoder reached one-frame synchronisation and frame-complete
playback, and cost three slices of work on codec pacing, buffer ownership,
async-mode flush races and a GL memory leak — none of which is Pictor's problem
to solve. Media3 owns those, including per-device codec workarounds we have no
way to accumulate.

What made the switch possible is the external-OES proof: Media3 needs a
`Surface` to render into, and a `SurfaceTexture` is one. See
`video-external-oes.md`.

## Version and compatibility

**Implementation version for Expo SDK 54: 1.9.4.** It is the last release that
builds against `compileSdk 35`, which is where the adapter sits; 1.10.0 raised
the floor to 36. **1.11+ is a future evaluation**, to be taken when Pictor
targets an Expo SDK that compiles against 36 — not before, and not by raising
`compileSdk` on its own.

Only `media3-exoplayer:1.9.4` is installed. `media3-transformer` and
`media3-effect` arrive when export and effects actually use them; every artifact
is weight an optional adapter's consumers pay for. All Media3 artifacts move
together, pinned through one `ext.media3Version`.

Latest stable at the time of writing is 1.11.0, all modules moving together.

| | value | note |
| --- | --- | --- |
| Media3 stable | 1.11.0 | one version across every module |
| `minSdk` | 23 | below our adapter's 29 |
| `minCompileSdk` | **36** | 1.10.0 raised it; 1.9.4 still allows 35 |
| Our adapter `compileSdk` | 35 | must go to 36 for ≥1.10.0 |
| Our adapter `minSdk` | 29 | set by `AHardwareBuffer` usage, may be relaxable |
| AGP floor | 1.0.0 | not a constraint |

Two decisions this forces, both to be taken deliberately:

- **1.11.0 with `compileSdk 36`, or 1.9.4 at `compileSdk 35`.** `compileSdk` is
  a build setting of the optional adapter, not a pinned dependency, so raising
  it does not touch React Native, Skia, Reanimated or Worklets. It does raise
  the AGP/build-tools a consumer needs.
- **`minSdk` may be able to fall back to 23.** The 29 floor exists for
  `AHardwareBuffer`'s `USAGE_GPU_SAMPLED_IMAGE` overload, which the OES path
  does not use — `SurfaceTexture` is API 11. Worth revisiting once the
  `ImageReader` route is gone, since it widens the addressable device range.

Expo SDK 54 pins are untouched: Media3 is an Android library dependency of an
optional package, not a React Native module. Image-only packages
(`core`, `skia`, `ui`, `luts-classic`) gain nothing and change in no way.

## Mapping

| Pictor concept | Media3 primitive | Gap / custom work |
| --- | --- | --- |
| `VideoClip` | `MediaItem` / `EditedMediaItem` | Normalised 0..1 transforms are ours; Media3 works in pixels and its own crop/scale effects. Translation both ways, and `sourceIn`/`sourceOut` → `ClippingConfiguration` in microseconds. |
| Sequential clips | `EditedMediaItemSequence` / `Composition` | Pictor keeps clip identity, ordering, history and undo. Media3 sequences have no stable IDs, so a Pictor-ID ↔ index map is needed and must survive reordering. |
| Playback | `CompositionPlayer` | The OES `Surface` bridge, and translating `Player.Listener` state into Pictor's playback model. Media3 owns the clock — Pictor stops deriving one. |
| Music / voice / effects | Separate sequences, `AudioProcessor` | Catalogue and recording UI are host concerns and stay outside. Ducking and mixing levels map to processors; per-clip gain does not exist as such and needs building. |
| Filters (LUTs, adjustments) | `Effect` / `GlEffect` | The hard one. Pictor's image pipeline is Skia; Media3's is GL. Preview through Skia and export through Transformer would be two implementations of one look — exactly what invariant 1 forbids. Either the LUT becomes a `GlEffect` used by both, or export composites through Skia. **Decide before building filters.** |
| Text / image / drawing overlays | `OverlayEffect`, or Pictor's Skia overlay | Interactive overlays stay Skia — they are gesture-driven and share the image editor's renderers. Export needs the same result, so the same question as filters. |
| Export | `Transformer` | Preview/export parity is the acceptance bar, as it already is for images. |

## Ownership

**Pictor**: `VideoProject`, commands, history, serialization; the React Native
timeline and UI; text, stickers, drawing and plugins; the translation layer; and
Skia composition of interactive overlays.

**Media3**: codecs; audio/video synchronisation; buffering and source loading;
clip playback and transitions; audio mixing and export primitives; device
workarounds.

**No Media3 type crosses Pictor's public API** — not in `@pictor-sdk/video-core`,
not in hooks, not in serialized documents. The adapter converts at its edge, as
it does now for `MediaCodec`.

## Risks worth naming now

1. **Filter parity is unresolved** and is the largest architectural question.
   It should be settled before filters are built, not after.
2. **`CompositionPlayer` is younger than `ExoPlayer`.** If seamless clip
   sequencing misbehaves, the fallback is `ExoPlayer` per clip with Pictor
   handling seams — which is why the two-lane prewarm design still matters.
3. **Frame-accurate seeking** is a Pictor requirement; Media3 seeks to sync
   samples by default and needs `SEEK_PARAMETERS`/`setSeekParameters` tuning.
4. **We lose the timing instrumentation** that took several slices to build.
   Keeping the custom decoder as a comparison harness is what makes the
   replacement checkable rather than assumed.

## First proof, then stop

One local H.264/AAC clip; visible OES/Skia output; audio synchronised by Media3;
play, pause, seek to zero and non-zero, resume, speed; no per-frame JS; five
sequential player sessions with non-additive EGL memory — measured the same way
the custom decoder was, so the numbers are comparable.

The custom decoder stays as a comparison harness, not a production backend, and
is removed only once Media3 matches or beats it on synchronisation, seeking,
lifecycle and memory.

## One-clip proof — Pixel 7, Media3 1.9.4, 2026-08-30

ExoPlayer decodes into the persistent `SurfaceTexture`; the UI runtime pulls
each frame into one external texture and one `SkImage`; Skia composes. JS sends
controls and reads a 4 Hz snapshot, and does nothing per frame.

```
ExoPlayerImpl: Init [AndroidXMedia3/1.9.4] [panther, Pixel 7, Google, 37]
MediaFocusControl: requestAudioFocus() ... USAGE_MEDIA/CONTENT_TYPE_MOVIE
```

| Gate | Result |
| --- | --- |
| Local H.264/AAC, first frame and continuous playback | `A 0145 / 00:00:04.833`, 1080×1920, 145 frames pulled |
| Clip audio | plays; **audio focus requested and granted**, which the custom backend never did |
| Pause / resume | passes |
| Seek to zero and non-zero | passes |
| Rate 0.5× / 2× / 1× | passes |
| Background / resume | passes, EGL unchanged across it |
| Source replacement | `L 00118`, duration 300 s, **no stale frame** from the previous clip |
| Five sequential sessions | **EGL 89 496 kB, identical every session** |
| One texture / one `SkImage` | texture id `1` throughout, across sources and sessions |
| Fatal or native errors | none |

**EGL is non-additive**, which was the whole point: nothing is imported after
the first frame, so there is nothing to strand. It drops to 52 728 kB after the
final release.

Native heap grows about **2.9 MB per session** (66.6 → 78.1 MB over five) and is
not reclaimed on release. That is far smaller than the 26.9 MB per session the
`ImageReader` route leaked, and it is not zero — it should be attributed before
this is called finished.

### Two things worth knowing

`SurfaceTexture.timestamp` is **not** the clip's presentation time. It reads
~1 235 577 s here: a system monotonic clock, not media time. It is useful for
ordering and latency, and Pictor's position must come from the player. The
renderer reports it as a diagnostic only.

A worklet calling another worklet **in the same module** is not reliably
captured into the serialized closure. `textureTransform` called a private
`plain()` helper and failed on the UI runtime with a bare "undefined is not a
function"; inlining it fixed it. Exported worklets across modules of the same
package do work — `useVideoFrame` calls `frameCache`'s — so the rule is not
simply "no cross-function calls", and an error boundary in the example is what
made the difference visible at all.

### Still to do before the custom backend is deleted

Synchronisation was not measured against the custom player's decomposition —
offset p50/p95 with the same instrumentation. That comparison is the stated bar
for removing it, so the custom `MediaCodec`/`AudioTrack` backend stays as a
comparison harness until then.

## Synchronization decomposition — Media3, Pixel 7, 2026-08-30

`SurfaceTexture.timestamp` is not media time; it is a monotonic release stamp
and read as ~1 235 577 s. The clip's presentation time exists only on Media3's
side, so `VideoFrameMetadataListener` now records `presentationTimeUs` and
`releaseTimeNs` into `FrameClock`, and the renderer takes one entry per frame it
consumes.

The pairing is positional — the listener fires immediately before each frame is
released, and `onFrameAvailable` follows in the same order — and **generation
aware**. A seek, a source change or a release bumps the generation and discards
everything queued, so a new frame is never paired with the previous clip's
timestamp. When nothing of the current generation is queued the renderer
publishes −1 rather than a stale pairing.

### Steady state, 5-minute fixture, 95 s window

| | custom backend | Media3 |
| --- | ---: | ---: |
| n | 252 | 382 |
| p50 | 18.6 ms | **16.0 ms** |
| p95 | 34.0 ms | 38.0 ms |
| p99 | 35.9 ms | 42.3 ms |
| max | 36.1 ms | 44.3 ms |

One frame at 30 fps is 33.3 ms. Media3 is **better at p50 and worse in the
tail**: p95 is 1.14 frames against the custom backend's 1.02.

**This is not yet a clean like-for-like comparison, and should not be read as
one.** The custom backend compared its own native audio clock against the
displayed pts with no thread hop. The Media3 figure reads `player.currentPosition`
through a `main.post` and a latch, so the position is sampled later than the
frame it is compared against, and some of the tail is that measurement rather
than playback. Removing that artifact — sampling the position on the player's
thread alongside the metadata callback — is the next step before deciding
whether the tail is real.

### Seek and source change

Correct, and observably so. After seeking to zero the renderer showed
`L 00097 / 00:00:03.233` with position 3.146 s and displayed pts 3.167 s at
generation 2 — the new clip's time, not the 102 s it had been playing. No stale
pairing survived the transition.

The tail did widen across the seek (p95 38.0 → 49.3 ms, max 44.3 → 61.0 ms) with
only three transients counted, so the 1.5 s settle window is **too short for a
seek**. Either the window is wrong or post-seek convergence is genuinely slower;
that is unresolved and the numbers above are the pre-seek steady state.

### Timed overlays

They can use the published position: `state().positionUs` is Media3's clock and
`displayed pts` is the frame actually on screen, both in microseconds, neither
derived from `SurfaceTexture.timestamp`.

### One bug worth keeping

`FrameClock` is a Kotlin `object`, and its methods are not static without
`@JvmStatic`. Native code resolving them with `GetStaticMethodID` got null and
the process aborted with `JNI DETECTED ERROR IN APPLICATION: mid == null`, from
inside the animation frame callback. It is a hard abort with no Java stack, and
the message names the JNI call rather than the missing annotation.

## Phase 1B — making the comparison like-for-like

Three defects in the *measurement* were fixed. Each moved the numbers, and none
of them was in playback.

**1. The thread hop.** `state()` read `player.currentPosition` through a
`main.post` and a latch, so the position came from later than the frame it was
compared against. The player now publishes a `(positionUs, monotonicNs, rate)`
anchor from its own thread every 50 ms, and consumers extrapolate. Nothing on
the render path blocks, and `state()` no longer posts at all. This is the same
shape the custom backend used for its audio clock, which is what makes the two
comparable.

**2. The wrong instant.** The offset was `pts − position(at metadata arrival)`.
`VideoFrameMetadataListener` fires *before* the frame is released, so the
playhead at that moment is behind where it will be on screen: that measures
render-ahead, about two frames, and reads as a synchronisation error that is not
there. It is now `pts − position(at scheduledReleaseNs)`. Steady p50 fell from
65.4 ms to 26.9 ms on this change alone.

**3. Sub-sampling.** Offsets were read at 4 Hz, seeing one frame in seven and
understating the tail. Every frame's offset now goes into a ring the host
drains, so n is 2723 rather than 252 over the same window.

### Convergence instead of a fixed window

A transition opens a phase; the phase closes after `CONVERGED_RUN` = 8
consecutive samples inside one frame, with `MAX_RECOVERY_SAMPLES` = 600 as a
safety net that *marks* the phase rather than hiding it. Recovery duration and
worst transient offset are reported, not discarded.

It earned its keep immediately: before fix 2, `pauseResume` ran the full 600
samples and reported `600f/92ms!` — never converged. After, it reads
`8f/33ms`. A fixed 1.5 s window would have silently excluded both.

### Results, 5-minute fixture

| phase | n | p50 | p95 | p99 | max |
| --- | ---: | ---: | ---: | ---: | ---: |
| steady | 2723 | 26.9 | 41.7 | ~46 | 52.2 ms |
| pauseResume | 9 | ~23 | 32.5 | 32.5 | 32.5 ms |

Pairing health: **unpaired 0, stale 0, overflowed 0, queue high-water 2.** Every
consumed frame took exactly one sample; nothing was dropped or reused.

Custom backend, same fixture: p50 18.6 / p95 34.0 / p99 35.9 / max 36.1 ms.

### Honest status: not accepted yet

**Media3's steady tail is still worse, and I do not yet believe the number.**
The readout shows the instantaneous position and displayed pts 5 ms apart, while
the per-frame p50 over the same run says 26.9 ms. Two methods, one quantity, two
answers — so at least one is still biased.

The likely cause is the anchor. `player.currentPosition` does not advance
continuously; between its own updates it can return a value already behind real
time. Extrapolating forward from a stale anchor gives a position that is too
low, which inflates `pts − position` by exactly the sort of constant this looks
like — a p50 of 26.9 ms is 0.8 of a frame, and a correctly presented frame
should sit near zero, not near one frame.

Next step is to remove that bias before any verdict: compare against a clock
that is continuous by construction rather than a periodically-updated position,
and re-run both backends. **No compensation was applied** — nothing presents
frames early to improve the figure.

### Acceptance against the Phase 1B list

| Criterion | Status |
| --- | --- |
| No stale PTS across seek/source/release | **Pass** — generation-invalidated, `unpaired`/`stale` counted, verified on device |
| No blocking call in the render path | **Pass** — anchor is lock-free; the latch is gone from `state()` too |
| Tail explained or no materially worse | **Fail** — worse, and the residual is not yet explained |
| Seek convergence measured, not excluded | **Pass** — recovery frames and worst offset reported, timeout marked |

Pairing rules are covered by 16 JVM tests (`pnpm test:android`) for missing,
extra, reordered, stale, seek, source replacement, EOS, release and overflow.
Convergence is covered by 15 Node tests. The `@JvmStatic` requirement is pinned
in `FrameClock`'s own documentation and by the tests that would abort without it.

## Phase 1C — canonical clock validation

One sample per displayed frame, and one only. The readout and the percentiles
read the same `long[16]`, matched by a monotonic sample id; there is no second
calculation anywhere. Two views of one quantity disagreeing by 22 ms is how the
previous measurement bug hid.

A pairing bug was found while building it: `updateTexImage()` shows the **most
recent** queued frame, so when several are pending the renderer is not showing
the oldest. Pairing the oldest metadata would describe a frame nobody saw.
`take()` now drains to the newest and counts what it skipped as `coalesced`.

### The four timings, kept apart

Steady state, n=723, 5-minute fixture (p50 / p95 / max, ms):

| | p50 | p95 | max |
| --- | ---: | ---: | ---: |
| **scheduling** — position at `releaseTimeNs` vs PTS | 20.8 | 31.1 | 35.5 |
| **delivery** — frame-available minus release | 20.4 | 59.9 | 75.1 |
| **consumption** — UI consume minus frame-available | 8.9 | 15.1 | 39.9 |
| **display** — position at consumption vs PTS | 21.7 | 52.7 | 67.8 |
| anchor age at use | 70.3 | 93.1 | 120.3 |

**ExoPlayer schedules within one frame**: scheduling p95 is 31.1 ms against a
33.3 ms frame. That is the number describing what the player intends, and it is
good.

### The anchor is the limiting instrument

Measured, not assumed: `Player.currentPosition` changed on 485 of 549
publications, in steps averaging **51 ms** and reaching 83 ms, and went up to
82 ms without moving. The anchor was on average **70 ms old** when used.

Extrapolating from a value that coarse cannot resolve a 20–50 ms quantity. The
~27 ms "bias" chased in Phase 1B is consistent with anchor staleness rather than
playback, and no constant was fitted or subtracted to make it go away.

**So the exact display-offset percentile is unobservable through the stable
Media3 API.** `currentPosition` is the only continuous position the public
surface exposes, and it is quantised at roughly twice the resolution needed.
Media3 does hold a finer clock internally, and reaching it would mean private
internals, which is out of scope for production by policy.

### A caveat on delivery, which is partly instrument too

`deliveryUs` is measured from `onFrameAvailable`, and that listener is
registered without a handler, so it dispatches on the **main looper**. Its
timestamp therefore carries main-thread scheduling delay: some of the 20 ms p50
and the 59.9 ms p95 is that queue, not the buffer pipeline. Delivery is
plausibly a real contributor to the tail, but the present figure overstates it
and should not be optimised against until the listener is given its own handler.

### Verdict, and what Media3 is judged on instead

Per the fallback: with the exact percentile unobservable, Media3 is judged on
long-run drift, scheduling latency, seek and discontinuity correctness, audible
behaviour and lifecycle reliability. Scheduling is inside one frame; pairing is
exact (`unpaired 0, stale 0, overflowed 0`); seek and source change carry no
stale PTS; audio focus is handled, which the custom backend never did.

**M2 is not blocked on a diagnostic Media3 cannot expose.** The next step is
heap attribution, and the delivery-listener handler is a small fix worth making
first since it also removes main-thread work from the frame path.

### Comparison honesty

The custom backend cannot produce these four fields: it had no scheduled release
time and no separate availability stamp, so only its display offset is
comparable, and its clock was a continuously-extrapolated `AudioTrack` anchor
rather than a coarse position. Its p50 18.6 / p95 34.0 ms is therefore measured
against a *better* clock than Media3's, and the two tables are not identical
measurements of the same thing. Stated rather than presented as a like-for-like
win or loss.

## Native-heap attribution — Pixel 7, 10 sessions per configuration

Every line carries liveness (frames pulled, position advancing), so a
configuration that quietly stopped decoding cannot pass as bounded. The safety
cutoff was armed throughout and never tripped.

| configuration | native Δ / 10 sessions | EGL | GL | threads | liveness |
| --- | ---: | --- | --- | ---: | --- |
| ExoPlayer, no Surface | +9.3 MB | flat | flat | 40 | position advances, 0 frames — correct, there is no output |
| persistent OES, no playback | +15.1 MB | +3 MB once | +2.5 MB once | 42 | 1 frame per session |
| prepare/play/release, persistent OES | +31.2 MB | **flat** | **flat** | 43 | 616–683 frames per session |
| **process-scoped ExoPlayer reused** | **+13.5 MB** | **flat** | **flat** | 43 | 1290–1359 frames per session |

Two things are settled by this.

**The graphics side is done.** EGL and GL do not move across playback or reuse —
one step when the texture is first created, and nothing after. One texture id,
one `SkImage`, for every session. That is the persistent OES path doing exactly
what it was built for.

**The native growth is not ours.** It appears with *no surface, no texture and
no Skia at all* — 0.93 MB per session in a configuration that renders nothing.
Whatever it is, it is inside ExoPlayer's create/release cycle, not the
presentation path.

### Reuse plateaus; create/release costs more

Continuing the winning configuration to 80 sessions:

```
s00 122.6 MB   s10 102.5   s20 118.7   s30 125.0   s40 93.5 MB
EGL 52 728 kB and GL 21 472 kB unchanged throughout
```

Native oscillates in a 93–125 MB band and ends **below where it started**. That
is a sawtooth plateau, not linear growth, and it holds over 80 sessions with
4062 frames and 163 generations — with `unpaired 4` and `coalesced 1` in total.

Creating a player per session costs 3.1 MB/session against reuse's 1.35, and
reuse is the configuration shown to plateau. **Process-scoped ExoPlayer reuse
plus the persistent OES surface is therefore the architecture**, chosen from the
measurement rather than from preference.

Session state does reset across a rebind: every session decoded its own frames,
positions advanced from zero, and no stale frame appeared.

## M2 endurance battery — Pixel 7, Media3 1.9.4

| Gate | Result |
| --- | --- |
| 20× create/play/shutdown | passes, no fatals |
| 20× create/seek/shutdown — zero, near-end, rapid alternating | passes; native **128.9 → 117.9 MB**, EGL/GL flat |
| pause/resume ×10 | passes |
| background / foreground | passes, EGL returns to its plateau |
| audio focus loss and regain | passes — `requestAudioFocus` and `abandonAudioFocus` from our package via Media3's `AudioFocusManager` |
| 0.5× / 2× / 1× | passes |
| source replacement | passes, no stale frame |
| five-minute playback | passes — ran to `L 08999 / 00:04:59.967`, position 300.004 s of 300.000 s, 12 526 frames |
| one texture and one `SkImage` | texture id **1** throughout every gate |
| EGL / GL bounded | **flat across all of it** |
| fatal / native errors | **zero** |

Native heap over the five-minute run: 113 → 126 → 113 → 110 → 98 → 109 MB. A
sawtooth inside a band, ending below its peak, as in the attribution runs.

**Not covered, and not claimed:** a landscape fixture and a remote source. The
repository has only portrait local fixtures, so those two gates are outstanding
rather than passed.

One process note: adding the attribution row moved the seek and rate controls,
and the first attempt at those two gates tapped the row above. The results were
discarded and both gates re-run against coordinates re-read from the view tree.

## The display metric contradicts itself, and blocks M2 closure

On the five-minute run, over the same 8970 samples:

```
scheduling  12.0 / 21.6 / 37.3 ms      (p50 / p95 / max)
display    616.8 / 655.3 / 673.0 ms
```

Scheduling says ExoPlayer places frames well inside one frame — better than any
earlier run. The picture agrees: frame 08999 at 00:04:59.967 against a position
of 300.004 s is correct to the frame, and playback is visibly smooth throughout.

So a display offset of 616 ms is not describing what is on screen. The two
differ only by `positionAtConsumption − positionAtRelease`, which implies the
renderer consumed frames ~600 ms after they were released — which cannot be
true at 30 fps with a correct picture.

Phase 1C already established that the *exact* display percentile is unobservable
through `Player.currentPosition`. This is larger than that: anchor coarseness is
tens of milliseconds, not six hundred. Something in the consumption timestamp or
its extrapolation is wrong, and it appeared after the frame-available listener
moved to its own thread, which is the obvious place to look next.

**This is why the custom backend is not being deleted yet.** Retiring it rests
on a comparison, and one of the two numbers in that comparison is provably
inconsistent with the picture. Playback itself is not blocked — scheduling,
pairing, lifecycle and memory all pass — but the evidence for "Media3 matches or
improves" is not sound while its own instrument disagrees with itself by 600 ms.

## Phase 1D — the coalescing boundary, and the end of the 600 ms mystery

The defect was where the boundary was drawn, not in the clock arithmetic.

`onFrameAvailable` **coalesces**: several queued frames can raise one callback.
Consuming metadata and availability as two independent queues — one metadata per
availability — therefore left metadata behind on every coalesced callback, and
the surplus never cleared. The reported PTS fell further behind the longer
playback ran. That is exactly the shape the evidence had: **21 ms at 25 seconds,
616 ms at five minutes**, while the picture stayed correct throughout. A
constant bias would not grow; an unbounded queue does.

Pairing now happens when availability fires, not when the renderer ticks. Each
availability callback claims **all** metadata queued at that instant and keeps
the newest as a single pending pair; a newer pair replaces an unconsumed one and
counts as coalesced; the renderer consumes one complete pair and calls
`updateTexImage`; a generation change discards metadata and pending together.
That is sound because metadata always precedes its own availability, so
everything queued when the callback fires belongs to a frame already handed to
the surface.

Availability that finds nothing to claim is counted as `orphaned` rather than
mispaired.

### The pixel proof

The fixtures encode the frame number and timestamp in visible pixels, so the
screenshot is the arbiter:

| checkpoint | pixels | paired PTS | `currentPosition` |
| --- | --- | --- | --- |
| 30 s | `L 00898` → 29.933 s | **29.933 s** | 29.849 s |
| 90 s | `L 02730` → 91.000 s | 90.967 s | 90.874 s |

**The paired PTS matches the encoded pixels; `currentPosition` is what lags**,
by 84–93 ms. The metric that disagrees with the pixels loses, and it is not the
pairing.

### Corrected decomposition, 90 s

| | p50 | p95 | max |
| --- | ---: | ---: | ---: |
| scheduling | 28.4 | 36.9 | 42.0 ms |
| display | 62.4 | 72.2 | 82.1 ms |

Flat between the 30 s and 90 s checkpoints (62.6 → 62.4), where before it grew
without bound. Scheduling sits around one frame.

### The display offset leaves M2 acceptance

Pixels are correct and scheduling is correct; the residual display figure is
`Player.currentPosition` trailing real playback by roughly its own step size,
which Phase 1C measured at 51 ms mean and 83 ms max. The public API exposes no
finer continuous position, and the internal one is off limits.

**The consumption-offset percentile is therefore diagnostic-only and
unobservable through the stable API.** It is not an M2 acceptance criterion, and
M2 is not blocked on it again. What is accepted instead: encoded-pixel
agreement, scheduling latency, pairing counters, lifecycle and memory.

## Source gates — landscape and remote, Pixel 7, release APK, 2026-08-30

The two gates M2 was still missing. Both are read from encoded pixels, not from
a metric that could agree with itself.

### Landscape, 1920×1080

`cliplandscape.mp4`, generated with ffmpeg into the app's `raw` resources: 10 s,
H.264/AAC, `W #####` frame numbers and timestamps burned in.

| | value |
| --- | --- |
| reported size | 1920×1080 |
| pixels | `W 00183` → 6.100 s |
| paired PTS | **6.100 s** |
| `currentPosition` | 6.046 s |
| source errors | none |

Exact agreement between the encoded pixels and the paired PTS, on a source whose
aspect is the inverse of every fixture used until now.

**A display defect the gate caught.** The first landscape run decoded and timed
correctly and still looked wrong: the lab drew every clip with `fit="fill"` into
a fixed portrait rectangle, so a 1920×1080 frame was squeezed into 236×420. The
pipeline was right and the destination rectangle was wrong — exactly what a
landscape gate exists to find. The preview now letterboxes to the source aspect.

### Remote, over a controlled endpoint

Served by a local HTTP server through `adb reverse tcp:8099 tcp:8099`, so the
path is exercised without the public internet and the server can be stopped on
purpose. Cleartext to `127.0.0.1` needed no manifest change.

| | value |
| --- | --- |
| pixels | `W 00236` → 7.867 s |
| paired PTS | 7.833 s |
| `currentPosition` | 7.782 s |

### Endpoint failure, and what it exposed

Stopping the server and preparing again produced no crash, no leak and no hang:
the process stayed up and the last frame stayed on screen. It also produced *no
signal at all*. The player simply stopped, and the state read exactly like an
idle player nobody had asked to do anything — `playing false`, `buffering
false`, duration 0.

`Player.Listener.onPlayerError` now records the count, code, name, message and
Media3's own recoverable/fatal classification, and `Media3.retry()` exposes the
documented recovery (`prepare()` again). The failure now reads:

```
source errors   1 · recoverable · ERROR_CODE_IO_NETWORK_CONNECTION_FAILED
```

### Reconnect

With the endpoint back, `retry()` recovered on the same process-scoped player,
texture and `SkImage`:

| | value |
| --- | --- |
| state | playing, 1920×1080 |
| pixels | `W 00178` → 5.933 s |
| paired PTS | **5.933 s** |
| `currentPosition` | 5.863 s |

No re-creation of the surface, the texture or the image; the persistent
presentation path survives a source failure and a reconnect.

Retry clears the live error but not the cumulative count, so the readout
distinguishes "1 · cleared" from "1 · fatal". Reporting a recovery as a failure
is its own kind of wrong measurement.
