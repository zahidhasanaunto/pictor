# Video export — architecture

Written before implementation, per the V3 brief. **V3.1 is built; nothing after
it is.** The decisions it depended on are recorded in
[Decisions taken](#decisions-taken).

## The finding that shapes everything else

Invariant 1 says preview and export call the same time-aware composition
function. For the image editor that is literally true: both call
`renderDocument()`.

**For video there is no such function.** Preview works like this:

```
ExoPlayer playlist ──► Surface ──► SurfaceTexture (external OES)
                                        │
                                        ▼
                         one long-lived SkImage, drawn fitted
```

`ReelsEditor`'s `Preview` takes the external texture, applies the OES texture
matrix, and draws it into the fitted stage rect. That is all it does. It never
reads `project`. It applies no clip transform, no opacity, no overlay, and it
does not sequence anything — **Media3's playlist owns the sequence, the trims,
the speeds and the seams**, and Skia only presents whatever texture is current.

So the invariant is presently satisfied *vacuously*: there is one path because
there is only one consumer. The moment an exporter exists, "preview = export"
becomes a real constraint on a codebase that has nothing to share. Writing an
encoder first and reconciling later is how a project ends up with two renderers
that agree on the easy cases.

**Therefore the first slice of V3 is not an encoder.** It is extracting a
composition function that preview also uses:

```ts
function composeVideoFrame(canvas: SkCanvas, request: VideoFrameRequest): void
```

An earlier draft of this document gave that function an Android `Surface` and a
`mode: 'preview' | 'export'` parameter. **Both were wrong**, and the corrected
signature is the point of the slice rather than a detail of it:

- A `Surface` is an Android type. Putting one in a composition API makes the
  composition Android-only and pushes a platform detail through every caller.
  The function takes an `SkCanvas` — preview records into a picture's canvas,
  export draws into an encoder-backed one, and neither spelling reaches the
  composition.
- A `mode` parameter is a branch that changes pixels. The whole value of one
  composition function is that there is nothing to diverge; a flag reintroduces
  the divergence and hides it inside the function that was supposed to prevent
  it. **The target differs. The drawing does not.** Output scale is expressed as
  the requested width and height, which is a value, not a mode.

Preview must be rewritten to call it before export calls it. If preview does not
go through it, nothing downstream can be trusted to match, and the test that
proves they match becomes a test of two code paths that were written to agree.

This has a real cost: today Media3 composites the sequence for free. Section
[Where composition lives](#where-composition-lives) is about how much of that to
give up.

## What already exists

`@pictor-sdk/video-core` declared the export seam a long time ago and never filled
it — `VideoExportSpec`, `VideoExportProgress`, `VideoExporter`, and
`VideoRuntime.exporter?`. The shapes are already right and V3 should not need to
change them:

```ts
interface VideoExporter {
  export(project, spec, onProgress?): Promise<{ uri: string }>
  cancel(): void
}
```

Two properties of that interface are load-bearing and worth restating, because
they constrain the options below. It takes the **whole project**, not a stream
of frames — so an adapter may hand the work to a platform compositor rather than
being driven frame by frame. And it is **optional on `VideoRuntime`**, so core,
Skia and UI stay free of it, per invariant 4.

The timeline model needs nothing new either. `layout()` gives clip placements,
`timelineToSource()` maps timeline time to source time through the trim and the
speed, `activeAt()` gives clips and overlays at an instant, and
`projectDuration()` gives the length. An exporter is a loop over
`projectDuration()` calling functions that already exist and are unit-tested in
plain Node.

## Where composition lives

Three ways to build this. They differ in who owns the pixels.

### A — Media3 Transformer owns composition

Translate the project into a Media3 `Composition`: each clip becomes an
`EditedMediaItem` with a clipping configuration from `sourceIn`/`sourceOut`, a
speed adjustment, and an `Effects` chain; `EditedMediaItemSequence` gives the
sequence; `OverlayEffect` draws overlays. Transformer decodes, composites,
encodes and muxes.

*For:* by far the least code, hardware encode, per-device workarounds inherited,
possible transmux when a clip passes through unmodified, mature progress and
cancellation.

*Against:* **it is a second renderer.** Media3's effect graph and Skia produce
different pixels for the same nominal operation — different sampling, different
colour handling, different rounding at the edges of a transform. The export
would be correct and would not match the preview, and no test could make it
match. Rejected on invariant 1.

### B — Skia composes every frame, MediaCodec encodes

Pictor renders each output frame in Skia into an offscreen surface and pushes it
into a `MediaCodec` input `Surface`. One composition function, shared with
preview, exactly as the image editor does it.

*For:* the invariant is satisfied structurally rather than by agreement. Full
control of colour and sampling. The same code produces the preview.

*Against:* Pictor has to become a decoder scheduler. Export needs frame *n* of
whichever source is active at that timeline instant, decoded and available now;
today `ExoPlayer` handles that by playing forward. Seeking per frame is far too
slow, so this means running one decoder per active source in presentation order
and pulling frames — which is most of what Media3's `Transformer` already does,
rebuilt worse. It also puts a large amount of new native code in the adapter.

### C — Transformer drives, Skia composes ❌ **rejected at the V3.3 gate**

Media3 `Transformer` owns decode, timing, encode and muxing. The per-frame pixel
work is a custom `GlEffect` whose `GlShaderProgram` renders using **the same
Skia composition function preview uses**, into the texture Transformer hands it.

```
Transformer ──► decoded frame as GL texture ──► Pictor GlEffect
                                                     │
                                     composeVideoFrame(project, t, …)
                                                     │
                                                     ▼
                                          encoder input surface
```

This is the arrangement the existing architecture was already built toward. The
M2D gates established that **Skia's GL context is reachable and accepts an
external OES texture** — the same fact that made the preview path possible is
what lets Skia draw inside Transformer's video frame processor.

*For:* one composition function, so the invariant holds by construction. Media3
keeps the parts it is genuinely better at. Reuses the proven GL interop rather
than inventing a second one.

*Against:* the most delicate of the three at the GL boundary — context sharing,
texture ownership and lifetime between Transformer's `VideoFrameProcessor` and
Skia's `GrDirectContext` are exactly where the earlier surface work spent its
time. Transmux is off the table: every frame is decoded and re-encoded.

**Recommendation: D.** C is *withdrawn at the V3.3 gate.* The gate found that
Transformer creates a fresh GL thread and EGL context per export, and that the
existing composition, which runs on the Reanimated UI runtime, cannot be called
from there synchronously. C's whole claim was "the same composition function";
without the call it degrades into a C++ reimplementation, which is B's cost with
A's divergence. See the V3.3 section of [`docs/MILESTONES.md`](../MILESTONES.md).

## Slices

Ordered so each one is verifiable on its own, and so the risky part is proven
before it has an encoder attached.

| # | Slice | Done when |
| --- | --- | --- |
| V3.1 | Extract `composeVideoFrame`; rewrite preview to call it | ✅ **Done.** Max pixel delta 1; recording reduced to one per latched frame; p99 11 ms against a declarative baseline of 12 ms, interleaved |
| V3.2a | `activeAt` resolves the clip; apply its `VideoTransform`; refuse wrong-window frames at seams | ✅ **Done.** Identity is bit-exact (0 of 2.8M channels differ); `miss 2` at two seams on device |
| V3.2b | Clip opacity | ✅ **Done.** Multiplies into the caller's alpha; opacity 1 bit-exact against a null control; opacity 0 reveals the stage |
| V3.3b | Shared scene resolver | ✅ **Done.** Resolver owns all project semantics; preview interprets scenes and imports no resolver |
| V3.3c | Native scene interpreter spike | ✅ **Passed.** `clear` + identity video on Transformer's GL thread, bit-identical to the frozen control, no Skia linked, +1.09 MB APK |
| V3.3d | Scene-program segment transport | ✅ **Done.** Compiler in `@pictor-sdk/video-core`, native validation and binary-search selection, two-source export over one program. Per-frame window identity at export remains unverifiable — no signal exists |
| V3.2c | Overlay boundary | ✅ **Done.** Resolver in the composition, interpretation in an injected `OverlayRenderer` with a mandatory project-space measure phase. Synthetic renderer only |
| V3.2d | Text renderer | ✅ **Done.** `@pictor-sdk/video-text`, opt-in, over the image editor's extracted paragraph primitives. Layout at project width; prepared on JS, painted on the UI runtime |
| V3.3 | GL gate: Skia draws into a Transformer `GlEffect` | ❌ **Architecture C rejected.** The re-encode floor is measured and the threshold frozen at max delta 0, but Transformer's per-export GL thread and EGL context cannot synchronously invoke the existing composition — so "Skia composes inside a GlEffect" would mean rewriting it in C++ |
| V3.4 | Compose in that effect; encode a real project | Exported frames match preview frames at the same timestamps |
| V3.5 | Audio: speed, mute, mixing | Pitch preserved at 0.5× and 2×; a muted clip is silent |
| V3.6 | Progress, cancellation, output location | Cancel mid-export leaves no partial file; progress is monotonic |

V3.3 is the gate that decides whether C survives. If Skia cannot draw into
Transformer's frame processor cleanly, the fallback is B and the estimate
roughly doubles — so it is deliberately placed before anything depends on it,
and before V3.4 writes code that assumes it works.

## The correctness test

The image editor's criterion is "export pixels match preview". Video needs the
same test, and it needs to be a real one.

Sample the exported file at *k* known timestamps, render the preview
composition at the same timestamps, compare. The comparison cannot be exact:
encode is lossy, and a codec's output is not bit-identical to its input. So the
threshold has to be stated rather than discovered — a per-pixel tolerance and a
maximum fraction of pixels allowed to exceed it, chosen from a measurement of an
unmodified clip encoded and decoded once, which establishes the floor that codec
noise alone contributes.

**A tolerance chosen after seeing the diff is not a test.** Measure the codec
floor first, on a pass-through encode, and set the threshold from that.

The seam is where this matters most, and it is the one case a single-clip test
misses: the frame either side of a clip boundary must come from the right
source at the right source time. `timelineToSource()` is already unit-tested in
Node; V3 must check that the *encoder* agrees with it.

## Things that will be wrong the first time

Written down now because each has a plausible-looking wrong answer.

**Colour.** Video is BT.709 with a limited range by default; Skia works in sRGB
full range. A composition that ignores this produces an export that is
consistently slightly washed out or slightly crushed versus preview, uniformly
enough to look like a brightness setting rather than a bug. HDR sources add tone
mapping on top.

**Frame timing at speed.** `speed` is stored, not baked into the trim. A clip at
0.5× yields twice as many output frames as source frames, and the composition
must resample rather than duplicate blindly — and `microsToFrame`/`frameToMicros`
must be the only arithmetic used, or export and preview will disagree by a frame
at exactly the moments a viewer notices.

**Audio pitch.** Preview gets pitch preservation free from
`PlaybackParameters(effective)` with pitch 1.0, which routes through Sonic.
Transformer's audio path is `SpeedChangingAudioProcessor`, a different
implementation. Preview and export sounding different at 2× is a real risk, and
it lands on top of an **M4.1 audio-quality gate that is still unverified by a
human** — so there is no confirmed baseline to compare an export against yet.

**Cancellation.** JNI cleanup must be explicit and on an attached native thread,
never from a JSI or GC destructor. A cancelled export has an encoder, a muxer, a
decoder and a GL context to unwind, which is more state than anything the
adapter currently tears down.

**Output location.** `{ uri: string }` says nothing about where the file goes.
Scoped storage means an adapter-chosen path is either app-private (needs an
explicit share step by the host) or in `MediaStore` (needs the host's consent).
This is a host decision and probably belongs in `VideoExportSpec`; the interface
does not currently carry it.

### D — one shared scene, two conformant backends (chosen)

What C promised and could not deliver: preview and export agreeing because they
are driven by the same thing. C's "same thing" was the drawing code, and the
drawing code cannot cross the boundary. D's is the **scene** — a pure, immutable
command representation produced by one resolver from `(project, timeUs)`, with
**symbolic** resources and no native handles.

```
             resolveVideoScene(project, timeUs)   ← the only project interpreter
                          │
              ┌───────────┴───────────┐
       Skia interpreter          GL interpreter
       (preview, UI runtime)     (export, Transformer's GL thread)
              └───────────┬───────────┘
                   pixel-conformance gates
```

Scene selection, timing, placement, transforms, opacity and overlay ordering
live in the resolver and nowhere else. The backends differ only in how they
raster the same commands, and each is held to a measured threshold rather than
to trust.

**A recorded `SkPicture` is not that representation**, and must not be assumed to
be. A picture retains native resources — `SkImage`, paragraphs, fonts, and in
preview's case the external texture that *cannot exist* in Transformer's EGL
context at all. Serializing one across a process and a context boundary is a
claim to be tested, not a design to be built on. The command representation
carries symbolic ids; how a prepared paragraph crosses the boundary is an open
question of this slice, not an answered one.

## The overlay boundary — specification, not implementation

Overlays are the next thing the composition would grow, and they are the first
thing it **cannot resolve on its own**. `VideoOverlay.type` is deliberately an
open string and `VideoOverlay.data` is `JsonValue` — "opaque payload, interpreted
by whatever renders this overlay type". A host may register a poll sticker, a
price tag, a watermark. `@pictor-sdk/video-skia` cannot know what any of them mean.

So the rule for V3.2c, before a line of it is written:

**`composeVideoFrame` resolves *which* overlays are on screen. It never
interprets *what* they are.** `activeAt(project, timeUs)` already returns the
active overlays, and that stays the resolver — the same single lookup that
already gives the clip, its transform and its opacity. What it does with them is
delegated.

### The injected renderer contract

```ts
interface OverlayRenderer {
  /** Overlay types this renderer claims. */
  readonly types: readonly string[]
  /**
   * Draw one overlay into the canvas, in overlay-local space.
   *
   * The composition has already applied the overlay's transform and opacity,
   * so a renderer draws into a unit box and never re-derives placement — two
   * implementations of placement is exactly the drift this boundary prevents.
   */
  draw(canvas: SkCanvas, overlay: VideoOverlay, size: Size): void
}
```

Registered on the request alongside the paint factory, as
`overlays?: readonly OverlayRenderer[]`. Three properties make it safe:

- **Unknown types are skipped, and the outcome says so.** An overlay whose type
  no renderer claims must not be guessed at, and must not be silently dropped
  either — the composition reports it, the way `unpaintable` reports opacity it
  could not express. A host that forgot to register a renderer learns from the
  outcome rather than from a missing sticker.
- **Placement stays in the composition.** Transform and opacity for an overlay
  are the same fields, the same normalized units and the same order already
  fixed for clips. A renderer that positioned itself would be a second
  placement rule, and preview and export would drift the moment one of them
  changed.
- **`data` is never inspected by `video-skia`.** It is handed to the renderer
  whole. This is what keeps the package free of every overlay type a host might
  invent, and it is why the contract is injected rather than a closed union.

### What this rules out, deliberately

An overlay renderer that needs to *measure* before it can place — text that
wraps, a sticker that sizes to its content — does not fit `draw(canvas, …)`
alone, because the composition would be applying a transform to a box whose size
it does not know. That needs a `measure` step in the contract, and the shape of
it is the open question V3.2c has to answer first. Text is the obvious first
overlay and the one most likely to need it, which is a reason to specify the
measurement path **before** implementing the drawing path rather than after.

Also out of scope by construction: overlays that need their own decoded media
(a video sticker) reintroduce the frame-identity problem one level down, and
nothing here addresses that yet.

## V3.3b — the shared scene, and what text does at its edge

`resolveVideoScene(project, timeUs)` is the only interpreter of a project. It
returns an ordered, immutable command list — `clear`, `video`, `overlay` — whose
resources are **names**: a clip id, a playlist window index, an overlay id. No
Skia object, no texture, no paragraph, no canvas. A scene resolved on the JS
runtime survives `JSON.parse(JSON.stringify(…))` unchanged, which is the
property that lets Media3's GL thread execute one without sharing a handle with
the runtime that produced it.

Two things the tests pinned that are easy to get wrong:

- **Negative zero does not survive JSON.** `sin(0)` produces one and it lands in
  the placement matrix; a scene would then carry `-0` on one side of the
  boundary and `0` on the other and compare unequal, for a difference no pixel
  could show. Normalised at the resolver rather than tolerated downstream.
- **A window index is not a clip index.** A photo or an empty trim occupies
  timeline span and produces no playable window, so the resolver emits no
  `video` command for it at all rather than naming a window it does not have.

### Text at the boundary — open, and deliberately not claimed

The `overlay` command names a `resourceId`. What that resolves to on each side
is the unsolved part of this architecture, and the honest position is that
**nothing about it has been tested yet**.

What is already known and rules options out:

- A **recorded `SkPicture` is not portable**. It retains `SkImage`, paragraph
  and font references, and for preview it would retain the external OES texture
  — which cannot exist in Transformer's EGL context at all, since Media3 creates
  a fresh context per export. `SkPicture::serialize` exists, but the resources it
  can carry across a process image, and what it does with a texture-backed image,
  are exactly what has not been established.
- **Two font stacks would be two layouts.** The text renderer already lays out
  at project width so preview and export wrap identically — but that only holds
  while one implementation does the layout. A native interpreter shaping text
  itself would be a second layout engine, and the wrapping guarantee would become
  a coincidence.

The candidates, none yet tested:

1. **Glyph runs.** Shape once on the JS side, carry positioned glyph ids plus a
   font identity, and have the backend rasterise. Portable in principle; needs
   the same font available to both, and glyph ids are font-specific.
2. **Paths.** Convert the laid-out text to outlines and carry those. Fully
   portable and font-free at the boundary, at the cost of size and of losing
   hinting and subpixel positioning — which will show as a pixel difference
   against preview and needs an operation-specific threshold rather than the
   identity gate.
3. **Pre-rasterised bitmaps.** Render the overlay to an image on the JS side and
   carry pixels. Simplest and most obviously portable; resolution-bound, so it
   must be rasterised at export scale rather than preview scale, which means the
   scene cannot be resolved once for both.

**Text and arbitrary overlays stay out of the native spike until this is
settled.** The spike covers `clear`, identity `video`, transform and opacity —
commands whose resources are already portable — because those can be checked
against the frozen max-delta-0 control, and text cannot be checked against
anything until its representation exists.

## V3.3e — proving the seam carries provenance, not just a boundary

The program transport passed its structural gates: segments validate, binary
search selects, refusals are counted. None of that proves the *right source*
reached the encoder. A pass-through blit that silently held a stale texture
across a seam would satisfy every structural check and produce a wrong file.

### Fixtures that say who and when

`apps/example/fixtures/provA.mp4` and `provB.mp4`, 540×960 @30fps, generated
deterministically. Uniform colour is not enough — it identifies the source and
says nothing about which frame of it — so each carries a **per-frame channel
ramp**:

```
A: 10s, 300 frames, geq b = 30 + 0.7·N   (blue only, red/green ~0)
B:  6s, 180 frames, geq r = 30 + 1.1·N   (red only, blue/green ~0)
```

Regenerate with:

```sh
ffmpeg -y -f lavfi -i "color=c=black:s=540x960:r=30:d=10" \
  -vf "geq=r='0':g='0':b='30+0.7*N',drawtext=text='A %{eif\:n\:d\:4}':...,drawtext=text='%{pts\:hms}':..." \
  -c:v libx264 -pix_fmt yuv420p -profile:v baseline -g 15 -t 10 provA.mp4
# B likewise with r='30+1.1*N', d=6, -t 6
```

One mean-colour sample therefore recovers **both** facts: the dominant channel
gives the source, its magnitude gives the source frame. That is what makes a
stale texture and a wrong source-time mapping separately detectable.

### Where the arithmetic lives

Native gained one primitive, `exportGateSample(uri, timestampsUs)`, which
returns the mean R/G/B of a central region per timestamp and **draws no
conclusion**. Which source a colour implies, which frame of it, and which source
should have been showing are computed entirely in the TypeScript oracle. Native
still performs only segment lookup.

### The threshold, frozen before the answer was seen

The decoder does not return the encoded values: `yuv420p` is limited-range and
`MediaMetadataRetriever` expands it, so the recovered ramp has a systematic
gain. The inversion is therefore **calibrated from the two single-source control
exports alone**, through the same GL-blit path, and frozen before any
concatenated output is read:

```
blue = 0.72992·n + 30.955      red = 1.20321·n + 31.704
worst control residual: 2.61 frames
off-channel max 2.0; signal min 33.0
FROZEN: identity — dominant channel > 16, other channel <= 16
        time     — |n̂ − n_expected| <= 5 frames
```

### Results

| Run | Frames | Expected | Verdict |
|---|---|---|---|
| A alone (control) | 300 | 300 | — |
| B alone (control) | 180 | 180 | — |
| A→B | 480 | 300+180 | **exact** |
| A→B→A | 780 | 300+180+300 | **exact** |
| A[2-5s]+B[1-3s]+A[7-9s] | 210 | 90+60+60 | **exact** |

No duplication or loss at any seam. Every probe passed identity and time, with a
**minimum correct-vs-wrong-source margin of 26.3 frames** against a 5-frame
tolerance.

**Zero transition frames.** At the A→B seam, output frame 299 is pure A
(`r=1, b=249`) and frame 300 is pure B (`r=33, b=1`). No blend, no carried
texture.

**A→B→A** re-enters A at output 480 showing source frame 0 again, so a reused
window index cannot pass on clip identity alone.

**The trimmed sequence is the one that matters most.** Its seams land on
*non-zero and distinct* source times: output 90 is B source frame **30**, output
150 is A source frame **210** — neither 0 nor item 0's start of 60. A backend
that got identity right and time wrong would fail here, and does not.

Media3's per-item effect tag was not needed as supporting evidence; the exported
pixels settled every question on their own.

### A real finding: `SpeedChangeEffect` must not be a `GlEffect` here

The first attempt at a differing-speed source **refused**, and the refusal was
correct: `no segment covers 6000000`. Investigating rather than clamping showed
why — `SpeedChangeEffect(2f)` placed in the item's effect list changes *content
sampling* but not the composition's item boundaries the way clip lengths imply:

```
out  90..120  B source 31 → 89   (2× — the content really is sped up)
out 120..134  B source 89 held   (content exhausted, last frame repeated)
out 135..150  A source 208 held  (item 2 started ~15 frames early, then repeated)
total 210 frames / 6966 ms — identical to the speed-1 run
```

So the item kept a duration the effect no longer filled, and the seam moved 15
frames from where the compiler placed it. **Speed cannot be modelled as an
effect in the effect list**: the TypeScript compiler's segment boundaries would
stop describing what is on screen, which is precisely the divergence the shared
resolver exists to prevent. V3.4 must express speed through the item's own
duration so the compiler stays authoritative.

This was caught only because the interpreter refuses instead of skipping. A
backend that clamped an out-of-range timestamp to the last segment would have
encoded the shifted seam silently.

### Still unverified

Per-frame window identity at export. The seam is proven by pixels; the claim
that a given frame belongs to a given *window* is not independently checked,
and the preview player's `FrameClock.windowIndex` is the wrong counter for it.

## V3.3e — the speed-sequencing gate, which does **not** pass

`SpeedChangeEffect` was replaced with `EditedMediaItem.Builder.setSpeed(SpeedProvider)`
— a constant provider returning `C.TIME_UNSET` for the next change. Clipping
stays in source time. Nothing is padded, truncated, or nudged to make a boundary
line up: the compiler computes each item's output length as source length ÷ rate
and the measurements are compared against that.

Measurement is by muxed sample timestamps (`exportGateTracks`), not by frame
counts, because a count and a whole-file duration cannot tell a held tail frame
from a correctly-timed one, or a gap from a slow rate. The written timestamps
can.

### Single item — passes at every rate

One item, `prova`/`provasnd` clipped `[1s, 2s)` in source time, 30 source frames:

| rate | frame interval | expected | frames | verdict |
|---|---|---|---|---|
| 0.1× | 333 333 / 333 334 | 10 000 000 | 30 | exact |
| 0.5× | 66 666 / 66 667 | 2 000 000 | 30 | exact |
| 1× | 33 333 / 33 334 | 1 000 000 | 30 | exact |
| 2× | 16 666 / 16 667 | 500 000 | 30 | exact |
| 5× | 6 666 / 6 667 | 200 000 | 30 | exact |
| 10× | 3 333 / 3 334 | 100 000 | 30 | exact |

The interval is exactly `(1/30)/rate` at every rate; the source frame count is
preserved, so timestamps are remapped and frames are neither resampled nor
duplicated. **No gaps, no duplicates, no held tail frames, no uncovered program
timestamps.** Duration lands on the compiled boundary exactly — well inside the
one-output-frame tolerance.

### Silent sources fail entirely, and `forceAudioTrack` is the fix

A source with **no audio track** fails at every rate other than 1:

```
7002: Muxer error <- IllegalStateException:
      Abort: no output sample written in the last 10000 milliseconds
```

Speed 1 succeeds; every other rate aborts. Media3 drives the speed path through
audio, so a silent clip is not a smaller case of an audible one — it is a
different one. `EditedMediaItemSequence.Builder.experimentalSetForceAudioTrack(true)`
generates the track the path is waiting for and converts the failure into a
clean pass: silent at 2× then produces 30 frames at a 16 666 µs interval,
497 ms against an expected 500 ms.

This is why the brief asked for the no-audio case separately, and it was right
to: testing only audible clips would have shipped a path that fails on every
silent one.

### Sequences: only the first item's rate is honoured

This is the blocking result. Same two sources, same trims, only the per-item
rates differ:

| sequence | video frames | expected | output span | verdict |
|---|---|---|---|---|
| A 1× → B 1× | 150 | 150 | 0..4 966 666 @33 333 | correct |
| A 2× → B 1× | 150 | 150 | 0..1 500 000 @16 666, then @33 333 | correct |
| A 1× → B 2× | **90** | 150 | 0..2 966 666 @33 333 only | **item 2's video absent** |
| A 2× → B 2× | **105** | 150 | 0..1 733 333 @16 666 only | **item 2's video truncated** |
| A 2× → B 0.5× → A 5× | **150** | 210 | gap 1 483 333..3 000 000; third item absent | **gap + dropped item** |

**A non-first item with a rate other than 1 has its video truncated or dropped
entirely, while its audio and the total duration remain correct.** In
`A 1× → B 2×` the audio runs to 4 027 210 µs — exactly 3 s + 1 s — and the video
stops at 2 966 666. The container therefore reports a plausible duration for a
file whose second clip is not in the picture at all.

In the three-item run, item 1 starts at 3 000 000 — item 0's *source* end —
rather than 1 500 000, its speed-adjusted output end, leaving a **1.517 s hole
with no video samples**, and item 2 never appears. The provenance ramps confirm
the content independently: the output is A source frames 60→149 at 2×, then B
source frames 30→89 at 0.5×, and never returns to A.

`EditedMediaItem.Builder.setDurationUs` was tested as the possible missing input
and changes nothing — byte-identical results with and without it.

### Verdict

**The gate does not pass, so V3.4a does not begin.** The exact boundary:

- Per-item speed is sound for a **single item** at every rate from 0.1× to 10×,
  and for a sequence in which **only the first item** is re-timed.
- Per-item speed is **unusable for a sequence** where any later item has a rate
  other than 1. The failure is silent in the worst way: duration and audio look
  right while video frames are missing.
- Silent sources need `experimentalSetForceAudioTrack(true)`; without it every
  non-unity rate aborts.

Candidate directions for V3.4, none implemented and none yet measured: export
each re-timed clip as its own single-item composition and concatenate; or hold
speed outside `EditedMediaItem` altogether and express it as source-time
sampling the compiler performs, so Media3 only ever sees rate 1. The second
keeps all rate arithmetic in the shared resolver, which is where this
architecture wants it anyway.

Throughout, the native backend performed **only segment lookup**. It received a
`SpeedProvider`, a clip range and a compiled program; it computed no duration, no
rate and no boundary. Every expectation in this section was calculated in the
TypeScript oracle.

## V3.4 — clip sharding, transmux concatenation, and the cadence wall

Per-item speed inside a sequence is broken (previous section). Sharding puts
every re-timed clip in the one position where `setSpeed` is proven exact —
first and only — and leaves the concatenation nothing to re-time.

Each clip becomes its own Transformer job. Its scene-program segments run in the
**same** encoding pass, so a frame is encoded once; encoding for speed and again
for visuals would put two generations of loss into every clip. Native receives a
TypeScript-compiled `timelineOffsetUs` and adds it to the local presentation
timestamp before segment lookup. That addition is the whole of its contribution
to placement.

### Mixed-speed sequencing — passes

| | frames | clips present | hole |
|---|---|---|---|
| one sequence, per-item speed | 150 of 210 | 2 of 3 | 1.517 s |
| **sharded** | **210** | **3 of 3** | **none** |

`A[2-5s]@2x -> B[1-3s]@0.5x -> A[7-9s]@5x` produces all 210 source frames in
~6.0 s, audible and in silent/audible combination alike. The dropped third item
and the 1.5 s hole are both gone.

### One-generation encoding — passes

The final concatenation is `setTransmuxVideo(true)` with no effects. Verified by
checksumming the **compressed sample payloads**, not decoded pixels — a
re-encode that happened to look identical would pass a pixel check, and telling
those apart is the whole point:

```
mixed-audible   shard samples 210 -> final 210   payload identical: True   sizes identical: True
mixed-combo     shard samples 210 -> final 210   payload identical: True   sizes identical: True
```

Every intermediate is deleted in a `finally`, on success, failure and refusal
alike. A sweep afterwards reported 28 files released and none left behind.

### FPS normalisation — **fails**, and this is the wall

`setSpeed` re-times without resampling. The source frame count survives every
rate and only the interval moves, so the output is never on the target grid
except at 1x:

| rate | expected (frozen rule) | produced | effective cadence |
|---|---|---|---|
| 0.1x | 300 frames @33 333 us | 30 | 3 fps |
| 0.5x | 60 @33 333 | 30 | 15 fps |
| 1x | 30 @33 333 | 30 | **30 fps** |
| 2x | 15 @33 333 | 30 | 57.7 fps |
| 5x | 6 @33 333 | 30 | 137 fps |
| 10x | 3 @33 333 | 30 | 238 fps |

The concatenated mixed timeline inherits this: 210 frames carrying intervals of
6 666, 16 666 and 66 666 us, with seam intervals of 59 367 and 36 167 us that
are on no grid at all. Transmux preserves it faithfully — which is exactly the
problem, since transmux cannot fix a cadence and re-encoding to fix it would
forfeit the one-generation property just proven.

**Why Media3 cannot close this alone.** `FrameDropEffect` drops toward a target
rate, so rates above 1x are reachable. There is no public frame-*repeat* effect,
and rates below 1x need one. `SkiaPassThroughEffect` extends
`BaseGlShaderProgram`, which emits exactly one output frame per input by
construction; emitting N outputs per input means implementing `GlShaderProgram`
directly, in the same code path whose EGL and Skia interop took several gates to
stabilise.

### Verdict

- Mixed-speed sequencing: **passes**
- One-generation encoding, transmux, intermediate cleanup: **passes**
- Cadence: **fails at every rate except 1x**

**Transform rendering does not begin.** The cadence rule is already frozen in
`@pictor-sdk/video-core` (`resampleClip`, `planClipShards`) with tests written before
any backend existed, so whatever implements it is measured against the contract
rather than describing itself. What remains is a backend that can emit a planned
number of output frames per input frame — a custom `GlShaderProgram` — which is
a deliberate piece of work on the interop path and not a detail to fold into
another slice.

## V3.4b — the cadence experiment, run before writing a shader

Two mechanisms Media3 already has, measured against the frozen rule before
committing to a custom shader program. The rejection criterion was declared
first: **if slow-rate repeated frames do not pass through the scene interpreter,
encoder repetition is rejected however correct its timestamps look** — a frame
the interpreter never drew cannot carry an overlay, a transform or an opacity.

Three things are measured, not two: output timestamps, provenance, and the scene
interpreter's **invocation count**. The last is what separates a mechanism that
produces the right frames from one that produces the right *pictures*.

| rate | rule wants | frames | scene execs | scene == out | on grid | provenance |
|---|---|---|---|---|---|---|
| 0.1× | 300 | **30** | 30 | yes | multiples only | 300/300 |
| 0.5× | 60 | **30** | 30 | yes | multiples only | 60/60 |
| 1× | 30 | 30 | 30 | yes | **yes** | 30/30 |
| 2× | 15 | **15** | 15 | yes | **yes** | 15/15 |
| 5× | 6 | **6** | 6 | yes | **yes** | 6/6 |
| 10× | 3 | **3** | 3 | yes | **yes** | 3/3 |

### Above 1× — solved, and no shader is needed

`FrameDropEffect.createDefaultFrameDropEffect(30)` placed **upstream of the scene
interpreter** gives exactly the frozen rule at every rate above 1×: the frame
count matches, intervals are 33 333/33 334 µs, scene executions equal output
frames, and provenance confirms the selected source frames are the ones
`resampleClip` names (30, 32, 34 … at 2×; 30, 35, 40 … at 5×; 30, 40, 50 at 10×).

Order is the whole of it. Dropping first means the interpreter runs once per
*output* frame. Dropping after would have it draw frames that are then discarded
— the same picture at more cost, with scene executions no longer equal to output
frames.

### Below 1× — encoder repetition rejected, for two independent reasons

`MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER`, set through a custom
`Codec.EncoderFactory` building a `DefaultCodec`, **produced no repeats at all**:
0.1× still gave 30 frames at 333 333 µs, 0.5× still 30 at 66 666 µs. The
mechanism is wall-clock driven and designed for capture, where a source can
genuinely stall. Transformer feeds the encoder input surface as fast as it can,
so the interval never elapses.

That alone would only mean "needs tuning". The second reason is structural and
is why it is rejected rather than pursued: **the encoder is downstream of the GL
pipeline**, so a frame it repeated would never have been drawn by the scene
interpreter. `scene execs == output frames` held at 30 = 30 in both slow cases
precisely because nothing extra was produced anywhere; had the encoder repeated,
the equality would have broken in the direction that matters — output frames the
interpreter never saw, and so frames with no overlay, transform or opacity on
them.

The "on grid" column reads *multiples only* for the slow rates deliberately:
333 333 µs is an exact multiple of the 30 fps period, so a naive grid check
passes while the file is 3 fps. Grid alignment is necessary and not sufficient;
the frame count is what fails.

### What this leaves

A cadence-normalising `GlShaderProgram` is needed **only for rates below 1×**,
and only to emit deterministic repeats. Rates at and above 1× are finished by
`FrameDropEffect` with no custom GL at all — which is a materially smaller and
lower-risk piece of work than the whole cadence problem, and worth the
experiment that established it.

## V3.4c — the cadence-normalising shader, and the seam it exposed

`CadenceEffect` is a `GlShaderProgram` placed **upstream of the scene
interpreter**. It emits the frozen target grid: below 1x it repeats an input,
above 1x it drops one, and the interpreter downstream runs exactly once per
output frame.

It computes nothing. `resampleClip` compiles two arrays — copies owed per
arriving input, and the timestamp for each copy — and the program walks them. It
holds no rate, no duration and no grid arithmetic; its only cleverness is
ownership.

**Ownership.** Outputs are copies made while the input is still borrowed, which
is what makes repetition safe: the input is released only after its last copy,
never before. Copies are emitted one at a time, bounded by a texture pool
allocated once. A frame the plan does not use is released immediately and never
copied — which is how drops happen without a second mechanism, and why scene
executions stay equal to output frames.

### Every rate, against the frozen rule

| rate | rule wants | frames | scene execs | scene == out | grid exact | provenance |
|---|---|---|---|---|---|---|
| 0.1x | 300 | 300 | 300 | yes | yes | 12/12 |
| 0.5x | 60 | 60 | 60 | yes | yes | 12/12 |
| 1x | 30 | 30 | 30 | yes | yes | 12/12 |
| 2x | 15 | 15 | 15 | yes | yes | 12/12 |
| 5x | 6 | 6 | 6 | yes | yes | 6/6 |
| 10x | 3 | 3 | 3 | yes | yes | 3/3 |

All 270 repeats at 0.1x passed through the interpreter — the requirement encoder
repetition failed.

**Backpressure is exercised, not just bounded.** `peakPending` never exceeded the
pool at any rate, and 0.1x stalled 269 times: the program ran out of textures,
stopped, and resumed on `releaseOutputFrame` — 269 times, correctly, in one run.

**Failure paths.** Injected before the first copy and mid-repeat (emit 17): both
aborted with the injected error, GL created once and deleted once on each, and
accounting balanced at started 14 / releases 14 / completed 12. `release()`
reports "released while holding an input" on these paths, which is expected and
recorded rather than silenced: the run is being torn down mid-frame by design,
and Media3 owns the teardown of a chain it is destroying.

### The seam the shader exposed

With cadence correct per shard, the concatenation was still wrong: seam intervals
of 76 034 and 83 734 µs where 33 333 was compiled, and 93 ms of accumulated
drift.

Each shard was internally perfect. The concatenation lays items out by
**container** duration, and an intermediate's container runs longer than its
video because the audio tail is quantised to AAC packets. So the next shard
started late — a placement error, not a cadence one, and only visible once
cadence was right.

Clipping each intermediate to the span TypeScript planned removes the tail rather
than compensating for it. After that:

```
video 177 frames, duration 5 899 999 us (compiled 5 900 000)
GRID EXACT: True     distinct intervals: [33333, 33334]
PAYLOAD IDENTICAL: True   177 -> 177 samples, sizes identical
scene execs [45, 120, 12] == emitted [45, 120, 12]
provenance 177/177 match the frozen plan
```

Seams land exactly where the compiler put them: output 44 is A source 148, output
45 is B source 31 at exactly 1 500 000 µs; output 164 is B source 89, output 165
is A source 208 at exactly 5 500 000 µs.

Native heap plateaued at 65.3–65.6 MB across four consecutive exports, and every
intermediate was deleted.

### Verdict

Mixed-speed sequencing, cadence and one-generation encoding **all pass**.
Transform rendering is unblocked.

## V3.4a — transform conformance, and the shared defect it found

Native now consumes the six-value matrix `resolveVideoScene` emits and applies
it as the outermost vertex transform. It never receives or reconstructs `x`,
`y`, `scale`, `rotation` or `flip`: those are the resolver's inputs, the matrix
is its output, and decomposing it in a backend would be a second placement rule
that could disagree with the first. Opacity stays pinned at 1 and overlay
commands are still refused.

### Conformance was frozen before treatment was looked at

Reference frames come from the **real RNSkia interpreter** — `composeVideoFrame`
onto an offscreen surface — and are then encoded and decoded through the
treatment's own encoder, so both sides carry codec loss and what remains is the
difference in drawing.

Two null controls first. The reference encoded twice is **bit-exact**: IoU
1000‰, symmetric difference 0, interior error 0. Identity treatment run twice is
**max delta 0**. The cross-path floor — reference versus treatment at identity,
where the transform is a no-op — is an interior mean error of **7.95**, which is
what a PNG→H.264 path costs against an H.264→H.264 one.

Thresholds are separated because a maximum channel delta is close to useless at a
transformed edge: one row of pixels on the far side of a bright/black boundary
reads 255 while the picture is right. So geometry (mask IoU, edge displacement)
and interior colour are measured apart, the interior being the intersection
eroded by one pixel.

The mask itself needed correcting mid-gate: it first used luminance, which
weights blue at 11%, so a blue-only source at value 93 scored 13 and the mask
collapsed onto the burned-in text rather than the footprint. The strongest
channel answers "is there source here" without caring which channel carries it.

### Native conforms to preview

| case | ref area | treat area | IoU ‰ | edge px | interior mean |
|---|---|---|---|---|---|
| identity | 518 392 | 518 399 | 999 | 0 | 7.95 |
| left / right / top / bottom | 362 87x | 362 87x | 999–1000 | 0 | 7.9–8.1 |
| scale-down | 157 342 | 157 342 | 999 | 0 | 8.06 |
| scale-up | 518 400 | 518 400 | 1000 | 0 | 7.91 |
| rot90 | 113 408 | 113 416 | 999 | 2 | 7.62 |
| rot30 | 318 470 | 317 949 | 997 | 4 | 7.91 |
| combined | 529 | 503 | 921 | 2 | 8.44 |
| rot-135, flipX, flipY, flipXY | **0** | **0** | — | — | — |

Geometry matches to IoU ≥ 997‰ and ≤ 4 px of edge displacement wherever anything
renders, and no case exceeds the identity colour floor. Malformed matrices refuse
before anything starts — singular (`det = 0`), collapsed (`[1,2,2,4]`), NaN and
infinite were each rejected with the export never started and the refusal counted
separately.

### The gate does not pass: four cases render nothing, on **both** sides

`sceneMatrixFor` already folds the centring into `tx`/`ty`
(`tx = x − (a·½ + c·½)`). `drawSceneVideo` then centres a **second** time with
`translate(W/2, H/2) · L · translate(−W/2, −H/2)`. The surplus is `(I − L)·centre`
— zero for identity and pure translation, which is exactly the set of cases that
look correct, and non-zero for every scale, rotation and flip.

Applying the matrix directly to normalised coordinates:

```
scale-down  [0.55, 0, 0, 0.55, 0.225, 0.225]  ->  x 121..419, y 216..744  (centred)
observed, both reference and treatment        ->  x 242..539, y 432..959  (double offset)

flipX       [-1, 0, 0, 1, 1, 0]               ->  x 0..540 mirrored, fully visible
observed, both reference and treatment        ->  nothing at all
```

242 is exactly 2 × 121. A flip is pushed a full frame width off-screen, which is
why `flipX`, `flipY`, `flipXY` and `rot-135` produce empty frames on both sides
and their IoU of 1000‰ is over an empty union — vacuous, not passing.

There is a second, smaller discrepancy in the same place: preview applies `L` in
pixel space with no aspect conversion, although the matrix is defined over
normalised coordinates where x and y have different pixel scales. A rotation
therefore shears on a non-square output. The native conversion does carry the
aspect terms, which is why `rot90` and `rot30` agree only to 997–999‰ rather than
exactly.

**This is a preview defect, not an export one, and it is live today**: scaling a
clip in the editor displaces it by `(1 − scale)·half`, and flipping one removes
it from the frame. Fixing it changes what every existing video project draws, so
it is reported rather than taken. The native side is written to match preview
deliberately; when `drawSceneVideo` drops its extra centring, the `2·tx` terms in
`clipSpaceTransform` drop with it, and the two stay one composite.

Transforms were therefore not signed off at this point; the correction below
came first, and the gate was then rerun against it.

### The correction

One canonical convention, recorded on `sceneMatrixFor`: **the scene matrix maps
the untransformed frame box into project space and already includes its
anchor/centre.** An interpreter applies it and does not centre it again.

Project aspect is accounted for **once**, where the normalised `x`/`y` become
project coordinates. `R·S` is therefore built in project units and stays
isotropic, so a rotation on a non-square project is a rotation and not a shear.
`VideoTransform` stays normalised in the document — this is a renderer
correction, not a migration — and the scene and program schema versions go to 2
so a backend compiled against the old meaning refuses rather than guesses.

Both interpreters lost their second centring: `applySceneMatrix` and
`drawSceneVideo` in preview, and `clipSpaceTransform` in native, whose terms now
depend only on the **project** size — the output size cancels, which is the
arithmetic saying a scene means the same thing whatever it is rendered into.
The overlay path lost a matching double conversion: it multiplied `m[4]` by the
project width that the resolver had already applied.

Verified against an **independent corner oracle** — one that walks each corner
through scale, mirror, rotate, place, rather than building an affine — over
portrait, landscape and square projects. Checking a matrix against another
matrix built the same way would only prove the arithmetic was copied faithfully,
which is precisely how the old convention stayed self-consistent while being
wrong.

On device, through the real interpreter:

| case | drawn footprint | oracle | lit pixels |
|---|---|---|---|
| identity | [0, 0, 539, 959] | [0, 0, 539, 959] | 518 400 |
| scale 0.55 | [121, 216, 417, 743] | [122, 216, 419, 744] | 156 816 = 297x528 |
| scale 0.25 | [202, 360, 336, 599] | [203, 360, 338, 600] | 32 400 = 135x240 |
| flipX / flipY / both | full frame | full frame | 518 400 |
| rot 30 | full frame | full frame | 410 914 |
| rot -135 | full frame | full frame | 377 496 |
| combined | [0, 1, 539, 766] | [0, 1, 539, 767] | 231 594 |

Scales are centred, every flip is on canvas, and identity is untouched — so
existing projects, which are all identity, render exactly as before.

The conformance helper also refuses vacuous agreement now: an empty union is
reported as a failure rather than as an IoU of 1000 permille, which is how four
cases previously "passed" while rendering black.

## V3.4a rerun — transform conformance against the corrected preview

Fresh floors, frozen before any treatment was looked at:

```
reference encoded twice : IoU 1000/1000, symmetric difference 0, edge 0px, interior mean 0
identity treatment twice: worst max delta 0
cross-path at identity  : IoU 999/1000, edge 0px, interior mean 7.95
```

Predeclared from those floors: **IoU ≥ 985‰, edge displacement ≤ 6 px, interior
mean ≤ 12.72** (1.6× the cross-path floor), and the oracle footprint must be
**non-empty** — the check whose absence let four cases pass while rendering black.

### One native bug the correction exposed

The first rerun failed almost everything with a linear part: scale 0.25 came out
at IoU 0 with 362 px of edge displacement, while identity and pure translations
still matched at 999‰. `clipSpaceTransform` was still carrying the **old**
constant term, `2·tx/Wp`, which is correct only when the matrix is expressed as
an offset from the centre. Under the canonical convention `tx` is an absolute
project coordinate, so a 0.25 scale landed at 405…540 instead of 202…337 —
exactly twice the offset, the same failure the convention was corrected to
remove, surviving one layer down.

The general form keeps the constant that the origin shift actually implies:

```
ax = c·(Hp/Wp)      by = b·(Wp/Hp)
x' =  a·x − ax·y + (a + ax + 2·tx/Wp − 1)
y' = −by·x +  d·y + (1 − by − d − 2·ty/Hp)
```

It still depends only on the **project** size — output cancels — and it was
checked against the corner oracle before the device saw it: 0.25 scale →
202.5…337.5, flipX → 0…540, rot90 → −210…750.

### All 27 cases pass

| | IoU ‰ | edge px | interior mean |
|---|---|---|---|
| identity, translations (4) | 999–1000 | 0 | 7.91–8.07 |
| scale 0.25 / 0.55 / 2 | 998–1000 | 0–2 | 7.91–8.19 |
| rot 90 / 30 / −135 | 997–1000 | 0 | 7.85–8.17 |
| flipX / flipY / both | 999 | 0 | 7.94–8.00 |
| combined | 994–995 | 0–4 | 8.10–8.19 |

Run on **portrait, landscape and square** projects with a portrait source, so the
project-to-output aspect conversion is exercised rather than assumed. Every
oracle footprint is non-empty. No case exceeds the interior colour floor.

### Mixed seams, cadence, failure, memory

`A[2-5s]@2× scale 0.55 → B[1-3s]@0.5× flipX → A[7-9s]@5× rot30+offset`:

- 177 frames = the planned [45, 120, 12]; grid exact, intervals only 33 333/33 334.
- **Scene executions equal encoded frames on every shard** — 45/45, 120/120,
  12/12 — so each transformed output frame was drawn once by the interpreter.
- Seam provenance: source identity correct at all 12 probes either side of both
  boundaries. Where the transform preserves full coverage (the flipX shard) the
  recovered source frames are exact — B 30 at the first seam frame, B 89 at the
  last. Under scale and rotation the sampled region includes cleared pixels, so
  the recovered *index* reads low while remaining monotonic; identity is what the
  seam check turns on.
- Injected failure mid-transform on the slow, flipped shard: run fails,
  started 14 = releases 14, completed 13, refusals 0, GL created once and deleted
  once, and every intermediate removed.
- Three consecutive mixed exports: native heap 65.0 / 64.9 / 65.3 MB, elapsed
  782 / 856 / 710 ms, **no GL errors** on any successful path.

**Corrected transform conformance passes. V3.4b — opacity only — is unblocked.**

## V3.4d — opacity, and the colour space it had to be measured in

Native consumes the `opacity` already on the scene's video command and nothing
else: no project, no clip, no transform fields. The compositing rule is one rule
on both sides — **clear/background first, then the transformed video at the
clip's opacity, source-over**. The file stays opaque; a partly transparent clip
reveals the scene's clear colour rather than producing an alpha video.

### The working space, measured rather than assumed

Electrical and linear blending do not produce the same pixels, and the
difference is large enough to matter: at 0.5 opacity over a non-black background
they differ by up to 18 of 255. So both sides were measured.

**Preview, read straight off the surface with no codec in the path**, against a
clear of (32, 96, 160) and a source of (0, 0, 93):

| alpha | measured | electrical prediction | linear prediction |
|---|---|---|---|
| 0 | 32, 96, 160 | — | — |
| 0.25 | 24, 72, 143 | 24, 72, 143.25 | ~28, 84, 147 |
| 0.5 | 16, 48, 126 | 16, 48, 126.5 | ~21, 69, 133 |
| 0.75 | 8, 24, 110 | 8, 24, 109.75 | ~13, 49, 117 |
| 1 | 0, 0, 93 | — | — |

Exact on the electrical prediction, to within rounding.

**Native, through the encoder**, with both endpoints measured through the same
path so codec bias cancels: electrical error 0.63–1.50 across every opacity and
both backgrounds; linear error 10.5–25.3. Not close.

**Recorded convention: blending is source-over on electrical (gamma-encoded)
BT.709 values, with straight (non-premultiplied) alpha —
`SRC_ALPHA`/`ONE_MINUS_SRC_ALPHA` onto an opaque destination.** Blending is left
disabled entirely at full opacity, so the established max-delta-0 transform floor
remains a property of the same code path rather than of a rounding mode.

### Controls, frozen first

Reference-through-encoder null pairs at **every** tested opacity and both
backgrounds: IoU 1000‰, interior mean 0, max 0 — bit-exact in all nine that
render. The tenth, black at alpha 0, correctly reports **empty union** rather
than a vacuous perfect score: nothing is drawn, and that is a refusal by design.

One thing the controls established that changed how the rest was read: **the
reference-through-encoder path is not a good oracle for interior colour.** PNG to
H.264 shifts a flat blend substantially — preview's alpha 0.25 reads
(24, 72, 143) raw and (11, 57, 130) after encoding — so reference-versus-treatment
interior error sits at 13–15 for every alpha below 1, while the alpha 0 null
control, where both sides draw nothing but the background, already sits at 13.69.
The reference is authoritative for **geometry**; the analytical source-over
expectation is authoritative for **colour**.

### Results

| check | result |
|---|---|
| alpha 0, 0.25, 0.5, 0.75, 1 · non-black and black clear | interior within **1.5** of the electrical expectation |
| identity, scale 0.55, rot 30°, flipX, combined at alpha 0.5 | within **1.0** |
| the same transforms at alpha 1 | within **0.1** — the transform floor holds |
| alpha 0 | (0,0,0) on black, exactly the clear on non-black: **no source pixels** |
| exterior of a transformed footprint | deviation 1.0, spread 3 — exact clear, no stale frame |
| caller alpha × scene alpha (0.5 × 0.5) | equals the alpha 0.25 reference exactly |
| adjacent clips at alpha 1 and alpha 0.25 | switches exactly at output frame 12; the low side matches its blend to 1.4 |
| 0.5× cadence at alpha 0.5 | 60 frames as planned, **scene executions 60 == output frames 60** |
| NaN, infinite, −0.5, 1.5 opacity | all refused before start, counted as refusals, never started |
| injected mid-opacity failure | started 26 = releases 26, completed 25, no intermediate left |
| three consecutive runs | native heap 81.4 / 81.5 / 81.4 MB, 110 / 106 / 108 ms, **no GL errors** |

Clamping stays exclusively in the TypeScript resolver. Native refuses anything
outside `[0, 1]` rather than clamping, because a backend that clamped too would
silently accept a scene the resolver would have rejected, and the two would then
disagree about what a malformed document draws.

### The provenance sampler, corrected

`exportGateSample`'s fixed centre region is wrong for a transformed clip: it
straddles the footprint edge and averages source with cleared pixels. A new
`exportGateProbe` takes caller-chosen rectangles, and the caller confirms them
against the corner oracle.

Getting this wrong is not subtle in its effect and is very subtle in its
appearance: probing an *inset bounding box* of a 30° rotation reported blend
errors of 20–33 units, which looked exactly like a broken compositing rule. The
same cases probed at the footprint **centre** — the one region the oracle can
confirm for any transform that still contains it — came in at 1.0. Nothing about
the renderer changed between those two readings.

**Opacity conformance passes.** The next decision is native overlay-resource
portability, not public export.

## V3.4c1 — portable overlay resources

The backend has no Skia, no fonts and no layout. An overlay reaches it as a
**tightly cropped RGBA bitmap** that a renderer already produced, and the
backend's whole contribution is to put it where the scene says. An `SkPicture`,
a glyph run, a font file or a second native Skia would all require re-executing
layout, and a second layout is a second answer.

### The boundary

`OverlayRenderer` gains an optional `prepareExport`, returning a descriptor or
`pending`/`invalid`. Those three are distinct on purpose: an exporter may wait
for `pending` and must fail on `invalid`, and neither may be read as "no
overlay". A host type that draws in preview and has no portable form **fails the
export naming the overlay and its type** — omitting it produces a file missing
something the timeline said was on screen, which nothing downstream can tell
from a file that never had it.

The descriptor carries ids, the **project-space measured size**, raster
dimensions, `rgba8888`, premultiplication and colour-space metadata, and a
sidecar path with `byteLength` and CRC32. Binary pixels never enter scene JSON;
the scene names a `resourceId` and the bytes travel beside it.

`rasterScale` is output pixels per project unit. It reaches the renderer and
nothing else — measurement, wrapping and placement are computed in project units
— so the scene stays resolution-independent while the raster is prepared for one
export.

### Everything is checked before Transformer starts

A resource discovered bad mid-run leaves a partial file and an encoder to unwind.
All six refusals were exercised on device, each counted as a refusal with the
export never started:

```
missing      overlay resource 'q' is referenced by the program but not supplied
duplicate    duplicate overlay resourceId 'q'
corrupt      checksum 2833720862 does not match declared 12345
oversized    resource 'q' is 9000x9000, over the 4096 limit
dimMismatch  declares 160000 bytes, not 199x200x4 = 159200
badFormat    resource 'q' is not rgba8888
```

### Conventions, measured

Synthetic patterns were built so orientation and alpha are measurements rather
than assumptions: four differently-coloured quadrants, and a left-to-right alpha
ramp over a solid colour.

| probe | measured | expected |
|---|---|---|
| top-left | 221, 20, 21 | 220, 20, 20 |
| top-right | 20, 201, 20 | 20, 200, 20 |
| bottom-left | 21, 20, 221 | 20, 20, 220 |
| bottom-right | 230, 230, 230 | 230, 230, 230 |
| outside the overlay | 0, 5, 97 | the video, untouched |

Orientation is correct to within 1: a raster's first row is its top row, and
`v = 0` belongs with the corner at project `y = 0`. Getting that backwards gives
a vertically mirrored overlay that is otherwise perfectly placed, which is why
the pattern has four distinguishable quadrants.

The alpha ramp over the video matches **straight-alpha source-over on electrical
values** to within **1.6** at every sampled alpha — the same convention measured
for clip opacity:

```
a=0.10  measured 26.1, 29.4, 87.8   expected 25.5, 30.0, 87.3
a=0.50  measured 128.1, 129.9, 48.9 expected 127.5, 130.0, 48.5
a=0.90  measured 231.0, 231.1, 8.1  expected 229.5, 230.0, 9.7
```

**Recorded: `rgba8888`, straight (non-premultiplied) alpha, sRGB/BT.709
electrical, composited source-over after the video.**

One bug this caught: the fragment shader discarded the texture's own alpha and
substituted the clip opacity, which is right for opaque video and drew the
overlay as a solid rectangle. The two paths now differ by the same uniform that
already distinguishes them, so the video path stays bit-identical.

### Results

| check | result |
|---|---|
| one overlay, orientation and colour | within 1 |
| alpha ramp, straight-alpha electrical | within 1.6 |
| two overlapping overlays, both z orders | the later z wins, both ways |
| transform and opacity on an overlay | placed by the scene matrix and its measured half-extent |
| seam, different overlay per segment | switches exactly at output frame 6 |
| 0.5× cadence with an overlay | 24 frames, **24 scene executions, 24 overlay draws, 1 upload** |
| upload accounting | one upload per resource per export, not per frame |
| failure after upload, before any draw | uploads 1, draws 0, **freed 1** |
| failure mid-draw | uploads 1, draws 7, **freed 1** |
| resource accounting on failure | started 17 = releases 17, and 18 = 18 |
| three consecutive runs | uploads 2 / freed 2 each, 68.0–68.3 MB, 56–86 ms, no GL errors |

Textures are deleted in `release`, which Transformer calls on the thread that
created them.

### Correction: `rasterBounds`, because a tight raster clips

`size` plus raster dimensions cannot describe drawing that leaves the measured
box, and text routinely does: fill padding, stroke width, blur radius and shadow
offset all extend past the paragraph, often into **negative** local coordinates.
A raster cropped to `size` clips them. A raster grown to fit them, without
recording where it now starts, shifts the bitmap by exactly the amount it grew.

So the descriptor carries both:

```ts
size: Size          // logical measurement — transform and anchor use this
rasterBounds: Rect  // visual bounds in overlay-local project units, x/y may be negative
rasterScale: number // pixels per project unit this raster was produced at
```

Native anchors on `size` and lays the bitmap into `rasterBounds`. `rasterBounds`
does not replace `size`; neither is derivable from the other.

`snapRasterBounds` grows the visual rectangle outward to whole pixels at the
requested scale. Rounding to nearest can clip one side while padding the other,
and the offset that snapping introduces is preserved in the returned rectangle
rather than discarded. The raster must then be exactly the size its bounds and
scale imply — two numbers that can disagree will, and a producer that snapped
its bounds but rasterised at the unsnapped size bakes a fractional-pixel shift
into every frame, which reads as soft text rather than as a bug.

Native also selects the **blend function from the declared premultiplication**:
`ONE`/`ONE_MINUS_SRC_ALPHA` for premultiplied, `SRC_ALPHA`/`ONE_MINUS_SRC_ALPHA`
for straight, with the shader scaling premultiplied colour by the same opacity
its alpha gets. Using one convention's function on the other's bytes haloes every
antialiased edge, subtly enough to pass for a font-rendering difference.

Re-run on device with a 300×300 logical box and a 20-unit magenta bleed ring on
every side, at scale 2 (680×680 raster):

| probe | measured | meaning |
|---|---|---|
| logical TL / TR / BL / BR | 221,20,21 · 20,201,20 · 21,20,221 · 230,230,230 | anchored on `size`, unshifted |
| ring left / right / top | 255,0,255 each | bleed present, nothing clipped |
| outside everything | 0,5,97 | the video, untouched |

Both failure modes are excluded by the same picture: anchoring on bounds would
move the quadrants 20 units, and anchoring on `size` would lose the ring.
Transform, opacity and ordering were re-run with the bleed present, and three
further refusals were added — bounds inconsistent with the raster
(`raster is 680x680, but bounds imply 1020x1020`), empty bounds, and a
non-finite origin.


## V3.4c2 — text as a portable resource

`@pictor-sdk/video-text` rasterises its **already-prepared** paragraph — the same
`layoutTextParagraph` output preview draws — into a transparent bitmap, and hands
the bytes to an injected `OverlayRasterSink`. The package does no path, directory
or checksum work and imports no adapter; the host owns all of that.

### Skia's pixel conventions, measured

An asymmetric fixture — opaque red, half-alpha green, opaque blue, one
transparent quadrant, and a distinct bottom row — answered all four questions at
once:

| question | measurement |
|---|---|
| channel order | `readPixels` **honours the requested colorType**: `RGBA_8888` gives R,G,B,A; `BGRA_8888` gives B,G,R,A (red reads `0,0,255,255`) |
| row stride | **tight** — `length == width × height × 4` exactly |
| vertical orientation | **top-down**; content drawn at y=0 reads at y=0 |
| premultiplication | **honours the requested alphaType**: `Unpremul` gives `0,255,0,128`, `Premul` gives `0,128,0,128` |

So the producer asks for `RGBA_8888` + **`Premul`** and declares
`premultiplied: true`. Requesting `Unpremul` would divide every partly
transparent pixel by its own alpha — a division by a small number exactly on an
antialiased glyph edge — and the backend selects the matching blend function
instead.

Getting there cost two false starts worth recording. `Skia.Color` parses
**`#RRGGBBAA`, not `#AARRGGBB`**: `'#ff0000ff'` is opaque *red*, so every fixture
colour was wrong in a way that looked exactly like a `readPixels` fault, and the
unexplained cyan in the first run was `'#00ffffff'` read the other way round.

### Bounds are computed, never scanned

`textVisualBounds` unions the paragraph box, the fill boxes (whose padding is
already in their own coordinates and may be negative), half the stroke width, and
the shadow box displaced by its offset and grown by its blur — then
`snapRasterBounds` grows that outward to whole pixels. Cropping by *scanning* for
non-empty pixels would move the raster's origin whenever the text changed, so the
same overlay would sit somewhere slightly different after an edit for reasons
invisible in the document.

Stroke and shadow metrics come from `textMetricsFor`, the function the layout
already uses, rather than a second copy of "fraction of document width".

### A real defect this surfaced

`prepareExport` runs on the JS runtime, and the renderer kept its prepared state
only in a Reanimated shared value. On device:

```
makeMutable({a: 1});  sv.value = {a: 2};  sv.value  ->  {a: 1}
```

A write from the JS runtime is not readable there in the same tick. Preview never
noticed because `measure` and `draw` are worklets reading the UI copy a frame
later — but an exporter that prepares and then immediately asks what was prepared
is told "nothing", every time, not as a race that usually works. The renderer now
keeps a JS-visible mirror alongside the shared value; worklets still read the
shared value.

### Program-level collection

`prepareProgramOverlayExports` walks **every segment**, so an overlay appearing
only in a later one is still staged before Transformer starts. Preparation is
deduplicated by resource id — an overlay spanning forty segments is rasterised
once — and the same id resolving to *different* content is a refusal rather than
last-writer-wins. The scene handed to each renderer carries `timeUs: 0`
deliberately: one static raster per overlay, and a segment's timestamp must not
be able to change it.

### Results

| check | result |
|---|---|
| logical size across export resolutions | **378×114 at scale 1, 2 and 3** |
| raster at those scales | 392×140 → 783×278 → 1174×418 |
| bounds origin | **−3, −13** — stroke and shadow bleed, unclipped |
| timed entry/exit (span = frames 3–8) | frame 2 pure video, **3 and 8 carry the text**, frame 9 video again |
| upload accounting | 1 upload, 6 draws, 1 freed |
| halo over white | transparent corner reads **255,255,255** |
| halo over black | **0,0,0** |
| halo over coloured | **33,96,159** against a clear of 32,96,160 |
| sink throws | `invalid: rasterising 'txt1' failed: Error: sink refused`, surface released |
| no sink supplied | `invalid: no rasterSink was supplied to the text renderer` |
| unexpected stride | refused, surface released |

The halo probes are the sharp ones: a fully transparent pixel inside
`rasterBounds` leaves all three backgrounds exactly as they were, which a
premultiplication mismatch could not do.

Animated overlays remain unsupported by construction — one static raster cannot
represent time-varying drawing, and `prepareExport` never reads the instant it is
asked at.

## V3.4e — `createMedia3VideoExporter`, experimental and unwired

Nothing constructs it for you. It is not on `VideoRuntime`, not behind Next, and
not reachable from `@pictor-sdk/video-ui` — a host builds it explicitly, which is
what makes the surface reviewable before anything depends on it.

### The project is interpreted once, in TypeScript

`planClipShards` and `compileVideoSceneProgram` run once, sources are resolved
once, overlays are rasterised once, and what crosses is a shard list, a compiled
program and a resource manifest. A test asserts the payload's shape directly:
each shard carries only `uri`, `startMs`, `endMs`, `speed`, `timelineOffsetUs`,
`forceAudioTrack` and the cadence arrays — no clip id, no transform, no opacity —
and the program JSON matches no `sourceIn`, `sourceOut`, `metadata` or `kind`.

Everything the adapter cannot do itself is **injected**: `resolveSource` turns an
opaque `MediaSource` into a URI without the exporter ever inspecting a
descriptor, and `prepareOverlays` wraps the host's registry, resources and raster
sink. Injecting the whole overlay step rather than its three inputs is what keeps
`@pictor-sdk/video-android` free of a renderer dependency — importing
`@pictor-sdk/video-skia` pulled real Skia into a package whose job is to talk to
Media3, and made it untestable in Node.

### It refuses rather than approximating

| refused | message |
|---|---|
| photo clip | `clip 'p' is a photo, which this exporter does not encode yet` |
| muted clip | `clip 'a' is muted, which needs the audio milestone` |
| project audio | `the project has 1 audio item(s), which needs the audio milestone` |
| `format: 'webm'` | `format 'webm' is not supported; this exporter writes mp4` |
| `scale: 2`, `fps: 60`, `bitrate` | one message each — honoured or rejected, never ignored |
| unresolvable source | `clip 'a' could not be resolved to a readable source` |
| pending overlay | `overlay 'cap' is still preparing; export would omit it` |
| no overlay preparer | `overlay 'cap': no prepareOverlays was supplied, so this overlay has no portable form` |

`cancel()` throws rather than silently doing nothing on a method a caller may
reasonably expect to work.

### Rasterise once per export, not once per segment

The first end-to-end run rejected itself: `resource id 'cap' resolved to
different content in a later segment`. Preparing per segment and deduplicating
afterwards cannot work — a rasteriser stages a fresh sidecar every time it is
asked, so one caption spanning two segments produced two files and then failed
its own identity check, having also encoded the same bitmap twice.

`prepareProgramOverlayExports` now collects every distinct overlay across all
segments **first**, then prepares each once. The identity checks it kept are the
ones that are real: two overlays claiming one resource id, and one overlay naming
different resources in different segments.

### End-to-end

`A[2–5s]@2× scale 0.55 → B[1–3s]@0.5× flipX opacity 0.5 → A[7–9s]@5× rot30`,
with a text overlay crossing the first seam:

| check | result |
|---|---|
| video frames | **177**, the planned 45 + 120 + 12 |
| duration | 5 899 999 µs against a compiled 5 900 000 |
| grid | exact — intervals only 33 333/33 334 |
| audio | present, 256 AAC samples to 5 908 027 µs |
| metadata | `video/avc` + `audio/mp4a-latm` |
| provenance | boundaries land exactly at output frames 45 and 165; A→B→A source identity holds either side |
| sidecars per export | **1** — the caption rasterised once, released once |
| three exports in one process | all succeeded, one staged and one released each |
| final concatenation | **177 → 177 samples, payload and sizes byte-identical** |

The sample-copy check builds the identical request from the same public helpers
and calls the gate directly, because the exporter deletes its intermediates by
design — which also independently confirms the exporter's payload is the one
those helpers imply.

Injected failures — unresolvable source, invalid overlay, missing preparer — each
rejected before any native work, with no uri returned and no partial file.

### Closing the end-to-end gate

The architecture passed before this; the evidence did not. Frame-level comparison
against the **real preview interpreter** at every required instant, plus explicit
property checks and the four failures exercised on device.

#### Decoded export against preview reference

Each reference is `composeVideoFrame` on an offscreen surface, given the decoded
source frame that `resampleClip` says that output frame shows, and then put
through the same encoder as the treatment.

| instant | frame | IoU ‰ | edge px | interior mean |
|---|---|---|---|---|
| clip A mid (2×, scale 0.55) | 22 | 999 | 2 | 8.68 |
| caption before / first | 35 / 36 | 999 / 998 | 2 | 9.04 / 8.98 |
| seam 1 before / after | 44 / 45 | 998 / 995 | 2 / 0 | 9.00 / 7.80 |
| clip B mid (0.5×, flipX, opacity 0.5) | 105 | 999 | 0 | 9.40 |
| caption last / after | 83 / 84 | 999 / 999 | 0 | 7.97 / 7.83 |
| seam 2 before / after | 164 / 165 | 999 / 997 | 0 | 9.01 / 8.51 |
| clip C mid (5×, rot 30°) | 171 | 997 | 0 | 9.94 |

Every instant reports `drawn`, so the reference genuinely composed video and
overlay rather than agreeing by both being empty. Interior error sits at the
established cross-path floor of ~7.95.

#### Properties, measured directly

| property | result |
|---|---|
| cleared exterior | outside clip A's 0.55 footprint reads **0,0,0 with spread 0** — the project background exactly, no stale frame, no bleed |
| opacity | clip B source reads 96,0,1; at opacity 0.5 the export reads **53,6,0** against an analytic 48,0,1 |
| text line breaks | preview measured **324×88**; the export's logical size is **324×88** — identical, so wrapping is the same |
| text bleed | raster bounds `-3, -13, 336×114` — stroke and shadow outside the box, carried not clipped |
| text ordering | the caption composites over the video at every caption instant above |

#### Three runs in one process

| pass | elapsed | native heap | java heap |
|---|---|---|---|
| 0 | 3061 ms | 80.8 MB | 68.6 MB |
| 1 | 3043 ms | 81.0 MB | 59.0 MB |
| 2 | 2944 ms | 81.8 MB | 46.4 MB |

#### Failures, on device

| injected | result |
|---|---|
| source resolution | no uri; rejected before any native work |
| overlay preparation | no uri; rejected before any native work |
| shard processing (`2005: Asset loader error`) | no uri, and a subsequent sweep found **0** files — nothing left behind |
| final concatenation (an intermediate destroyed before the transmux) | no uri, `started 38 = releases 38` |

**A full export succeeded after every one of them** — source, overlay, shard and
concatenation alike.

`cancel()` threw by design at the time, and said so. V3.6 slice 1 replaced that
with a real one — see below.


## V3.5.1 — per-clip mute and pitch-preserved clip audio

The blanket muted-clip refusal is gone; `project.audio` stays refused, because
background music, voice-over and mixing are the next slices and a project
carrying them would export missing exactly what the user added last.

### Fixtures that can be heard as well as seen

`avtone.mp4` carries a 440 Hz reference tone with a 2 kHz burst on each whole
second, and a **white video flash on exactly those frames**, so a click can be
aligned to a frame rather than to a timestamp. `avmute.mp4` is the same video
with no audio track at all — genuinely audio-less, which is a different case
from a clip the timeline mutes.

### Pitch is preserved, and it took a correction

Media3 re-times audio by **resampling** it, on both public paths. Measured, with
a 440 Hz source:

| path | 0.5× | 1× | 2× |
|---|---|---|---|
| `setSpeed` | 215.3 Hz | 441.4 Hz | 882.9 Hz |
| `createExperimentalSpeedChangingEffect` | 215.3 Hz | 441.4 Hz | 882.9 Hz |
| **with Sonic pitch correction** | **441.4 Hz** | **441.4 Hz** | **430.7 Hz** |

Half and double — the tape effect — from both, identically. The correction
composes rather than replaces: the resampling already moved tempo and pitch
together by the rate, so shifting pitch back by its reciprocal leaves the tempo
changed and the pitch where it started, and the resampling is still what keeps
audio and video the same length.

**Quality is reported separately and is not claimed.** At 2× the fundamental
lands 9.3 Hz low — inside one 10.8 Hz analysis bin, against a 440 Hz error
without the correction — and spectral purity drops from 1.000 to 0.998. Holding
a fundamental is not the same as sounding right, and **human judgement of
time-stretch artefacts remains pending** — narrowed, but not closed, by the
analysis recorded below.

### What the modulation and harmonic analysis does and does not clear

The V3.5.3 soak's objective gates pass, and two narrow perceptual risks were
then measured directly on the tonal fixture. Method and thresholds were frozen
and logged before any treatment section was read: 4096-frame Hann windows at a
1024 hop, dominant frequency refined by parabolic interpolation on the log
spectrum, interiors only (200 ms in from every boundary, far outside the 5 ms
de-click ramps), and the 2 kHz marker bursts excluded at ±100 ms. Modulation
counts as detected above 3× the control's standard deviation or peak-to-peak;
harmonic content counts as changed above 6 dB from the 1× reference.

| section | median Hz | sd Hz | peak-to-peak Hz | 880 Hz | 1320 Hz | 1760 Hz |
|---|---|---|---|---|---|---|
| source (pre-encode) | 439.89 | 0.000 | 0.00 | −105.95 | −110.38 | −113.15 |
| 1× | 439.92 | 0.007 | 0.03 | −93.15 | −94.91 | −99.64 |
| 0.5× | 440.37 | 0.007 | 0.03 | −94.10 | −93.22 | −99.45 |
| 2× | 439.07 | 0.005 | 0.02 | −91.56 | −90.79 | −99.17 |

**Cleared.** No detectable pitch modulation: the spread is 0.03 Hz on 440 Hz,
0.007 %, and the ratios against the control are at or below 1.0 where 3.0 was
the threshold. No chipmunking or deepening: 2× sits 3.7 cents flat and 0.5× 1.5
cents sharp, both inside 4 cents.

**Not cleared — and the table must not be read as clearing it.** Thinness is
untested. `avtone` is a pure sine, so there is no harmonic structure to
preserve; every ratio sits between −90 and −100 dB, which is to say at nothing.
What the harmonic columns actually show is that stretching added no large
distortion product, which is a different and much weaker claim than preserving
the timbre of voice or music. The ~13–17 dB the encode adds over the source is
the pipeline's distortion floor, present identically at 1×, and is not a stretch
artefact.

**The null control was degenerate.** Two independent exports produced
byte-identical audio, so it quantified encode repeatability as zero rather than
establishing a noise floor. The floor used above is the within-section spread.
This is worth recording because a control that measures nothing looks exactly
like a control that passed.

Further analysis of this fixture would yield diminishing evidence. **V3.5 and
the carried M4.1 audio gate remain open on a human pass**, on three questions no
instrument here answers: naturalness and thinness at 0.5× and 2×, seam pops
(especially the 6 s join, 2×→0.5×, which measured worst before the de-click
ramp), and perceived synchronisation across the whole of `listen-mixed.mp4`
rather than at one marker. The staged listening files are unchanged.

### Silence is silence

Muted clips use `setRemoveAudio` while the sequence still forces a track, so they
contribute digital silence in a structurally compatible stream rather than no
stream at all — a shard with no audio track cannot be concatenated with one that
has it. Audio-less sources get the same generated track.

Measured floor: **rms 0.000000, peak 0.000000** for muted, silent, and
silent-with-removeAudio, at every rate. Not "below a threshold" — exactly zero,
with no source leakage. A seam sequence audible → muted → silent → audible reads
441 Hz / 0 / 0 / 441 Hz, switching exactly at the compiled boundaries.

### `removeAudio` + `setSpeed` does not deadlock

All 30 combinations — audible, audible-resampled, muted, silent, and
silent-with-removeAudio, each at 0.1×, 0.5×, 1×, 2×, 5× and 10× — completed with
the planned frame count and a duration within one frame. Nothing hung; the
0.1× cases take ~3.9 s and the rest under a second.

### Click alignment, within one frame

The white flash lands on output frames 30 and 60. Audio rms in those frames is
**0.437 and 0.436** against 0.317–0.319 either side, so the burst is in the same
frame as the flash. AAC encoder delay and padding were read and applied rather
than assumed: both were 0 here, with a first presentation time of 21 700 µs.
The dominant frequency stays 440 across all six windows because a 30 ms burst
does not out-energise a continuous tone in a 33 ms window — the rms spike is what
localises it, and the two are reported separately.

### Open: audio is not sample-copied at concatenation

Video is: 120 shard samples become 120 byte-identical final samples. Audio is
not. With `setTransmuxAudio(true)` and a uniform channel layout, 180 shard
samples became 175 final ones of which only 120 are byte-identical in order.

One cause was found and fixed: a source's own track was **mono** while the
silence Media3 generates for a muted or audio-less clip was **stereo**, and a
concatenation cannot copy samples between tracks with different channel counts.
Every shard is now mixed to one layout, and all three read 44 100 Hz stereo — but
the concatenation still re-encodes. **Audio therefore takes a second generation
on export.** The visual one-generation property is unaffected.

### Resources

Three consecutive exports: 1898 / 1876 / 1899 ms, native heap 69.3 / 69.6 / 69.4
MB, no GL errors, `started == releases` each time. An injected concatenation
failure returns no uri with started 31 = releases 31, and a full export succeeds
immediately afterwards.

### Separating the pipelines, and the muxer-level copy

The previous slice left audio taking a second generation because shards carried
audio and a concatenation cannot copy samples between separately-encoded tracks.
The pipelines are now separate and never meet until a step that decodes nothing.

**Video** shards carry no source audio and concatenate exactly as before. They do
carry a *generated silent* track, because Media3 drives its speed path through
audio and a video-only item at any rate other than 1 stalls with "no output
sample written" — measured, at every rate. That track exists to satisfy the
re-timing and is discarded by the mux.

**Audio** is one audio-only Transformer pass over the whole timeline, straight
from the original sources, with the trims, per-clip speed, Sonic pitch correction
and channel normalisation applied there. A muted or audio-less span becomes
`addGap` of exactly its compiled duration — not a silent media item, which would
drift by its encoder's priming and move every clip after it.

**The final step is `MediaMuxer`, not Transformer.** Transformer was already
measured re-encoding audio when combining inputs, and the brief's instruction was
to stop rather than accept a second AAC encode. `MediaMuxer` has no encoder: it
writes the sample bytes it is given, so both payloads survive by construction
rather than by a flag being honoured.

Two crashes were fixed on the way. `Composition.Builder.experimentalSetForceAudioTrack`
on an audio-only composition throws `trackTypes must only contain
TRACK_TYPE_AUDIO and/or TRACK_TYPE_VIDEO` from inside `build()` — on the main
thread, taking the process with it. The force belongs on the sequence, and the
main-thread body is now wrapped so a malformed composition fails the export
instead of the app.

#### Gates

| gate | result |
|---|---|
| final video payload = concatenated video payload | **135 → 135, byte-identical** |
| final audio payload = audio-only timeline output | **196 → 195, every kept sample byte-identical in order** |
| audible / muted / silent / audible seams | 441 Hz · 0 · 0 · 441 Hz, purity 1.000 |
| non-first-item speed, audio | the fourth span runs at 0.5× and holds 441 Hz |
| compiled duration | video track is exactly 4 500 000 µs |
| AAC tail | trimmed at the compiled end; the last audio sample starts at 4 491 609 µs |
| click / flash alignment | white flash on output frame 0; audio energy in decoded window 1, which is the 1 600-sample (36.3 ms) encoder delay — within one video frame once it is subtracted |
| three runs | 2788 / 2652 / 2873 ms, native heap 68.0 / 68.6 / 67.7 MB, `started == releases` |

The one remaining overhang is inherent: the last audio sample *starts* before the
compiled end, and its own AAC frame length extends the declared audio duration by
one frame. Removing that would mean re-encoding, which is the thing this
architecture exists to avoid.


## V3.5.2b — the backend mix

`AudioMixer` executes the compiled plan and nothing else: no `AudioItem`, no
`kind`, no duration policy, no notion of what a muted clip is.

**One output format, chosen rather than inherited: 48 000 Hz, 2 channels, 32-bit
float** while mixing. Float because a sum must be able to exceed full scale
before it is clipped.

**Time is integer arithmetic, converted once.** `sampleAt` divides from the
absolute timeline position rather than accumulating a rounded step per buffer —
the latter loses a fraction of a sample each time, which is drift that never
reproduces on a short test. Every plan boundary becomes a half-open sample range
once, and gain is evaluated from the absolute sample position, so a buffer
boundary cannot move the envelope.

**Sum, then saturate, once.** Clipping each contribution as it arrives would clip
sounds the sum never made loud, and would make the result depend on mix order.

Silence is an **empty contribution**: nothing is decoded and nothing is
generated, because the accumulator is already zero there.

### Measured

| check | result |
|---|---|
| format normalisation | a 44.1 kHz mono source and a 48 kHz stereo source both arrive as 48 kHz stereo, reading 445 Hz and 996 Hz |
| overlapping distinct frequencies | two tones at gain 0.5 give rms 0.215 with spectral purity 0.41 — two peaks, not one |
| gain and fades vs the analytical oracle | mid-span 0.791 against an oracle 0.800; ramp points differ by the AAC priming delay, which shifts the probe rather than the envelope |
| muted span and uncovered region | **exactly 0.000000** rms and peak |
| saturation | one source peaks at 0.951; two summed peak at exactly **1.000** with rms 0.867 rather than 1.34 — clipped only after summation |
| determinism | the same plan mixed twice is byte-identical |
| drift over 9 s | the 1 kHz click reads 0.364 / 0.368 / 0.365 at seconds 1, 4 and 8 against a 0.317 floor — no accumulation |
| integration | video 120 samples ending at exactly 4 000 000 µs; audio 188 samples with **first PTS 0**, since the mixer's own encoder and muxer produce clean timestamps |
| A/V alignment | white flash on output frames 0 and 30, matching source seconds 1 and 2 |
| unresolvable audio source | rejected naming the span, temporaries swept, next export succeeds |
| three exports | 5076 / 4833 / 4789 ms |

### Open: a rate-changed clip contributes no audio

`contributed: {a: 95851, b: 0, c: 0, music: 143360}` — span `b` is 0 because it
is muted, which is correct. Span `c` is the only clip at a rate other than 1, and
it decodes to nothing.

Rather than ship a mix quietly missing a clip, **a non-silent span that
contributes no samples now fails the export by name**:

```
audio mix: span 'c' contributed no samples (source window 5000000..7000000 at speed 2.0)
```

That is the same rule applied everywhere else here: a file that is plausible and
incomplete is worse than no file, because nothing downstream can tell it from a
correct one. Clip audio at rate 1, muted clips, audio-less clips and project
audio items all mix correctly; **clip audio at a rate other than 1 is unsupported
until this is found**, and says so.

## Decisions taken

1. **`media3-transformer` and `media3-effect` are approved**, as Android library
   dependencies of the optional `@pictor-sdk/video-android` adapter only, pinned to
   `1.9.4` through the existing `ext.media3Version`. No `@pictor-sdk/*` JS package
   gains a dependency and no Expo SDK 54 pin moves. **They are added when V3.3
   begins, not before** — V3.1 and V3.2 must not need them, and if a slice
   reaches for them early that is a signal the composition is not actually
   platform-neutral.

2. **`VideoExportSpec` gains an optional destination**, deferred to V3.6 so the
   type changes once, when there is an adapter to honour it:

   ```ts
   destination?:
     | { kind: 'temporary' }
     | { kind: 'file'; uri: string; overwrite?: boolean }
   ```

   **Default is `temporary`.** The adapter returns the resulting URI and stops
   there. Publishing to `MediaStore`, handing to Photos, sharing, or moving into
   permanent storage is an explicit host action. `MediaStore` is not the silent
   default: writing to a user's gallery is a visible, hard-to-undo act, and a
   library that does it because a field was unset is doing it on the host's
   behalf without the host having said so.

3. **The composition function lives in `@pictor-sdk/video-skia`** — it has the Skia
   peer and the texture helpers, and a new package would buy nothing. The boring
   option.

The accessibility defect found in the M4.2 audit is **M4.3**, a separate
milestone. Export must not absorb an unrelated UI defect.


## V3.6 slice 1 — the asynchronous job, and what its gates found

Cancellation was impossible by construction before this: the export held the
bridge for the whole encode, so the message asking it to stop could not be
delivered until the thing it would stop had finished. The work moved to a
worker, the job got an identity, and `VideoExportCancelled` became a typed error
carrying the job and the stage.

The gates then found four defects, none of which was the design they were aimed
at. Recorded here because the wrong diagnoses are as informative as the right
one: three of the four were attributed by reasoning and two of those were wrong.

**A cancel arriving before the job registered was dropped.** The async call is
dispatched by the bridge, so a cancel issued immediately after it can reach
native first; `cancelJob` found no job with that id and discarded the request.
Measured at 4.5 s to settle with the output fully encoded. The id is now
remembered and consumed when the job begins.

**A cancel between job start and Transformer construction was lost**, since the
Transformer is built inside a main-thread post. The flag is checked before
`start`.

**A cancel never reached the Transformer that encodes video at all.** Two
construction sites; only one registered itself. `cancelJob` returned in 30
microseconds while the shard carried on — traced at 0.1×, where the cadence loop
went from 30 copies to 220 *after* the cancel had "returned". Every cancellation
was really waiting for the shard to end on its own.

**`Transformer.cancel()` is silent.** Once the cancel did arrive, the trace
showed it entering and exiting on the main thread in 47 ms with no `onCompleted`
or `onError` ever following, so the run's latch was never released and the
export sat on `await` until its timeout. The cancel now releases the latch it
silenced.

The first two were found by the gate reporting the wrong *stage* — every
cancellation said `finalising`, which is worse than saying nothing because it
looks like information. The last two were found only by timestamping both
threads.

### Measured, isolated session, controlled fixtures

| case | settles |
| --- | --- |
| cancel before native work | 7 ms |
| cancel at overlays / resolving / shards / betweenShards / audio / concatenating | 2–15 ms |
| cancel during live 0.1× repetition | 141 ms |
| cancel under event-driven backpressure | 8 ms |
| injected held-input failure | **729 ms**, 54 ms from throw to latch release |

Backpressure was created by withholding output-frame release so the pool drains
and `pump` takes its ordinary stall path — the GL thread is never parked, and
the event-driven design is unchanged. The held-input failure fires at 37 emits
with `owed=3, held=true`, stays `VideoExportRejected` with its original reason
rather than becoming a cancellation, and settles only after the effect has
released.

### Accounting, in three domains that never mix

Reporting "started 29, completed 29, cancelled 10" as one balance was
incoherent: `started` counted Transformer runs, several per export, while
`cancelled` counted jobs. Numbers that cannot be addends of one another,
presented as a reconciliation, are worse than none.

```
jobs       accepted = succeeded + cancelled + failed + active
runs       started  = succeeded + cancelled + failed + active
           started  = released + currentlyAllocated
resources  created  = released + live, per type
```

Terminal outcomes are mutually exclusive and **release is not one of them** — a
failed run still releases. Every run carries its parent job, so the gate reports
`unattributed: 0` rather than assuming it. Making this reconcile immediately
exposed a double count, seen on the device as `active: -1`.

Cleanup and recovery held throughout: the cache directory ended empty, native
heap plateaued at 66 MB, three cancel-then-export cycles all recovered, and the
next full export succeeded in the same process every time.

### Two things recorded rather than fixed

**The 10.5 s wedge is stall *detection*, not failure *reporting*.** Withholding
output frames indefinitely with no fault injected leaves the pipeline stalled,
and the 10.5 s is Media3's own muxer timeout discovering it. Nothing in the
process knows a failure exists before that moment, so no terminal signal of ours
can shorten it. The known failure above reports in 729 ms.

**`release()` runs with `held=true`.** The effect is released while still
holding an input, tripping its own `problem("released while holding an input")`
diagnostic. Media3 owns the input across release, so this is not a leak — but it
rests on that ownership assumption, and if it ever changes this becomes a real
question rather than a note.

## V3.6 slice 2 — heartbeat, and the threshold it justifies

Progress and heartbeat are different signals, and conflating them is what makes a
watchdog wrong in both directions. Progress is completed user-visible work,
throttled. Heartbeat is evidence that work is happening at all: unthrottled,
counted natively, and free not to move the visible percentage. A long mux keyed
on progress looks stalled; a 0.1× shard keyed on elapsed time looks stalled too.
What actually marks a wedge is **silence from every source**.

### Attributing the silence, rather than tolerating it

The first measurement put the worst legitimate gap at **5414 ms** — leaving no
useful threshold between it and Media3's own 10.5 s stall detection, which would
have made our watchdog the second thing to notice. The gap was not the export
being slow: it was the Sonic time-stretch and AAC encode inside the audio mix,
which at 0.1× turn one second of source into ten with nothing beating. Beats
inside `AudioMixer.drain` and `encode` dropped the worst gap to 1668 ms.

### The production series, with gate hashing removed

1668 ms was measured with provenance hashing running — every sample of both
intermediates and the result read and digested, beating as it went. That is
conformance work, and a threshold calibrated against work the user never pays
for is calibrated against the wrong export. Hashing moved behind
`exportGateProvenance` (off by default) and the seven cases ran again on the
production path:

| case | worst gap, with hashing | worst gap, production |
| --- | --- | --- |
| short 1× | 189 | 176 |
| long 1× | 444 | 357 |
| slow 0.1× | **1668** | **1426** |
| fast 10× | 336 | 315 |
| mixed-speed multi-clip | 253 | 281 |
| muted | 164 | 167 |
| project audio | 228 | 219 |

Removing the diagnostics opened no new silence — the mux beats on its own sample
batches rather than on the hashing that was reading them. **`STALL_GRACE_MS` is
frozen at 5000 ms**: 3.5× the worst production gap, and half the platform's
10.5 s. The earlier record claimed "three times" over 1668 ms, where the true
ratio is 2.9988; the test had been relaxed to 2.9 to let that sentence pass.
Both are corrected, and the assertion now reads `>= 3` against a number that
supports it.

### Heartbeat ownership

A process-wide sink is only safe if a beat from a released run cannot keep a
newer stalled job alive. Ownership is an epoch taken in `beginJob` and discarded
in `endJob`; producers capture it at construction and a beat whose epoch is not
current is dropped. Measured on device, each row an assertion rather than an
observation:

| gate | result |
| --- | --- |
| beat with no job running | rejected |
| beat at the live epoch | accepted |
| completion detaches the epoch | 15 → 16 |
| stale beat after completion | rejected |
| concurrent native job | refused: "an export is already running" |
| stale beat after cancellation | rejected |
| old run's epoch offered to the next job | rejected |
| new job after cancellation | new epoch 17 → 19, live beat accepted |
| new job after failure | new epoch 20 → 23, stale rejected |

No timer-generated beats anywhere: a "still alive" tick on a schedule would
conceal exactly the blocked worker the watchdog exists to find.

## V3.6 slice 2 — user-visible progress

The native run is one call that resolves at the end, so progress is *read* rather
than subscribed to. A pump polls at 8 Hz and feeds two consumers: the reporter,
which is throttled and monotonic, and the watchdog, which keys on the beat total.
Native counting stays unthrottled — output frames in the cadence program,
interleaved samples in the AAC encoder, a flag at the mux — all owned by the
heartbeat's epoch so a shader program Media3 has not finished with cannot credit
a frame to the job running now.

### Raw sequences, Pixel 7, isolated session

Every successful export: exactly one 0, exactly one 1, monotonic in both
progress and time.

```
short        [0, 0.015, 0.984, 1]
long         [0, 0.004, 0.008, 0.011, 0.015, 0.183, 0.309, 0.351, 0.434,
              0.518, 0.686, 0.728, 0.854, 0.998, 1]
multiShard   [0, 0.004, 0.006, 0.007, 0.009, 0.014, 0.015, 0.283, 0.551,
              0.752, 0.819, 0.997, 1]
slow01x      [0, 0.005, 0.011, 0.015, 0.149, 0.284, 0.418, 0.552, 0.686,
              0.821, 0.955, 0.998, 1]
fast10x      [0, 0.004, 0.01, 0.015, 1]
audio        [0, 0.01, 0.015, 0.461, 0.907, 0.995, 1]
muted        [0, 0.011, 0.652, 1]
overlay      [0, 0.013, 0.015, 0.682, 0.992, 1]

cancelled    [0, 0.002, 0.006, 0.01, 0.014, 0.015]   VideoExportCancelled, no 1
failed       [0]                                     VideoExportRejected, no 1
stalled      [0, 0.001, 0.001]                       VideoExportStalled, no 1
recovered    [0, 0.015, 0.682, 0.992, 1]             the export after the wedge
```

Nothing arrives after settlement: the callback count at the moment the promise
settled equalled the count 1.5 s later in every cancelled, failed and stalled
case. A callback that threw on every invocation was called seven times and the
export still succeeded.

### The forced wedge

`exportGateStallAfterFrames` makes the cadence program go quiet after N frames —
no emit, no beat, no exception. Every other fault control raises something; this
one produces the condition the watchdog exists for and that nothing else
imitates.

```
VideoExportStalled  stage=shards  idleMs=7048  settled at 8983 ms
runs   started 5 = succeeded 2 + cancelled 2 + failed 1 + active 0, released 5
temp   created 7 = released 7 + live 0
```

Settling at 8983 ms is 1.5 s ahead of Media3's own 10.5 s stall detection, which
is the whole point of having a watchdog. The teardown is the native cancel — the
only path in this process that reliably lets go of the Transformer, the muxer and
the codecs — so the run counts as cancelled in the *run* domain while the job
reports `VideoExportStalled`. Nobody pressed anything, and the outcome says so. A
user cancel racing the watchdog still settles as `VideoExportCancelled`.

### Two defects the gates found

**Repeated identical emissions.** Polling reported the same fraction every tick
while a shard encoded, and each one crossed the bridge. A one-second export spent
three of its ten callbacks re-sending 0. Suppressed: a repeat is not an update,
and liveness is the heartbeat's job.

**The temp-file ledger disagreed with the disk.** It reported `live: 36` while
the cache directory held nothing. `live` was computed as `created - released`,
which makes the invariant true by construction and therefore worthless — several
delete sites removed a file without incrementing the counter, and the difference
absorbed it. `live` is now counted from the set the files are tracked in, release
is a single accounted act, and the snapshot carries `reconciles`. Measured after:
created 106 = released 106 + live 0, against an empty cache directory.

### The threshold, re-derived and moved to 7 s

The second commit's split missed the *per-shard* provenance hashing, so the
1426 ms series was still measured with diagnostics running. With all of it gated,
the worst source moved from `muxBatch` to `audioBlock` — the mux beats on its own
sample batches, and once the hashing that was reading them stopped, the audio mix
became the quietest stage again.

Three passes of seven cases, worst gap per case: 274, 713, 468, **2046**, 283,
404, 273 ms. Three passes rather than one because a single pass is not a maximum:
the same 0.1× case read 1668, 1426 and 2046 ms in three sessions, and freezing
from the lowest would have derived a threshold from a run that went well.

**`STALL_GRACE_MS` is 7000 ms** — 3.4× the worst observed gap, and 3.5 s ahead of
the platform's 10.5 s. That leaves roughly one doubling of the worst legitimate
silence before the two constraints meet, which is the honest state of the margins
and not much room. **This is Pixel 7 evidence, not a claim about Android**: a
slower encoder or a thermally throttled device can produce a longer honest gap,
and on such a device there may be no gap between the two constraints at all.
`Media3ExporterOptions.stallGraceMs` exists for exactly that, and multi-device
validation may move the default.

## V3.6 slice 3 — destinations

`VideoExportSpec.destination` takes a temporary or a `file:` uri, and omitted
means temporary. Nothing ever falls back: a destination that cannot be honoured
fails naming the reason, because writing to the cache and returning that instead
produces an export that reports success while the file is nowhere the caller
asked for.

The bytes go to a staging file in the destination's own directory — same
filesystem, so the last step is a rename — are flushed with `fsync`, and the
staged container is opened and verified before it is allowed to become the
target. The copy runs inside the native job, so cancelling during it uses the
same epoch and cleanup path everything else does.

### `link(2)` does not work on emulated storage

The design refused an existing target with `link(2)`, which fails with `EEXIST`
in the kernel and so has no window for a race to happen in. On the Pixel 7 that
made **every external destination unpublishable without an overwrite**:
`/storage/emulated/0/Android/data/…` is a FUSE mount with no hard links, and the
call raised `EACCES` — on a directory the app writes to freely. The errno says
denial and means "not this operation, here".

So there is a second path: `O_CREAT | O_EXCL` to claim the name, then the
rename. Still one kernel operation for the race, and it costs a window two
syscalls wide in which the target exists and is empty. That window only ever
exposes a zero-byte file this export is about to fill — the branch is the one
where the target did not exist, so there is no previous version to damage — and
it is at publication rather than validation, so it is microseconds rather than
the length of an export.

Nothing is masked by falling through on `EACCES`: the fallback's first act is
`open` on the same path, so a directory that genuinely cannot be written fails
there with its own errno. The `unwritable` row below is that path working.

### Measured, Pixel 7, app-external directory (not the gallery)

| case | result |
| --- | --- |
| temporary | cache file, readable, 2 tracks, 2 005 300 µs, one 1 |
| temporary after release | gone — it survives until the caller says so, not before |
| new file | published, readable, video + audio, 159 597 bytes, one 1, no staging left |
| existing, `overwrite: false` | refused; **target byte-identical**; no staging left |
| existing, `overwrite: true` | replaced, readable, 2 tracks, correct duration, one 1 |
| `content:` | refused, naming why a document provider is a different problem |
| `https:` | refused as remote |
| directory uri | refused, asking for a filename |
| malformed escape | refused |
| unwritable directory | refused, naming the file only |
| failure during the copy | refused; **target preserved**; staging removed |
| failure after staging, before the rename | refused; **target preserved**; staging removed |
| concurrent target creation | refused with `already exists`; **the racing content kept** |
| cancellation during the copy | `VideoExportCancelled`, stage `publishing`; **target preserved** |
| retry in the same process | published, readable, one 1 |

No case emitted `progress: 1` except the four that published. No staging file
survived any case. The ledgers reconcile: runs 18 = succeeded 18, released 18,
`unattributed: 0`; temporary files created 44 = released 44 + live 0.

Two things stated rather than implied. **Low space is simulated**, through the
injected copy failure — the cleanup path is the same one `ENOSPC` takes, but the
device was not actually filled. And the cancelled publication counts as neither
cancelled nor failed in the *run* domain, because by then every Transformer run
had already succeeded; the job reports the cancellation, the runs report what
they did.

MediaStore, the gallery and sharing remain out of scope.

### Crash-atomic no-replace: `renameat2`

The `O_CREAT | O_EXCL` claim followed by a rename was race-safe and **not
crash-safe**, and the difference is not theoretical. Killing the process between
the two calls, on the device:

```
-rw------- 1 u0_a654 ext_data_rw      0  atom-target.mp4
-rw-rw---- 1 u0_a654 ext_data_rw 159597  .pictor-staging-1664010944084220.tmp
```

A zero-byte destination nothing can distinguish from one somebody meant to
create, and a 159 597-byte orphan in a directory the temporary sweep never
looks at. The next `overwrite: false` export to that path was refused with
`already exists`; recovering needed an `overwrite: true` the caller had not
asked for.

`renameat2(AT_FDCWD, staging, AT_FDCWD, target, RENAME_NOREPLACE)` is the
primitive without that shape: one syscall that either publishes the complete
file or returns `EEXIST`. Reached through `syscall(2)` from adapter-private JNI,
because bionic only exposes the wrapper from API 30 and whether the *kernel* has
it is a different question from whether the *headers* do. Probed by performing
it in the destination's own directory rather than inferred from an API level.

**It works on the external FUSE volume.** Probed on the Pixel 7 in
`/storage/emulated/0/Android/data/dev.pictor.example/files`:

```
renameat2 onto a free name      → 0
renameat2 onto an existing name → EEXIST
link                            → EACCES
```

So publication is now: `renameat2` first, `link(2)` second for filesystems that
predate it, and **an explicit refusal** if neither exists —

> `'reel.mp4' cannot be written without overwrite: this filesystem has no atomic
> create-if-absent, so a crash could leave an empty file; pass overwrite to
> replace it instead`

The claim-then-rename sequence is not a fallback. It is reachable only from a
gate flag, kept so the window stays demonstrable rather than merely deleted.
`overwrite: true` is unaffected: a single `rename(2)` is atomic everywhere, and
it still succeeds on a filesystem with no no-replace primitive at all.

| gate | result |
| --- | --- |
| probe on the destination filesystem | `renameat2` supported, `link` EACCES |
| no-replace onto a free name | published, readable, 2 tracks, 159 597 bytes, one 1 |
| no-replace onto an existing name | refused; target byte-identical |
| primitive suppressed, `overwrite: false` | refused naming the filesystem; nothing left behind |
| primitive suppressed, `overwrite: true` | published, readable — one rename needs no primitive |
| **killed between claim and rename** (old sequence) | 0-byte target + orphan; next export **blocked** |
| ↳ recovery | only by `overwrite: true`, which the caller never asked for |
| **killed inside the copy** (settled design) | **no target**; one orphan |
| ↳ recovery | next `overwrite: false` **succeeds**, orphan swept, one 1 |

Staging orphans are now swept from the destination's directory at the start of
each publication. They are not in the cache, so nothing was ever going to
collect them — a crash left the size of a whole export behind permanently.

## V3.6 slice 4 — the production exporter

`createMedia3VideoExporter` honours `VideoExporter` in full, and nothing on the
production path calls an `exportGate*` method.

### Ownership is in the type

```ts
type VideoExportResult =
  | { kind: 'temporary'; uri: string; release(): Promise<void> }
  | { kind: 'file'; uri: string }
```

A temporary carries the one call that disposes of it. A file destination carries
none, because the caller chose the path and it is theirs — an optional cleanup
method on a single shape would put "delete the user's video" one typo from every
success path. Both branches carry `uri`, so a caller reading only that is
unaffected.

**The failure cleanup was a sweep, and a sweep takes files this export did not
make** — including the temporary a *previous* export handed a caller who is
still holding the uri. Production now releases nothing implicitly;
`exportReleaseTemporaryOutput` removes one path and refuses any it did not
create, which is what makes it both idempotent and unable to delete a host's
file.

### Every source resolved as what it is

The audio path passed `playable[0]` for every span, so project music resolved
with the first video clip as context. A resolver keyed on the clip returns that
clip's media for the whole timeline's audio: a plausible file with the wrong
sound in it. Resolution now takes an `ExportSourceContext`.

The mix program deliberately does **not** record whether a span id names a clip
or an audio item — that program crosses to a backend, and those are project
concepts a backend must not interpret. The adapter has the project and looks it
up. Gated by a test with two clips and two music items resolving to four
distinct uris, so passing the first clip cannot accidentally pass.

### Error taxonomy

| type | meaning | what a caller does |
| --- | --- | --- |
| `VideoExportRejected` | the project, destination or a resource is not encodable | change the input |
| `VideoExportCancelled` | someone pressed stop; carries job id and stage | nothing |
| `VideoExportStalled` | heartbeat silence; carries stage and idle duration | retry, report |
| `VideoExportFailed` | the platform gave up; carries stage and the native cause | retry, free space, report |

Refusals are matched against the reasons native can refuse for; anything
unrecognised is a **failure**. That default is the safe one — a new encoder error
misreported as "unsupported" blames a user whose project was fine.

### Two cancellation gaps the device pass found

Cancelling 1.5 s into a three-second export settled in **3316 ms**, against a 2 s
target. Two stages could not observe the request:

- **The mux copy loop** ran to completion before the checkpoint after it.
- **The audio mix** — decode, Sonic stretch, AAC encode — had no cancellation
  check at all. At 0.1× that stage is most of the export.

Both now check between samples and blocks. The same case settles in **78 ms**.

### Diagnostics-off production pass, Pixel 7

| gate | result |
| --- | --- |
| fault controls with diagnostics off | all three refused: "diagnostics are not enabled" |
| temporary + release | readable, 2 tracks, 3 008 000 µs, 418 717 bytes, one 0, one 1 |
| ↳ release, then twice more | gone after the first; repeats harmless |
| file destination, fresh | published, one 1, **no `release` on the result** |
| ↳ `overwrite: false` over it | refused; target byte-identical |
| ↳ `overwrite: true` | replaced, readable, one 1 |
| 1× + 2× + music + fades | 3 008 000 µs — 2 s at 1× plus 2 s of source at 2× |
| cancel at 0 / 120 / 400 / 900 / 1500 ms | settled 2 / 44 / 38 / 37 / 78 ms after the request |
| throwing progress callback | called 11 times, export succeeded |
| reuse after success, refusal, refusal | `ok:temporary`, rejected, rejected, `ok:temporary` |
| production heartbeat sources | `muxBatch`, `publishBytes`, `audioBlock`, `cadence` — no hashing |
| ledgers | runs 30 = 27 + 3 + 0 + 0, released 30, `unattributed: 0` |
| temporary files | created 49 = released 49 + live 0; `liveTemporaries: []` |
| native heap | 69.6 MB, a plateau |
| fatal / GL errors | none |

No terminal path emitted `1` except the successful ones, and no callback arrived
after settlement.

### Armed diagnostics still work, and disarm cleanly

| gate | result |
| --- | --- |
| arm | `{ diagnostics: true }` |
| injected stall | `VideoExportStalled`, stage `shards`, 7363 ms |
| injected publication failure | `VideoExportFailed`, cause preserved |
| disarm | `{ diagnostics: false }` |
| controls after disarm | refused again; the next export succeeded with one 1 |

Gate controls are inert until armed **including the ones a shard descriptor asks
for**, so a shipped build is not one malformed JSON field away from injecting a
cadence failure into a real export. Disarming clears every control, so a
conformance run cannot leave one set.

### Still `@experimental`

Nothing was promoted. The exporter is not wired to a UI, has run on one device,
and its watchdog threshold is Pixel 7 evidence. Removing the tag would be a claim
about hardware this has not seen.

## V3.6 slice 4 follow-up — the production boundary is compile-time

The boundary was `ExportGate.diagnostics`, a `@Volatile var` a host armed by
calling a method. That makes "a shipped build cannot inject a failure" a
statement about which file calls what, and the requirement is about the binary:
any JavaScript could arm it.

So the decision moved to compile time. `BuildConfig.PICTOR_DIAGNOSTICS` is true
in debug, true in a release built with `-PpictorDiagnostics=true`, and false in
every other release. The runtime `armed` flag survives only to scope a
conformance run *within* a build that has the controls — `Diagnostics.ENABLED &&
armed`, a conjunction that can narrow and never widen.

Two guards, because one is not enough. Every mutating `exportGate*` method
refuses on its **first statement**, so arming is impossible; and every site that
would act on an injected fault also reads the constant, so a value that somehow
got set could still do nothing. Read-only accounting — the run and resource
ledgers, heartbeat counts, the live-temporary list — stays available, because a
ledger that only exists in a variant nobody ships proves nothing about cleanup.

### What the device gate found

The first release run failed every export with `diagnostics unavailable in this
build`. `exportRunProjectAsync` — the production entry — called
`exportGateRunProject` internally, so guarding the gate surface killed the real
path. The TypeScript check was clean and the native routing was not, which is
exactly the gap between "the exporter calls no gate method" and "a release build
cannot reach gate behaviour". Split into `runProjectInternal`, with the gate
wrapper adding only its refusal, and pinned by a source test that walks the
module and fails on any non-gate method calling a gate one.

### Release variant, `PICTOR_DIAGNOSTICS = false`

| arming attempt | result |
| --- | --- |
| `exportGateEnableDiagnostics(true)` | `diagnostics unavailable in this build` |
| cadence stall | refused |
| publication fault | refused |
| copy hold | refused |
| provenance hashing | refused |
| synthetic heartbeat | refused |
| temporary sweep | `-1` — distinguishable from a sweep that found nothing |
| gate run entry | refused |

Then a normal export on the same build: `temporary`, readable, 2 tracks,
video + audio, 3 008 000 µs, exactly one 0 and one 1, monotonic, released on
request and gone. Reused twice in the same process. Runs 9 = succeeded 9 =
released 9, `unattributed: 0`; temporary files created 15 = released 15 + live 0;
`liveTemporaries: []`. Heartbeat sources `muxBatch`, `publishBytes`,
`audioBlock`, `cadence` — no hashing among them.

### Diagnostics variant, `-PpictorDiagnostics=true`

The same script, so the guard cannot be hiding behind a broken harness:

| arming attempt | result |
| --- | --- |
| `exportGateEnableDiagnostics(true)` | `{ diagnostics: true }` |
| cadence stall | `{ ok: true, stallAfterFrames: 20 }` |
| publication fault | `{ ok: true, mode: "afterStage" }` |
| copy hold | `{ ok: true, mode: "holdCopy" }` |
| provenance hashing | `{ ok: true, provenance: true }` |
| synthetic heartbeat | `{ accepted: false }` — reached the method; refused by *epoch ownership*, no job being active |
| temporary sweep | `2` — a real sweep |
| gate run entry | reached the parser, refused on the payload rather than the build |

Disarming cleared every control, and the export that followed was identical to
the release one: temporary, readable, 2 tracks, 3 008 000 µs, one 0, one 1,
reused twice, both ledgers reconciling.

### Source gates

Structural, because a later edit that removes a guard would otherwise be found
by a user whose export had a failure injected into it.

- No production TypeScript file calls an `exportGate*` method; the TurboModule
  spec may **declare** them, since codegen needs the shapes.
- No production *native* method routes through a gate one.
- `Diagnostics.ENABLED` is a `val` from `BuildConfig`, and the gradle file makes
  it false in release unless the property is passed.
- `ExportGate.diagnostics` is the conjunction, so `armed` cannot widen it.
- Every non-accounting gate entry refuses on its first statement.
- The three accounting readers do not mention the constant and set no fault
  field — they are separated from the controls and cannot change execution.
- Every injector site — cadence failure, cadence stall, overlay failure, concat
  failure, all four provenance sites, the publication fault, the copy hold and
  the synthetic beat — is guarded.

## V3.6 slice 5 — Next, wired

`createExportSession` owns the orderings; `VideoExportSheet` shows one line of
status, a bar, and the actions that make sense for the phase. The screen builds
the exporter with one resolver and passes the project. No sharing, gallery, file
destinations, background work or preview player — a button for any of them would
be a promise the adapter cannot keep.

### What the session had to get right

**Ownership.** A successful temporary hands back a file the adapter will not
delete, so exactly one of dismiss, retry, unmount, or a newer result releases
it. `release` is chosen by `kind`, so the file branch is unreachable even if its
shape gains a method. A release that fails is reported and never promoted: the
file exists and the user has it.

**A cancel that loses the race.** The exporter settles cancelled whenever a
cancel was requested, so the UI says cancelled — while the encode may already
have produced a file nothing else will come back for. That result is released
without ever being shown.

**Two defects the tests found.** A throwing subscriber escaped `emit`, and since
the first emission happens before the adapter is called it could stop an export
from starting at all. And progress was accepted while the phase was terminal, so
a late callback moved a bar on a screen already showing a result.

One ordering is stated rather than faked: "job A's settlement replaces job B"
cannot happen, because a promise settles once. The test asserts that contract
instead of a call sequence no adapter can produce.

### Device gates, diagnostics-off release build

| gate | result |
| --- | --- |
| triple-tap Next | **one** export; runs 3/3/0 for a two-clip project |
| progress | 0 → 1 → 9 → 18 … → 93 → **99**, then 100 only on the result |
| completion | `completed`, `result=temporary`, live temporary held |
| Done | released; **cache directory empty** |
| Cancel mid-export | `exporting → cancelling (18%) → cancelled`, live 0, no partial output |
| Cancel then Retry | "Export cancelled" with Retry → "Export complete" |
| Back while exporting | `cancelling (1%) → cancelled`, live 0, editor stays put |
| Background while exporting | `cancelling (1%) → cancelled`, live 0 |
| three success/dismiss cycles | cache empty after each; heap 49.0 → 49.8 → 50.8 MB |
| ledgers | runs 29 = 28 + 1 + 0, released 29, `unattributed: 0`, temp `reconciles: true` |

### Outcomes rendered, diagnostics build

| outcome | phases | message |
| --- | --- | --- |
| rejected | `preparing → failed` — never reached `exporting` | `fps 60 is not supported yet; only 30 is` |
| stalled | `exporting → failed` | `The export stopped responding. Try again.` |

Each returned to `idle` on Done, and the next export succeeded.

### Two things not shown on device

**The unexpected-failure sheet.** `VideoExportFailed` is unit-tested, and the
injected publication fault does not reach a temporary export — it is
destination-specific, and this slice exports temporaries only. There is no
injector in this build that produces a platform failure on the temporary path,
so the sheet's `failed` branch has been exercised in Node and not on the device.

**A distinct `preparing` frame in the successful case.** React coalesced it with
`exporting` in most runs; it was observed separately in the rejection case,
which settles during `preparing`. The transition exists — it is not a rendering
guarantee this pass established.

### A trap worth recording

Two gates initially read as failures because `uiautomator dump` returned a stale
hierarchy — Back "did not cancel" and a cancelled export "completed". The
transition log, emitted from the session itself, showed both had behaved
correctly. On a screen that changes while being dumped, the dump is not evidence.

## V3.6 slice 5 follow-up — the unexpected-failure branch, and retention

### A host-side stub, not a manufactured native fault

The `failed` branch of the sheet had never rendered on a device. The only
injector that produces a platform failure is destination-specific and does not
reach a temporary export, and there is no honest way to make one occur on this
destination — so the failure was injected where the UI actually consumes it, at
the `VideoExporter` the host passes in. The compile-time boundary was untouched:
the build reports `PICTOR_DIAGNOSTICS = false`.

The stub emits real progress below 100, rejects with a typed `VideoExportFailed`
whose cause is deliberately hostile —

```
/data/user/0/dev.pictor.example/cache/pictor-gate-x.mp4: MediaCodec.CodecException
at android.media.MediaCodec.native_dequeueOutputBuffer(Native Method)
```

— produces no result, and hands the retry straight to the production exporter.

| check | result |
| --- | --- |
| phases | `preparing → exporting (37%) → failed` |
| copy on screen | `Something went wrong while exporting. Try again.` |
| path, uri, stack, exception text | **none of it reaches the screen** |
| progress | peaked at 37%; never 100 |
| result on failure | none held, none released, `live: 0` |
| native counters during the stub | untouched — the gate was never even constructed |
| after settlement | screen unchanged six seconds later |
| Retry, on the production exporter | `exporting → completed`, `result=temporary` |
| Done | released; cache directory empty |
| ledgers | runs 3 = 3 succeeded, released 3, `unattributed: 0`, temp reconciles |

### Ten success/dismiss cycles

Enough to tell warm-up from retention, reported per cycle rather than against a
fixed threshold.

| cycle | native kB | java kB | cache |
| --- | --- | --- | --- |
| baseline | 68 016 | — | 0 |
| 1 | 69 068 | — | 0 |
| 2 | 69 124 | — | 0 |
| 3 | 68 432 | — | 0 |
| 4 | 68 476 | — | 0 |
| 5 | 68 996 | — | 0 |
| 6 | 69 068 | — | 0 |
| 7 | 70 384 | — | 0 |
| 8 | 69 216 | 32 184 | 0 |
| 9 | 68 844 | 13 448 | 0 |
| 10 | 70 316 | 12 548 | 0 |

Native settles into a band around 68–70 MB and **goes down as well as up** —
cycles 3 and 4 sit below cycle 1, and 9 below 8. That is a plateau with about
±1 MB of allocator noise, not accumulation; a retention leak over ten identical
cycles would be monotone. Java is a GC sawtooth that ends *below* where it
started. The cache directory was empty after every dismiss.

## Where the editor stands

**What it can do now.** Pick clips, trim, reorder, split, duplicate, delete, set
per-clip speed with pitch preserved, scrub and play with a composed preview, undo
and redo — and export the timeline to a temporary file with visible progress, a
working cancel, retry after any outcome, and a result whose ownership is stated
in its type.

**What is product-incomplete.** Export produces a file the user cannot yet do
anything with: there is no sharing, no gallery or MediaStore save, no file
destination in the UI, no preview of the result, and no background export — so
the flow ends at "Export complete" and a Done button. Audio and text tools are
disabled placeholders. Crop, rotate and straighten are image-side only. The
accessibility milestone (M4.3) is open, and the watchdog threshold is Pixel 7
evidence awaiting a second device.

## V3.7 — Save to device

`MediaStore.Video`, `Movies/Pictor`, `video/mp4`. Insert pending, stream,
verify, publish. No sharing, no preview, no file destination in the UI.

### No legacy branch, and that is a decision

`IS_PENDING` and `RELATIVE_PATH` arrived in API 29; this module's `minSdk` is 29,
checked in `build.gradle` rather than assumed. The pre-scoped-storage path is
unreachable on every supported device, so it is **rejected rather than written**.
An untestable branch guarding a version nobody runs is a liability, and lowering
`minSdk` to make it reachable would mean changing the module's support claim to
justify code. `minSdk` was not touched.

### Measured, Pixel 7, isolated session

| gate | result |
| --- | --- |
| save a two-clip export | `Movies/Pictor/Pictor-20260907-024831.mp4`, `video/mp4`, 1920×1080, **duration 16 000 ms**, 3 581 885 bytes, `is_pending=0` |
| appears in the video collection | queryable by an outside reader — the same table a gallery reads |
| triple-tap Save | **one** row; the button is replaced by Cancel after the first press, so a second tap cannot reach it |
| cancel mid-copy | returned to offering Save; **no pending row left** |
| temporary during saving | held at every save phase (`live=[pictor-gate-final-…]`) |
| Done after saving | temporary released; **the published row untouched** |
| Retry save after a failure | runs again without re-exporting |
| after a cold start | the saved item still reports 3 581 885 bytes and 16 000 ms |
| the two pre-existing published rows in `Movies/` | untouched by every sweep |

Release is proven by the native ledger rather than by a directory listing: across
consecutive exports `created/released/live` moved 6/5/1 → 10/9/1, so `live`
stayed at exactly one. A temporary that was not released would make it grow.

### Three defects the device gates found

**The hook never forwarded the saver.** `useExportSession` built the session
without `options.saver`, so `save()` hit a guard and returned — the button did
nothing at all: no state change, no error, nothing in a log. Pinned by a source
test, because the defect was an option quietly not passed.

**The sweep could not see the rows it existed to collect.** From API 30 a plain
query excludes pending items, so `IS_PENDING = 1` matched nothing — including
this app's own. The sweep reported success having found nothing while two real
stale rows sat there. With `QUERY_ARG_MATCH_PENDING` it found and removed both,
then removed exactly one more after a fresh kill mid-copy, and left all seven
published rows alone.

**`run-as` does not work on a release build.** Every `cache: 0` reported in the
Slice 4 and Slice 5 evidence came from `adb shell run-as … ls cache`, which fails
with *package not debuggable* — and `2>/dev/null` hid it, so the count was zero
because the listing was empty, not because the directory was. **Those particular
lines proved nothing.** The conclusions they accompanied still hold, on the
native ledgers: `tempFiles created = released + live`, `liveTemporaries` empty at
the end of the Slice 4 pass, and `live` pinned at one across the Slice 5 cycles.
The correction is to the evidence, not to the behaviour.

### A trap, twice now

`uiautomator dump` returns a stale hierarchy when the screen is changing, and it
has now produced two false readings — a cancelled export "completing" in Slice 5,
and a fresh launch showing a previous session's saved sheet here. The session's
own transition log is the record; the dump is a convenience.

### The sweep predicate, pinned

The sweep deletes files, so each condition is restated against the row rather
than left to the query — a query argument is easy to get wrong, and the cost of
being wrong is removing something of the user's. Four conditions, all required:
still pending, owned by this package, relative path **exactly** `Movies/Pictor/`
(not a prefix — `Movies/PictorOther/` starts with the same characters), and a
display name matching the pattern this code writes. It now also reports
`skipped`, because a sweep that only counts what it removed cannot be told from
one that matches everything it is shown.

Measured with a foreign file in **the same folder under the same name
convention** — `Movies/Pictor/Pictor-20260101-000000.mp4`, owned by
`com.android.shell`:

| run | result |
| --- | --- |
| sweep with only the foreign row present | `swept 0, inspected 0` — it survives |
| sweep with one of ours pending alongside it | `swept 1, inspected 1` — ours goes, **the foreign row survives** |
| all seven published rows | untouched by both |

One limit, stated rather than glossed. A foreign **pending** row could not be
created: `adb shell content insert` into MediaStore is silently refused, and the
platform hides other apps' pending items from this app's query in the first
place — which is why `inspected` was 1 and not 2. So the owner and filename
conditions were not exercised by a foreign pending row on device; they are
asserted in source instead, and the reachable case (a foreign *published* row
with our folder and our name) was proven untouched.

## V3.8 — Share

`ACTION_SEND` with a chooser, `video/mp4`, and the durable `content:` uri. Offered
only after a save has succeeded, because before one there is nothing shareable:
the export's temporary is app-private, a receiver could not open it, and handing
one out is the mistake `FileUriExposedException` exists to catch. The boundary
refuses any non-`content:` uri rather than attempting it.

The uri travels as `ClipData` as well as an extra. The grant follows the clip
data, and a chooser that rebuilds the intent for the selected target can drop an
extra-only uri — producing a receiver handed something it cannot open.

### Measured, Pixel 7, isolated session

The intent, as built:

```json
{ "action": "android.intent.action.SEND",
  "type": "video/mp4",
  "uri": "content://media/external_primary/video/media/1000114090",
  "hasClipData": true,
  "clipUri": "content://media/external_primary/video/media/1000114090",
  "grantsRead": true, "grantsWrite": false, "targets": 14 }
```

The grant that actually landed, from the platform's own permission ledger rather
than a claim of ours:

```
UriPermission{content://media/external_primary/video/media/1000114090 [user 0]}
  sourcePkg=…providers.media.module  targetPkg=com.android.intentresolver
  mode=0x1  owned=0x1  global=0x0
```

`mode=0x1` is `FLAG_GRANT_READ_URI_PERMISSION` alone; write would be `0x2`. The
receiver can read the video and cannot write to it — checked through the ledger
instead of by building a second app, which would have proved the same thing
about a receiver nobody ships.

| gate | result |
| --- | --- |
| cancel the chooser with Back | returns to the saved screen, name and Share intact |
| share three times | the **same** uri each time; row count unchanged at 7 |
| MediaStore rows | no insert, no copy, no rename, nothing released |
| backgrounding for the chooser | no export cancelled, project unchanged |
| cold start afterwards | the item still reports 3 581 885 bytes, 16 000 ms, `video/mp4`, `is_pending=0` |

Backgrounding is safe here by construction rather than by luck: the `AppState`
cancel is registered only while an export is running, and by the time Share
exists the export has completed.

Direct Instagram targeting, captions, deep links, preview playback, background
export and M4.3 remain out of scope.

## M4.3 — the accessible list, scale and structure

### Scale, in Node

34 tests across 2, 20 and 100 clips. Traversal order is timeline order at every
size and after a reorder; every row numbers against the real total; a long source
label and a 3599.9-second duration pass through unshortened. Each operation is
one command and one undo, walked to its limits — an end edge steps to the 100 ms
minimum in four commands and returns `null` there; a start edge steps to zero and
back; the end edge stops at the media rather than past it. Deleting the first,
middle and last of twenty always plans focus onto a clip that still exists after
the command. Reordering walks a clip to either end, refuses beyond, leaves the
others' relative order intact, and keeps focus on identity rather than index.

Three properties are read from the source, because they are about what the file
does *not* contain: no trim or reorder arithmetic, exactly one `props.onAction`
call site, and no `hitSlop` — the floor is on the control itself, since a slop is
invisible to the accessibility tree and would make a node report a smaller target
than a finger has.

### The tree, on device

Diagnostics off, so `uiautomator` can settle. Two clips, list open:

```
17 Close clip list          Button   109x44 dp
18 Clips, in timeline order ScrollView
19 Clip 1 of 2, 10 seconds  Button   366x44
20 Move earlier             Button   104x44
21 Move later               Button    92x44
22 Trim                     Button    54x44
23 Delete clip              Button    92x44
24 Clip 2 of 2, 6 seconds   Button   366x44
25..28  (the same four controls)
```

Rows in timeline order, one per clip, every interactive target at or above 44 dp,
labels carrying position, count and duration. No duplicate stops: the filmstrip
images, inner groups and the painted handles all report `focusable=false`.

### Measured failure: the modal does not trap focus

**The editor behind the list stays traversable.** All sixteen of its controls —
Close, Next, Play, Undo, Redo, Add media, both utility rows, the whole rail —
remain focusable while the list is open, so a screen reader walks straight out of
the back of the modal.

`importantForAccessibility="no-hide-descendants"` is not being honoured. Tried
three ways, each rebuilt and re-dumped:

1. forwarded through `VideoEditorShell` to its root `View` — no effect;
2. on a plain wrapper `View` around the shell, with `accessibilityElementsHidden`
   as well — no effect;
3. **set unconditionally** on that wrapper, as a control, so that "the condition
   never became true" is ruled out — still no effect.

The third is what makes this a platform finding rather than a wiring mistake: a
`View` whose prop says hide-all-descendants has every descendant in the tree.
Reported rather than worked around, because the alternatives are not free —
unmounting the editor while the list is open would release the playback surface
and rebuild it on every close, and that is an interaction change rather than a
fix.

### Not yet run

The TalkBack workflow. Nothing in this section was produced with a screen reader
running: what is verified here is **node and action existence**, not focus
traversal, action execution through TalkBack, or announcement events. Device
settings were recorded before any of it and are byte-identical afterwards —
TalkBack was off before and was never enabled.

Font scale, orientation and the 100-row opening latency are also unmeasured.

### The trap, corrected: a real window

`Modal` replaced the sibling overlay. The editor stays mounted — it simply stops
being reachable, because the platform excludes what is behind an active window.

| gate | result |
| --- | --- |
| editor tree, modal closed | 16 focusable nodes: Close, Next, Play, Undo, Redo, the canvas clip, Add media, both utility rows, the rail |
| modal open | **12 nodes, all of them the list** — not one editor control |
| Back | closes it; the editor's 16 nodes return |
| four open/close cycles | one `Close clip list` node, one `Clip 1 of 2` row — no duplication, one modal |
| playback surface | `SurfaceView[…](BLAST)#246419 parentId=246418`, **byte-identical before and after** — the player was never recreated |

Focus is coordinated rather than timed. A request lands nowhere before layout
and fails silently when it does, so the window's `onShow` and the target row's
`onLayout` are combined and focus fires once, in whichever order they arrive.
`createModalFocusCoordinator` is pure: seventeen tests over closing while still
opening, a stale layout after reopening on a new target, a selection
disappearing under a pending request, and unmounting mid-animation. No timeout
appears in the file, and a source test asserts that.

Back and the Close button share one guarded path; a row below the fold is
scrolled to before it is focused, because focusing an invisible row leaves a
magnification user reading an empty screen.

`VideoEditorShell.importantForAccessibility` is removed. A prop that reads as a
focus trap and is not one is worse than its absence; the three failed attempts
are recorded above as Android evidence.

Font scale, orientation, 100-row opening latency and the TalkBack workflow
remain unrun.

### Blocked: the editor does not survive 100 clips

The latency gate could not run at its stated size. Seeding 100 clips kills the
app before the list is ever opened:

```
W/ActivityTaskManager: Force removing ActivityRecord{… dev.pictor.example/.MainActivity}:
                       app died, no saved state
```

Bisected by adding two clips at a time and checking the window after each:
**24 clips survives** at a 70 440 kB native heap; the run at 100 died during
seeding. The death is in the *canvas*, not the list — it happens while the
timeline is on screen and before the modal exists.

The mechanism is visible in `VideoCenteredTimeline`: the off-screen cull is
guarded by `!animated`, and `animated` is true whenever a `playheadValue` shared
value is supplied — which the editor always does. So every clip mounts a
thumbnail strip regardless of the viewport, and the comment on that branch
already says as much ("Only possible when React knows the scroll"). At two clips
that is invisible; at a hundred it is fatal.

This is a **pre-existing timeline defect surfaced by an accessibility gate**, not
a regression from the list — nothing in `VideoClipList` had run when it died.
Recorded rather than fixed here, because culling the animated path means deciding
what a filmstrip does while the track is being scrolled on the UI thread, and
that is a timeline change rather than an accessibility one.

### Not measured, and why

- **Open-to-focus latency, first/middle/last, cold and warm.** Blocked above at
  100 clips; the attempt at 24 also failed to produce timings, because the
  instrumented run died before the modal opened and the rail's control positions
  had shifted under the extra harness buttons. No numbers are claimed.
- **Recycled-row focus, intermediate-row announcements during a scroll to clip
  100, heap plateau across cycles, and late focus after closing during a
  programmatic scroll.** The last of these is covered by
  `createModalFocusCoordinator`'s unit tests — closing cancels a pending request
  and a stale layout cannot deliver — but not on a device.
- **The TalkBack workflow.** Not run. TalkBack was never enabled; device
  settings were recorded before any of this work and are byte-identical after.

Wording quality, speech clarity, cadence and announcement fatigue remain human
judgments and are untouched by any of the above.

## Timeline performance — filmstrip windowing

Geometry for all clips, filmstrips for few. The rule is `clipWindow`, tested on
its own; the component supplies extents and takes the answer back, and repeats
none of the boundary logic.

### The gate that motivated it

| | before | after |
| --- | --- | --- |
| seed 100 clips | **app died**, no saved state | survives |
| native heap after seeding | — | 64 188 kB (from 37 116 kB idle) |
| accessibility node | — | `Clip 1 of 100` |

Six full traversals — end, start, middle, repeatedly, scrubbing by hand:

| traversal | native kB | java kB |
| --- | --- | --- |
| start | 64 504 | 20 376 |
| 1 | 100 228 | 27 508 |
| 2 | 110 984 | 28 088 |
| 3 | 117 376 | 50 260 |
| 4 | 120 204 | 45 392 |
| 5 | **114 900** | 27 692 |
| 6 | 113 504 | 48 132 |

It climbs to ~120 MB as the thumbnail cache fills and then comes back down —
traversals 5 and 6 sit below 4. A plateau with allocator noise, not
accumulation; a leak over six identical traversals would be monotone. Java is a
GC sawtooth.

The cache bound is independent of the window and by design: the policy takes an
explicit `capacity` and evicts LRU (`while (entries.size > capacity)`), so
re-entry reuses frames without the cache being what grows.

### The wiring, gated in source

- `sameWindow` is evaluated **before** `runOnJS`, on the UI runtime — a callback
  that receives every scroll position and discards duplicates is still per-frame
  bridge traffic.
- Exactly one `runOnJS` in the file, and it publishes the window, not a scroll
  position.
- No dispatch anywhere in the reaction.
- No second visibility calculation: the component contains none of the boundary
  arithmetic, and calls `clipWindow` for both the animated and the synchronous
  path.
- A filmstrip mounts only for a tiled clip; a clip outside the budget draws a
  deliberate placeholder in the clip colour rather than accidental transparency.
- The bound is documented where the constant is: **budget plus active pins**.

Late thumbnail completions were already rejected — `useThumbnails` aborts its
controller and clears a `live` flag on unmount, and checks both after every
await, so a retired strip cannot resurrect itself.

### Not yet measured

Mounted-strip, active-decode and cache-entry counters; the frame-time comparison
against the same-session scrub and trim controls; the low-zoom
`budgetExceeded` case on device; clip-100 selection from the list; and the
functional pass over playback, scrub, both trims, pinch, reorder and Undo/Redo.
What is proven here is that 100 clips survive and the heap plateaus.

### Counters, and what they separated

Two defects in the instrument, found by running it:

**The evaluation counter read zero after six full traversals.** A worklet that
writes to a captured plain object writes to the UI runtime's *own copy*; the
increments never reach JavaScript. It is a shared value now, carried across with
the publication — the only crossing there is.

**`strips` went negative.** Resetting the counters between traversals zeroed a
*level* while strips were still mounted, so the next unmount decremented from
zero. `resetTimelineCounters` now clears totals and peaks but leaves live levels
alone, and restarts each peak at what is live rather than at zero.

### Run 1 — publications track window changes, not frames

100 clips, six traversals of first→last→middle, scrubbing by hand:

| traversal | evaluations (cumulative) | publications | strips | tiles | decodes | late |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 165 | 22 | 4 / peak 5 | 5 / 5 | 0 / 2 | 0 |
| 2 | 333 | 28 | 4 / 5 | 4 / 5 | 0 / 2 | 0 |
| 3 | 491 | 28 | 4 / 5 | 5 / 5 | 0 / 2 | 0 |
| 4 | 664 | 29 | 4 / 5 | 4 / 5 | 0 / 1 | 0 |
| 5 | 831 | 28 | 4 / 5 | 5 / 5 | 0 / 1 | 0 |
| 6 | 999 | 27 | 3 / 5 | 4 / 5 | 0 / 2 | 0 |

About **165 evaluations per traversal against 28 publications** — roughly six to
one, and the ratio holds. The bridge sees the window change, not the scroll.

**The resources are bounded and flat.** Mounted strips peak at 5, tiles at 5 and
active decodes at 2, and those numbers do not move across six traversals of a
hundred-clip project. That is what this slice set out to do, and it is done.

### Run 2 — the heap does *not* plateau, and it is not the filmstrips

| traversal | native kB |
| --- | --- |
| seeded | 79 396 |
| 1 | 99 444 |
| 2 | 117 984 |
| 3 | 118 820 |
| 4 | 124 748 |
| 5 | 134 524 |
| 6 | 136 548 |

Monotone: **+57 MB over six traversals** while mounted strips, tiles and decodes
stay flat. An earlier run without counters came back down to ~114 MB, so it is
not perfectly reproducible, but this one does not plateau.

It is **not** the filmstrip mounting, which is the thing this slice bounded and
which the counters show bounded. The thumbnail cache cannot account for it
either: `DEFAULT_CAPACITY` is 240 entries of base64 JPEG, a few megabytes at
most. So the growth is somewhere else — and naming it would be a guess, which is
why it is recorded rather than explained.

**Run 2 therefore fails its stated requirement.** Runs 3 through 7 — low-zoom
`budgetExceeded`, fast-seek reversal for blank frames, clip-100 selection, the
functional pass, and the interleaved frame-timing comparison — were not
attempted, because a plateau requirement that fails should be understood before
more evidence is piled on top of it.

### Attribution: the growth is not the filmstrips

Same 100-clip project, same traversal sequence, same process, same settling
intervals. Diagnostics collection was **off** for all of it, which rules out the
counters as the cause.

**Config 0, full production path.** The first thing this showed is that the
earlier "+57 MB monotone" was measured without settling:

| | pss | java | native | graphics | egl | ashmem | unknown |
| --- | --- | --- | --- | --- | --- | --- | --- |
| baseline | 292 603 | 34 348 | 76 924 | 79 380 | 59 160 | 108 | 25 878 |
| traversal 1 | 409 666 | 61 068 | 116 524 | 107 272 | 86 736 | 300 | 40 594 |
| traversal 2 | 392 904 | 30 432 | 116 444 | **118 540** | **95 928** | 538 | 44 922 |
| traversal 6 | 435 921 | 49 048 | 135 656 | **118 540** | **95 928** | 1 514 | 47 822 |
| +30 s idle | 388 271 | 17 796 | **118 988** | 118 540 | 95 928 | 1 514 | 47 830 |

Graphics, GL and EGL are **completely flat from traversal 2 onwards** — decoded
textures are bounded. Native heap falls from 135.7 MB to 119.0 MB once idle, so
most of what looked monotone was allocator high-water during activity.

**But a second identical cycle adds a comparable amount**, which is what
distinguishes high-water from retention:

| config | cycle 1 settled | cycle 2 settled | delta |
| --- | --- | --- | --- |
| 0 — full path | 118 988 | 139 608 | **+20.6 MB** |
| 2 — strips mounted, no thumbnail requests | 124 500 | 136 472 | **+12.0 MB** |
| 1 — geometry only, no filmstrip component | 88 628 | 108 096 | **+19.5 MB** |

**The growth survives removing the filmstrips entirely.** With nothing on screen
but clip rectangles, the second cycle still adds 19.5 MB — more than the full
path's own 12 MB in config 2. Filmstrips account for a *one-time* ~28 MB
difference in absolute level (config 0 at 139.6 MB against config 1 at 108.1 MB)
and for none of the per-cycle growth.

Graphics and EGL are identical in all three configurations — 118.5 MB and
95.9 MB — so they are the preview surface, not the timeline.

### The retaining category, and what it is not

**Native Heap (Hermes) and Unknown**, in the scroll and render path. Not the
thumbnail cache: the growth is unchanged with no requests issued at all. Not
decoded images or textures: graphics, GL and EGL plateau at traversal 2 and stay
there across every configuration and both cycles. Not the diagnostics: they were
off.

Repeat-cycle behaviour is retention rather than high-water — each identical cycle
adds 12–20 MB and idling recovers only part of it.

**This is a pre-existing defect in the scroll path, not something the windowing
slice introduced or can fix**, and the windowing slice's own claim survives it:
mounted strips, tiles and active decodes stay at 5, 5 and 2 across six
traversals of a hundred clips.

Per the stopping rule, the remaining gates are not resumed. Neither condition is
met: memory does not plateau across repeated cycles, and the retention is
attributed but not fixed.

### Bisect: the growth begins at `useAnimatedStyle`

A clean room — 100 clip rectangles, nothing else on screen, no filmstrips,
thumbnails, cache, modal or editor. One process for the whole series, so the
absolute levels carry forward and **the per-configuration delta is the
measurement**. Traversal is programmatic (`withTiming` over the full range and
back), so every configuration receives identical input rather than identical
swipes.

Six mount → traverse → unmount cycles per configuration, settled 30 s:

| configuration | native before | after 6, settled | delta |
| --- | --- | --- | --- |
| 1 — plain `View`, static position | 18 132 | 20 340 | +2.2 MB |
| 2 — one parent `Animated.View`, plain children | 20 344 | 20 488 | **+0.2 MB** |
| 3 — per-clip `Animated.View`, static style, no hook | 24 140 | 25 988 | +1.8 MB |
| 4 — per-clip `useAnimatedStyle` reading **nothing** | 25 776 | 46 128 | **+20.3 MB** |
| 5 — `useAnimatedStyle` reading the scroll value | 45 332 | 91 332 | **+46.0 MB** |
| 6 — two shared values | 91 276 | 102 456 | +11.2 MB |

**Configuration 4 is the first that introduces repeat-cycle growth** — an order
of magnitude above 1 through 3, from a hook that reads no shared value at all.
Reading one roughly doubles it again in configuration 5, so subscription
ownership adds on top of registration rather than being the cause.

Per-clip `Animated.View` alone is *not* it: configuration 3 sits with 1 and 2.
That rules out native view and shadow-node lifecycle.

Graphics is flat at 52 676 kB through every configuration and every cycle, which
is the control working.

### The lifecycle counters reconcile exactly

```
config 6, cumulative: mounts 4200  unmounts 4200  live 0  livePeak 100
                      hooks  1800  hooksLive 0    hooksLivePeak 100
```

Every component and every hook this code creates is disposed. So this is **not
our cleanup defect** — which, by the stated rule, points at Reanimated or Hermes
retaining disposed worklets or mapper structures.

### Answer

**First configuration with repeat-cycle growth: 4 — per-clip `useAnimatedStyle`.
Its live lifecycle counts reconcile.**

The mechanism is worklet/mapper *registration*, not subscription and not view
lifecycle, and the remedy shape the brief anticipates — one parent animated
translation with static clip placement beneath it — is exactly configuration 2,
the one that grew by 0.2 MB.

Stopping here for authorisation, as instructed.

## The O(1) architecture is expressible — design, before any rendering changes

### What is per-clip today

`PlacedClip` calls three animated hooks, and hooks cannot be conditional, so
every clip pays for all three whether or not it is the one being trimmed:

| hook | what it does | who actually needs it |
| --- | --- | --- |
| `bodyStyle` | width delta and shift | the dragged clip, and the clips after it |
| `stripStyle` | filmstrip translation | the dragged clip only |
| `badgeProps` | live duration text | the selected clip only |

That is **3N + O(1)** animated styles. Configuration 4 measured what the first
of those costs: 20.3 MB per six cycles from a hook reading nothing at all.

### Why one grouped transform suffices

`trimShift` has exactly three cases, and this is what makes the refactor
possible rather than merely desirable:

```
index === trim.index  →  edge === 'start' ? deltaPx : 0
index  <  trim.index  →  0
index  >  trim.index  →  edge === 'end'   ? deltaPx : 0
```

Every clip *before* the dragged one is static. Every clip *after* it shares one
identical value. Only the dragged clip differs. So the ripple is not N distinct
animations — it is one number applied to a contiguous suffix, which is a group.

`trimWidthDelta` is likewise non-zero only for the dragged clip, so every other
clip can take a static width.

### The structure

Split `PlacedClip` into two components, so the hooks live where they are needed
rather than being made conditional:

- **`StaticClip`** — no animated hooks at all. Rendered for every clip that is
  not the active one, which in the ordinary case is *all* of them: with no trim
  in flight, the timeline has **zero** per-clip animated styles.
- **`ActiveClip`** — the current `PlacedClip`, rendered once.
- **A follower group** — one `Animated.View` wrapping the suffix after the
  dragged clip, carrying the single shared `trimShift` translation.

Constant count, independent of 2, 100 or 500 clips:

| | count |
| --- | --- |
| track translation | 1 |
| follower group | 1 |
| active body, strip, badge | 3 |
| two handles | 2 |
| **total** | **7** |

Paint order is unaffected: clips are absolutely positioned, so the active clip
can be rendered last and still land where it does now, which is how it stays
raised above its neighbours.

**Nothing requires per-clip animation.** The brief's stop-and-report branch does
not apply.

### Not started, and why

Production rendering is unchanged. The brief requires the regression evidence —
idle, selected, playback, scrub, both edges mid-drag, reversal, clamps, pinch,
and the clips before and after the active one, for first, middle and last clips —
to be frozen *before* the rendering changes, and that freeze is a device session
of its own. Beginning the refactor without it would mean changing pixels with
nothing to compare against.

## The reveal: selecting a clip did not move the canvas

Found while collecting the pixel freeze. Clip 3 was selected through the
accessible list, the trim injector accepted a draft against index 2, and the
drafted pixels were **identical** to the un-drafted ones. The reason was not the
harness: the only clip node on screen was clip 1.

`onClipAction`'s `select` branch moved the store's playhead and nothing else.
The centred timeline is scrolled from the animated clock, so a store write never
reaches it, and the player was never told either. The selection landed, and the
thing selected stayed off screen — for a screen-reader user, a selection they
cannot then look at.

### One operation, three writes

`createRevealCoordinator` composes the seek that was missing. It computes no
times: the caller supplies the clip's start from `layout()` and the clamp is
`clampMicros` against the project's own duration, so there is still exactly one
source of placement arithmetic. What it owns is ordering — one clamp, one epoch,
three writes, and a rule for which player samples may be believed afterwards.

Every reveal takes an epoch. While one is pending the player's samples are
filtered rather than trusted, because for a few hundred milliseconds after a seek
the player is still answering from where it was, and feeding those to the clock
drags the picture back to the previous clip after the reveal has landed. A newer
reveal supersedes an older one by taking a higher epoch, which is what makes a
rapid sequence of selections finish on the last one.

The coordinator is given no `play` and no `pause`, so it cannot change the
transport state. It issues no commands, so it cannot write history.

### Device evidence

Pixel 7, isolated diagnostics session, four bundled fixture clips
(A 10 s, B 6 s, A 10 s, B 6 s; 32 s total). Selection through the accessible clip
list, read from the diagnostics overlay:

| selected | store `head` | player seek | window | expected start |
| --- | --- | --- | --- | --- |
| clip 2 | 10000 ms | `g10000 → w1@0ms` | 1/4 | 10 s |
| clip 3 (middle) | 16000 ms | `g16000 → w2@0ms` | 2/4 | 16 s |
| clip 4 (last) | 26000 ms | `g26000 → w3@0ms` | 3/4 | 26 s |

The canvas moved with them: the timeline band differs from the deselected
baseline by 139 083 of 270 000 pixels for the middle selection, and in each
capture the selected clip is drawn inside the viewport with the playhead exactly
at its leading edge and its filmstrip tiles rendered rather than a placeholder.

**The preview shows the clip's own first source frame**, not merely the right
geometry. Clips 1 and 3 are source A and clips 2 and 4 are source B, each at
`sourceIn` 0, and the preview crops agree with that split — 97.2 % of pixels
differ between an A selection and a B selection, while two selections of the same
source differ by 1.2 %, all of it the diagnostics counters overlaying the stage.

**Rapid A→C→B finishes on the last.** Three list rows tapped in one shell
command, then closed: `head 16000ms`, `g16000 → w2@0ms`, and the timeline band
came back **pixel-identical** to the unhurried clip-3 selection — 0 of 270 000.

**Playing state is preserved.** Playing at `head 17519ms`, clip 4 selected and
the list closed immediately afterwards: `g26000 → w3@0ms`, `state 3 play`, and
`head` at 27852 ms then 30912 ms across two samples. It kept playing, and the
clock never regressed toward the pre-seek position — the epoch filter holding
under live sampling, which is the case it exists for.

### The deadline, after the fact

The first version gave up after eight rejected samples, which is a poll rate in
disguise: the same failed seek would have been waited out for 800 ms at 10 Hz
and 133 ms at 60 Hz. What a person experiences is the second the picture stopped
moving, so the limit is now elapsed time on an injected monotonic clock —
`performance.now` where the runtime has it — and `REVEAL_DEADLINE_MS` is 3000.

That number is honestly a lower bound doubled, not a measured worst case.
`RECOVERY_GRACE_MS` is 1500 and `media3-mapping.md` records that window as **too
short for a seek**, with post-seek convergence left unresolved; nobody has yet
timed a Media3 seek to convergence on this hardware. Unlike `STALL_GRACE_MS`,
which is 3.4× a measured 2046 ms, this multiple buys margin rather than proving
sufficiency.

At the deadline the store and clock resynchronise to the player's latest
observed position and a `revealTimeouts` event is counted. The expiring sample
is **not** returned through the ordinary path: a snap-back and an arrival are
different events, and letting the second wear the first's clothes is what would
make every future investigation see convergence.

Convergence became asymmetric at the same time. Behind the target is the
pre-seek position and is always rejected; ahead of it is a player that arrived
and kept going, so the forward half of the window grows with elapsed time at the
playback rate. A symmetric window would have failed the case the epoch exists
for — a reveal *backwards* leaves the stale samples far ahead of the target, and
"close enough either side" would have believed them at once.

Re-measured on device. Middle selection unchanged: `head 16000ms`,
`g16000 → w2@0ms`, `win 2/4`. The overshoot case is the one the new rule decides:
revealing clip 4 during playback gave `head 26159ms` at the first sample —
159 000 µs past the target, beyond the 100 000 µs positional tolerance, and
recognised as arrival rather than rejected. It then read 31208 ms with
`win 3/4 @5218ms` and `state 3 play` throughout: still playing, still monotonic,
never snapping back toward the pre-seek position.

### Not covered

Focus restoration was not re-verified under TalkBack in this gate. Scripted
double-tap activation proved unreliable and twice opened the system photo picker
over the user's own media; that was stopped rather than retried. The behaviour is
unchanged by this slice — the reveal touches only the playhead, and modal focus
is `createModalFocusCoordinator`, which this change does not go near.

Reorder and delete under a pending reveal are covered by unit tests rather than
on device: the coordinator re-resolves against clip **identity**, so a clip that
moved is followed to its new start and a clip that was deleted takes its pending
epoch with it, and neither seeks a stale index.


## The duration badge kept a cleared draft's number

Found by the pixel freeze, which is what it was built for. Two acquisitions of
the same state differed by exactly 468 pixels while every number the
presentation had been handed was identical.

The differing region was 86 x 22 px at screen x 589..674, y 1735..1756 — a text
label inside the clip body. It read `0:10.000` in one capture and `0:00.001` in
the other. `0:00.001` is `MIN_CLIP_MICROS`, the length a clamped end-trim
produces.

### Two wrong answers on the way

It looked like a zoom problem, because the case that failed was `zoomIn` and it
failed on both the first and the middle clip at an identical 468. It is not:
`zoomIn` standalone reproduces exactly, and `zoomIn` **after** `clampMinimum`
fails. The same 468 reproduces at 40 px/s with no zoom involved.

It then looked like the filmstrip or its cache. Also no: `strips` is 0 at that
zoom, so no filmstrip is mounted, and `cacheEntries`, `cacheHits` and
`cacheEvictions` are 0 throughout.

### The actual path

```ts
const badgeProps = useAnimatedProps(() => {
  if (!trim || !trim.value.active || trim.value.clipId !== clipId) return {}
  return { text: formatMicrosWorklet(trim.value.durationUs) } as never
})
```

**Clearing the draft worked.** `clearTrimDraft` set `active` to false, the
shared value changed, and the worklet re-ran — all three were checked first and
all three were fine. The failure is narrower than "something survived the
clear": the inactive branch **failed to overwrite the native text**. `{}` means
"update no props", not "revert", so the `TextInput` kept the last text it had
been given, and `defaultValue` applies only at mount. Nothing persisted through
the clear; nothing was ever written after it.

That distinction matters for where to look next time. A value that survives a
reset is a state-management bug. A view that is never told the new value is a
rendering bug, and only a comparison of pixels against the numbers can see it —
the numbers were correct throughout.

`badgeText` returns the committed text instead of nothing. Both branches format
through `formatMicrosWorklet`, so a drafted length and a committed one cannot
disagree about spelling, and the committed value is an argument rather than a
capture — `placement.clip` is a new object whenever the project changes, so the
worklet is rebuilt on commit, undo, redo and selection change without any of
them being special-cased.

The early-out moved from "no draft is active" to "this clip has no badge".
Returning text unconditionally would have made every mounted clip format a
string on every frame of a drag; only the selected clip renders a badge, so only
it formats one. No store dispatch, no new mapper, nothing proportional to clip
count.

### Device gate

Pixel 7, isolated fixtures. Committed, drafted to the clamp, cleared, and the
cleared crop compared against a freshly committed capture at delta 0 — for
first, middle and last, each unzoomed and zoomed, because the first diagnosis
blamed zoom and the gate should keep saying that it does not matter.

| clip | zoom | committed | drafted | cleared | draft visible | cleared vs committed | cleared vs fresh |
| --- | --- | --- | --- | --- | --- | --- | --- |
| first | 40 | 0:10.000 | 0:00.001 | 0:10.000 | 15400 | 0 | 0 |
| first | 96 | 0:10.000 | 0:05.833 | 0:10.000 | 959 | 0 | 0 |
| middle | 40 | 0:10.000 | 0:00.001 | 0:10.000 | 15400 | 0 | 0 |
| middle | 96 | 0:10.000 | 0:05.833 | 0:10.000 | 959 | 0 | 0 |
| last | 40 | 0:06.000 | 0:00.001 | 0:06.000 | 15400 | 0 | 0 |
| last | 96 | 0:06.000 | 0:01.833 | 0:06.000 | 739 | 0 | 0 |

The last clip reads its own `0:06.000` rather than the first clip's `0:10.000`
after the same cycle, which is the cross-clip requirement on the device rather
than only in a unit test. At 96 px/s a -400 px delta is only -4.167 s, so those
drafts do not reach the minimum clamp — a smaller difference, and still a
visible one.

### Consequence for the freeze

Every pixel reference captured before this fix is discarded. A reference
photographed while the badge was stale would encode the defect as the expected
picture, and the renderer refactor would then be measured against it. The
arithmetic snapshot is unaffected: its inputs and its expected text never
changed, because the numbers were right the whole time.


## The pixel freeze, completed

110 golden references over two named projects, frozen from the diagnostics-off
rendering path at the revision that fixed the duration badge. Everything
captured before that fix was discarded rather than kept: a reference
photographed while the badge was stale would have encoded the defect as the
expected picture, and the renderer refactor would then have been measured
against it.

### Two projects, kept apart on purpose

`fullSource` — the bundled clips at their full extent, 32 s. It covers idle,
selection, inward trims at both edges, both clamps, zoom in and out, and two
playhead offsets, for first, middle and last. It **cannot** cover outward
trimming: `sourceIn` is already 0 and `sourceOut` is already the media duration,
so every outward delta is refused as out of bounds and `clampSource` collapses
to a zero delta. Those rows are retained and labelled *already at source
boundary* — real states the app draws, and not evidence about a movable
boundary.

`preTrimmed` — the same media taken from the middle of its source, 18 s, with
2 s and 1.5 s of headroom. It supplies what the other cannot: start and end
inward and outward, start reaching exact source zero, end reaching exact media
duration, and a reversal into an outward target.

Every case name carries its project and `boot` asserts the timeline duration
before any capture, so a run cannot photograph one project under the other's
name.

### The two gates, and why both

The arithmetic is recorded beside the pixels — filmstrip width and translation,
badge text, both handle shifts, and the following clip's shift, x and width —
computed by calling the presentation's own exported functions rather than
re-deriving them. That is a reading of the arithmetic, not a second copy of it.

Pixels alone would have shown the badge defect as an unattributable difference.
The arithmetic alone would have said everything was fine, because every number
was correct. Only the two together name it: correct numbers, stale view.

### Acquisition

Each case is placed from its anchor, settled until two consecutive photographs
and two consecutive state readings agree, photographed twice for an exact null
pair, then rebuilt from the same anchor and photographed a third time. The
recorded state is read before and after every photograph, and a case whose
project, duration, selection, playhead, draft, badge, retained window or modal
state moved during acquisition is invalidated rather than retried over its own
files.

Acknowledgements are tagged with a process id and a strictly increasing
sequence, so "the button fired" can never be inferred from a log line that
predates the press — the failure that made a shrunken log window look like a
missing harness.

**55 of 55 cases kept, every comparison exact.** The reversal into an outward
target passes for first, middle and last with identity equal.

### Clean-path equivalence

A reference build with no harness controls and no counters at all, photographed
in the same state as the capture build:

| project | preview | timeline |
| --- | --- | --- |
| fullSource | 0 of 899968 | 0 of 313200 |
| preTrimmed | 0 of 899968 | 0 of 313200 |

The capture build's three extra rail items are outside both comparison regions,
and this is what makes that a measurement rather than an argument.

### Positive controls

One per region per project, because an empty or wrongly-cropped region would
otherwise match everything forever.

| project | region | control | differing |
| --- | --- | --- | --- |
| fullSource | timeline | `s+40` | 26910 |
| fullSource | preview | clip 3 vs clip 4 | 899844 |
| preTrimmed | timeline | `startToZero` | 41487 |
| preTrimmed | preview | clip 3 vs clip 4 | 899871 |

The end-edge candidates were measured and rejected as controls: `endToDuration`
moves 190 pixels and `e+20` moves 198, because these fixtures render as flat
colour so shifting a uniform block changes only its boundary and the badge.
Exact comparison detects those 190 pixels perfectly well — the measurements stay
on the record — but a start-edge draft shifts the body and its filmstrip, which
is what proves the wider crop is live rather than a mostly static region that
happens to match.

### Cold verification, twice

| pass | states | comparisons | mismatches |
| --- | --- | --- | --- |
| 1 | 55 | 110 | 0 |
| 2 | 55 | 110 | 0 |

Each pass cold-starts the process, re-seeds the fixtures and rebuilds every
state from its anchor through the accessible list. Nothing is re-read from the
acquisition run. `tools/pixelfreeze/verify.py` stops at the first disagreement
and regenerates nothing: a reference that disagrees is a finding, and re-shooting
it would erase the finding while keeping the disagreement.


## The O(1) timeline: what the gates said

The refactor is `13eceae`: one animated clip instead of one per clip. `StaticClip`
has no animated hook and reads no shared value, `FollowerGroup` moves every clip
after the dragged one with a single transform, and `ActiveClip` keeps three —
width, filmstrip translation, badge — with one per handle. Seven hook sites in
the file, eight alive at once, none of them per clip.

Partitioned on **selection**, not on the drag. Swapping a static clip for an
animated one at touch-down would mount three hooks and a filmstrip in the frame
the finger lands, which is the most expensive moment to spend anything.

### Pixels

All 110 references exact, twice cold-verified, no reference adjusted.

The freeze earned itself immediately. The first version of the refactor deleted
`ActiveClip`'s body transform on the belief that `trimShift` is zero at the
dragged index. It is not — for a start edge it returns the delta, so the clip's
left edge stays under the finger while the negative width delta puts its right
edge back. `fullSource-first-s+20` disagreed by 17168 pixels, on the third state
the verifier reached. The hook-count test passed throughout, because the
structure was right and only the geometry was wrong: exactly the failure one
gate alone cannot see.

### Resources

| clips | mounted strips / tiles / decodes |
| --- | --- |
| 100 | 3 / 4 / 0 |
| 500 | 3 / 4 / 0 |

Identical. A 4000-second project mounts what a 800-second one does.

### Lifecycle memory

Six real editor mount/unmount cycles over **one immutable project**, provider
mounted throughout, identity verified by object id rather than assumed:

| cycle | store | project | clips | undo | mount gen | native @30 s |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 3 | 4 | 96 | false | 1 | 69 041 |
| 2 | 3 | 4 | 96 | false | 2 | 75 725 |
| 3 | 3 | 4 | 96 | false | 3 | 65 545 |
| 4 | 3 | 4 | 96 | false | 4 | 68 677 |
| 5 | 3 | 4 | 96 | false | 5 | 72 861 |
| 6 | 3 | 4 | 96 | false | 6 | 70 497 |

Native heap +1.5 MB across five cycles with no trend, resources 0/0/0 after
every unmount, one process throughout. **The refactored editor can be mounted
and unmounted repeatedly over a held project without accumulating memory.**

That is the whole claim. It is not "no leak anywhere".

### Steady-state presentation performance

Seeding, mounting, selection and first layout all happen before the counters are
reset, so none of them is counted. Five interleaved rounds of playback, scrub and
both trim edges:

| | frames | janky | p50 | p90 | p95 | p99 | missed vsync |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 4 clips | 1263 | 0.48 % | 7 ms | 10 ms | 11 ms | 13 ms | 2 |
| 24 clips | 1241 | 1.77 % | 7 ms | 12 ms | 12 ms | 18 ms | 5 |

Six times the project costs ×1.0 at the median and ×1.09 at p95. Everything but
p99 at 24 clips sits inside a 16.7 ms budget.

**Presentation performance, not gesture-input performance.** The trim leg drives
the injector rather than a finger, because adb cannot produce a repeatable drag —
`input motionevent` never reaches the gesture handler, and `input swipe` with a
concurrent capture differed in every one of 270 000 pixels between two identical
runs. What it exercises is the render path a drag drives. Real-finger smoothness
is a human confirmation and is still outstanding.

### The blocker, closed

**Timeline scalability: closed at `13eceae0f27890cc3656e9f8a47e788bf67b50cc`**, the
commit that restored `trimShift` at the dragged index after the frozen pixels
caught its removal. Evidence committed at `665d8b7`.

Four gates, and what each one is:

| gate | result | what it establishes |
| --- | --- | --- |
| 110 pixel references | exact, 0 mismatches, cold-verified twice | the refactor changed no pixel of any frozen state |
| hook and resource bounds | 7 sites, 8 live, none per clip; strips/tiles/decodes identical at 100 and 500 | animated cost does not depend on clip count |
| fixed-project lifecycle memory | native +1.5 MB over six real editor lifecycles, identity held, levels to zero | the editor can mount and unmount repeatedly over a held project without accumulating |
| 24-clip steady-state presentation | p50 x1.0, p90 x1.2, p95 x1.09, p99 x1.38 against 4 clips | interaction cost stays in band as the project grows |

Text proceeds because of this, and only because of it. Three things stay open
and are not covered by any of the four:

### Carried forward, not resolved

**Store/project replacement retention.** The same six mounts and unmounts, over a
project *replaced* each cycle instead of held, grow native heap by 12–17 MB —
reproduced three times (+16.7, +12.3, +14.8 MB). Store and project ids advance
in pairs, no commands are dispatched and no history accumulates, and resources
still return to zero. So retention tracks replacement rather than the editor
lifecycle; whether it is the discarded stores, the discarded projects, or
runtime registrations outliving them is **not** established by this measurement.

Mandatory before integration, with a concrete rule for the target app: **own one
long-lived session and store above editor navigation until this is fixed.**

**The empty-project control is unmeasured**, not passed. Its driver never
produced a cycle.

**100 and 500 clips** remain documented scalability limits: per-clip geometry is
still O(N), the tail widens, and 500 clips settle around 539 MB.

## Text 2a — the sheet, on the device

The nine sheet checks were run on the Pixel 7 against the release build, in the
isolated session, on `Reels Editor (empty state)`. `TEXT_GATE` injected two
diagnostics-only faces — one that never resolves until released, one that throws
— because `pending` and `missing` are the two states the sheet exists to refuse,
and neither is reachable from a shipped font that loads.

### The face fixtures are honest ones

The deferred face is registered under its **own declared family**, not the
system family:

```
before release:  catalogRevision 2  storeRevision 2
  system          family=System        status=ready
  gate-deferred   family=GateDeferred  status=pending
  gate-rejecting  family=GateRejecting status=missing
                  cause=Error: gate fixture: the face was declared unreadable on purpose
after release:   catalogRevision 3  storeRevision 3
  gate-deferred   family=GateDeferred  status=ready  resource=gate-deferred:released
```

The observed lifecycle is exactly `declared → pending → ready`. A fixture that
resolved to `System` would have passed the same assertions while proving nothing
about identity, so the alias is the point of the fixture rather than a detail of
it.

### What the checks found

| # | Check | Result |
|---|---|---|
| 1 | Sheet opens and focuses its input | **failed, fixed, re-run passes** |
| 2 | Blank cannot be saved | pass — empty field, `Save enabled=false` |
| 3 | Create with all properties → one overlay, one Undo | pass |
| 4 | Edit → one patch, one Undo | **deferred** — unreachable in 2a |
| 5 | Cancel / Back / outside leave the project unchanged | pass |
| 6 | Keyboard show and hide preserve the draft | pass |
| 7 | `pending` names its loading state and disables Save | pass |
| 8 | `missing` names the face and never substitutes System | pass |
| 9 | `pending → ready` updates the sheet without dismissing it | pass |

Check 3 stored the identity it was given, not a resolved one:

```json
{"align":"center","maxWidth":0.8,
 "spans":[{"color":"#ffffff","fontFamily":"GateDeferred","fontId":"gate-deferred",
           "fontSize":0.08,"fontWeight":700,"text":"Hello"}]}
```

Check 8 is the one worth stating precisely. With the rejecting face chosen, the
sheet showed `Font unavailable: Gate Rejecting`, `Save` was `enabled=false`, and
pressing it anyway changed nothing. Every other chip, `System` included, read
`selected="false"` — the missing face stayed selected rather than being quietly
replaced by one that works.

Check 9 held the draft across the transition: the face arrived while the sheet
covered the release control, and the sheet went from
`Font Gate Deferred, pending` to `Font Gate Deferred, ready` with `Save` becoming
enabled, the field still reading `Hello`, and no dismissal.

### Check 1 was a real defect

The sheet opened with `focused=false` and no keyboard. Focus was requested from
a render effect 50 ms after `visible` turned true, but on Android the modal is a
separate window that slides in and cannot take focus until it is attached, so
the request was dropped — silently, which is the whole problem. To someone who
cannot see the screen it is indistinguishable from the sheet failing to open.

The fix is not a longer timeout. `createModalFocusCoordinator` already existed
in this package for exactly this race and was already tested: it waits for the
window (`onShow`) and the field (`onLayout`) in either order, delivers once per
opening, and refuses to fire after a close or a disposal. The sheet now uses it
instead of guessing at a duration. Re-run on the rebuilt APK: `focused=true`,
and typed characters land in the field, which is the fact that actually matters
— the soft keyboard's own appearance lags the dump.

### Three checks are deferred, not passed — one more than expected

Prepared-entry identity, and paragraph preparation happening only after a face
is released, both need the renderer. Both were expected to defer.

**Check 4 defers as well, and that was not anticipated.** Editing an existing
overlay requires selecting one, and in 2a there is no way to. A saved overlay
produces no node in the timeline's text track and no node anywhere bearing its
text:

```
any node bearing the overlay text: []
nodes inside the text track row:    'Add text' only
```

So the create path is reachable and measured, and the patch path is reachable
only from a selection that does not exist yet. `createTextDraft` returns
`{kind:'patch'}` under unit test, but nothing on the device can currently ask it
to. This is not a defect in the draft or the reducer — it is missing UI, and it
lands squarely in 2b's first step (renderer wiring and selection) rather than in
2c's timing work.

All three deferred checks therefore have the same precondition, and 2b's opening
move clears all three at once.

### A harness correction worth keeping

Two mis-aimed taps were recorded during the run: the keyboard shifts the sheet
up by roughly 60 px, and coordinates captured with it hidden then land inside
the text field. One such tap silently corrupted a draft to `Mi,,ssing`, and a
"pressing disabled Save does nothing" step actually pressed the text field and
proved nothing. Both were re-run against bounds read live from the accessibility
tree rather than remembered, which is now how the harness taps anything.

## Text 2b — renderer wiring and selection

2a closed with three checks transferred here, all blocked on the same thing:
nothing rendered an overlay, so nothing could select one. This is that step.

### Nothing new was written to draw text

`createTextOverlayRenderer` already existed, with `prepare` / `measure` / `draw`
/ `prepareExport`, `pending` and `invalid` statuses, and a shared revision. The
work was wiring it to the host's font graph rather than authoring a renderer —
which is the point of invariant 1, and the reason there was no temptation to
write a second one.

The graph now builds the renderer against **the same provider the font store
registers into**, so `ready` in the picker and "drawable" in the renderer are
one fact:

```
createSkiaFontStore({ provider, loadTypeface })     // registers faces here
createTextOverlayRenderer({ fonts: provider })      // lays out against here
```

A font arriving discards every prepared paragraph (`setFonts`) and re-lays out.
That is heavier than re-preparing only the affected overlays and is deliberate:
a paragraph built while a face was missing keeps the *fallback's* metrics, and
nothing about the overlay, the project size or the font id changes when the real
face arrives. There is no cheaper key that can see the difference.

### Painted bounds and hit bounds are the same numbers

Selection resolves the scene through **the same resolver the compositor uses**,
at the same instant, and inverts the same matrix against the same measured size:

- `hitTestOverlays` (new, in `@pictor-sdk/video-core`, pure — no Skia, no RN) takes
  `SceneOverlay[]` and a size lookup, and inverts `translate → 2×2 → centre`.
- the size lookup is `renderer.measuredSize(id)`, which reads the prepared entry
  `draw` paints from.

A hit test derived from the document would have been a second interpreter of
placement, agreeing everywhere except at a seam, a fade or an overlap. 16 unit
tests cover it; the one that matters most asserts a quarter-turn maps the box's
long axis onto the vertical, which is what a transposed 2×2 gets wrong and
nothing else does.

Per-overlay `View`s exist for the accessibility tree only and are
`pointerEvents="none"`. React Native's hierarchy would test axis-aligned
rectangles in mount order, so a rotated caption would take taps from a corner
where nothing is drawn. One full-area `Pressable` receives every touch and asks
the hit test instead.

### On the device

Ready overlay, System face, empty-state project:

```
overlays=1  rendererRevision=3  preparedCount=1
  text_mttcg3nv3m73ulr  size={width:864,height:101}  entry=1
selectable node: "Text: Hello" at (254,760)-(826,827)
```

| Check | Result |
|---|---|
| Preview uses the host-owned font/renderer graph | pass — `preparedCount=1` against the injected provider |
| One selectable node, overlay id and useful label | pass — `Text: Hello`, `testID=text-overlay-<id>` |
| Tap text selects it | pass — node `selected=true`, rail becomes `Edit text`, no draft opened |
| Tap outside deselects, project untouched | pass — `selected=None`, overlay data byte-identical |
| Tap selected text opens the sheet on that overlay | pass — titled `Edit text`, prefilled `Hello` |
| Edit several properties → one patch, one Undo | **pass** — transferred gate, below |

The transferred edit gate, five properties changed in a single draft:

```
before      text='Hello'     size=0.08 colour=#ffffff align=center width=0.8
after save  text='Hello_v2'  size=0.12 colour=#ffcc00 align=left   width=0.5
after undo  text='Hello'     size=0.08 colour=#ffffff align=center width=0.8
after redo  text='Hello_v2'  size=0.12 colour=#ffcc00 align=left   width=0.5
```

One undo reverts all five together and one redo returns all five — exactly one
patch, exactly one history entry.

### A harness correction

The first attempt at that edit produced `Hello_Editedr` with none of the four
chip changes applied. The chip rows sit below the keyboard, and `uiautomator`
reports their bounds whether or not anything is covering them — so four taps
landed on the keyboard, and one of them hit the `r` key. The stray character is
what made it obvious; had the taps landed on dead space the run would have
looked like four silently ignored chips. The keyboard is now dismissed before
any chip is touched, and this is the second time in two gates that trusting a
remembered or unoccluded coordinate produced a confident wrong reading.

### The diagnostics boundary is now enforced, not remembered

`DIAGNOSTICS` and `TEXT_GATE` were documented as "flipped by hand and reverted
before committing" — a note asking someone to remember something at the moment
they are thinking about something else, with a silent failure mode: the app
still works, so nothing prompts a second look, and the shipped example grows a
4 Hz overlay, two `·` rail controls and two font faces that exist only to fail.

`apps/example/test/diagnosticsBoundary.test.ts` reads the screen's source and
fails if either flag is committed `true`, so `pnpm verify` — which CI runs — is
what refuses the commit. It also asserts both constants still exist, so a rename
cannot make the guard vacuously pass.

### The renderer was substituting fonts, and nothing above could see it

The pending gate failed on its first device run, and the failure is the reason
this gate was worth running rather than reasoning about:

```
faces:          system=ready  gate-deferred=pending  gate-rejecting=missing
overlays:       ['gate_gate-deferred_0']
prepared:       gate_gate-deferred_0  size={width:864,height:101}  entry=1
preparedCount:  1
selectable:     ['Text: via GateDeferred']
```

The face was `pending`. The renderer laid the overlay out anyway, measured it
`ready`, drew it, and exposed it as selectable — at a plausible size, in a
plausible place, with no error anywhere.

The cause is that `layoutTextParagraph` never consulted font status. Skia's
paragraph builder **substitutes a default typeface for a family it does not
have and reports no error**, so a document naming a font that is still loading —
or one this device has never had — lays out cleanly at the fallback's metrics
and draws in the fallback's face. "It laid out" was never evidence that the
right font was used, and every test above it supplied fonts that worked, so
nothing could catch it.

This is precisely the failure the injected-catalog contract was written to
prevent, arriving through the one path that bypassed the catalog: the renderer
had the *provider* but not the *catalog*, so it could register faces without
being able to ask whether any of them were real.

The fix gives the renderer the same `FontCatalog` the sheet consults, and gates
layout on it **before** building a paragraph — laying out first and discarding
would still have built against the fallback. `fontId` is treated as
authoritative:

- `pending` → not prepared at all, so `measure` answers `pending`; preview holds
  its last verified frame and an exporter waits.
- `missing` → recorded with a named reason, so `measure` answers `invalid`.
- a span whose stored `fontFamily` contradicts its `fontId` → `invalid`, refused
  rather than reconciled.
- `missing` outranks `pending` across spans: waiting for a slow face is
  pointless when another can never be drawn.
- spans carrying no `fontId` are untouched — that is the legacy family path, and
  whatever the platform resolves is what they asked for.

Seven tests cover it, including the one that would have caught the original:
with a `pending` face, `layouts` must be empty. The renderer had recorded one.

### Move, scale and rotate

The interesting decision is where a live gesture's placement lives.

A drag has to show the text under the finger while the document learns nothing
until release — sixty dispatches a second would put sixty entries in history and
make undo step backwards through a drag one frame at a time. The obvious
implementation is to resolve the scene and then move the overlay's command
before drawing. That is exactly what invariant 1 forbids: placement would be
decided outside the resolver, and preview and export would have two ideas of
where an overlay sits.

So the draft is passed **into** the resolver instead:

```ts
resolveVideoScene(project, timeUs, {
  overlayTransformDraft: { id, transform },   // absent for every export
})
```

One implementation, one formula, one more input. An exporter never supplies it,
so an export is always the committed document — asserted by a test that resolves
with `{}` and with nothing and compares the commands.

The draft also had to enter the composition's cache key. A drag happens on a
paused preview, so the latched frame's timestamp does not move and every other
term is unchanged: the picture would have been reused and the overlay would have
sat still under the finger until release.

`commitOverlayTransform` decides what reaches the document, on the UI runtime,
before anything is dispatched:

| Gesture outcome | Dispatched |
|---|---|
| Moved, scaled or rotated | one `overlay/patch` |
| Cancelled by the platform | nothing |
| Dragged and returned to the anchor | nothing |
| Zero-distance pan, or sub-epsilon jitter | nothing |
| Ended non-finite (degenerate pinch) | nothing |

The reversal case is the one a naive implementation gets wrong. Something *did*
happen — the overlay moved across the screen and came back — but the transform
is identical, and `overlay/patch` builds a new object whatever it is handed. It
would have made a history entry whose undo appears to do nothing.

Clamping is to the rules `checkTransform` already enforces and no others:
placement within ±3 of the normalised canvas, scale positive and finite,
rotation finite. There is deliberately no upper scale bound and no clamp of
placement to 0..1 — text half off the frame is a composition the format allows,
and a gesture that clamped it would make that unreachable. Non-finite values
fall back to the anchor rather than being clamped, because `NaN` from a
degenerate pinch would otherwise park the overlay on a bound, which looks like
the app throwing the text across the screen for no reason.

No reducer branch was added: a transform gesture is an `overlay/patch`, per
invariant 3.

### The gesture, on the device

| Check | Result |
|---|---|
| Drag moves the selected overlay | pass — 188/282 px for a 200/300 swipe |
| One patch, one Undo | pass — undo returns `254,760` exactly; redo restores `442,1042` |
| Cancelled gesture dispatches nothing | pass |
| Nothing selected → drag moves nothing | pass |
| Reversal-to-anchor dispatches nothing | contract only — see below |

The cancellation case is the strong one, because it does not depend on the
injector's precision:

```
committed position   183,653
after a long drag then CANCEL   183,653      ← draft discarded
one Undo             183,683                 ← the PREVIOUS real edit
```

If the cancelled gesture had committed, that Undo would have reverted the cancel
and left the overlay where it already was. It reverted the edit before it, so
the cancelled gesture made no history entry.

**Reversal-to-anchor could not be settled on the device, and is recorded as
contract-only.** It needs one continuous gesture that returns to *exactly* its
origin, and injected gestures do not deliver exactly: `input swipe` is a whole
gesture per invocation, so an out-and-back is two drags, each of which correctly
committed. A scripted `motionevent` DOWN/MOVE…/UP that returned to its start
point still left the overlay 30 px up, one step of the injected path. This is
the same class of limit already recorded for synthetic multitouch — injection is
sound for orderings and useless for gain. The behaviour is covered by five unit
tests (cancellation, reversal, zero-distance pan, sub-epsilon jitter, non-finite
end), and the device evidence for the sibling case, cancellation, passes.

**Gesture ownership is weak device evidence and strong structural evidence.**
Dragging with nothing selected moved no overlay and left the playhead at
`0:00.000`. But the gate project is the empty state, so there is no clip to
scrub and that readout would not have moved either way. The real separation is
structural: the timeline's gestures live on a track below the preview, the
preview's detector is the only gesture attached to it, and the transform
gestures are `.enabled(selected)`. A project with clips would make this a real
measurement; the empty-state project cannot.

Two other harness notes. The rail scrolls, and adding two gate controls pushed
`Text` off-screen — `uiautomator` then reported it missing, which reads exactly
like the control having been removed. And an accessibility node's bounds are
clipped to its parent, so a dragged overlay's reported box narrows as it reaches
the preview edge; only its left and top edges are usable as evidence.

### The clean release

Flags reverted, `pnpm verify` green, release rebuilt and installed:

```
gate controls present : NONE
rail                  : ['Add clip', 'Clips', 'Audio', 'Text']
faces offered         : ['Font System, ready']
```

Text still works in the shipped configuration — the sheet opens and focuses, the
only face on offer is the guaranteed System one, the overlay renders, and the
tap sequence is correct:

```
before tap    Text: Ship  selected=false  rail=Text
1st tap       Text: Ship  selected=true   rail=Edit text
2nd tap       sheet open                  (the modal covers the tree)
```

One reading during this check was mine rather than the app's: a dump taken
during the modal's transition enumerated neither the sheet nor the screen
beneath it, which looked exactly like the overlay having vanished from a
release build. Re-run deliberately, nothing was wrong. Third occurrence in this
gate of an accessibility dump being trusted at the wrong instant.

## Text 2c — the timeline track

### Lanes are computed, never painted

Two overlays on screen at once need two bars a person can tell apart and tap
separately. The cheap version draws them at the same height and lets whichever
is painted last take the touch — which makes selection depend on array order,
and array order is not something the document promises. An undo, a reload or a
retime can reorder `project.overlays` without changing what is drawn, and the
bar under a finger would silently change identity.

`assignOverlayLanes` sorts by start then by project position and gives each
overlay the lowest lane whose occupant has already ended. The test that matters
asserts the same answer from a shuffled array.

### Half-open, everywhere

`[start, start + duration)`. An overlay ending at exactly the microsecond
another begins does not overlap it, shares its lane, and its bar meets the next
edge-to-edge with no gap — which is what makes a run of captions read as one row
rather than a staircase.

The resolver's own rule was pinned at the boundary rather than assumed, and
`spanContains` was asserted to agree with it at every one of those instants:

```
start−1  999_999    not drawn
start    1_000_000  drawn
start+1  1_000_001  drawn
end−1    2_999_999  drawn
end      3_000_000  not drawn
end+1    3_000_001  not drawn
```

One rule, two callers. A bar that highlighted on a different test than the
renderer draws on would be wrong for exactly one microsecond — the hardest kind
of wrong to notice.

### One transform, however many bars

The track is slid by a single `useAnimatedStyle` on the parent, through the same
`trackTranslateX` the clip track and the ruler use. Bars are laid out in content
space and know nothing about the playhead.

The tempting alternative gives each bar an animated style reading the live
playhead — the exact shape the clip track's O(1) refactor deleted, where it cost
an animated hook per clip and made scrolling scale with the project. A
source-level guard asserts exactly two `useAnimatedStyle` sites: one on the
slider, one on a bar whose body returns identity for every overlay that is not
the draft's subject.

Gestures follow the same rule: one detector for the whole track, deciding at
touch-down which bar and which edge, rather than a detector per bar.

### Edges only on the selected bar

A first touch near an edge must not start trimming something the person has not
chosen — that is an edit nobody asked for. An unselected bar's whole width
selects it; the handles appear once it is selected. The grab width is also
capped at a third of the bar, because at the minimum drawn width two full-size
handles would meet and the bar could never be moved again.

### Timing clamps are the existing ones

`overlay/move` accepts a start in `[0, MAX_TIMELINE_MICROS]`; `overlay/trim`
floors duration at `MIN_CLIP_MICROS`. Nothing new was invented — the session
computes what those commands would settle on so a gesture can decide *before
dispatching* whether it is asking for anything.

Moving preserves duration at **both** boundaries: an overlay dragged past zero
parks at zero with its length intact. One that shortened itself by running out
of room would be a retime that silently edited content.

Trimming the start holds the end fixed and floors on the minimum span measured
back from that end — which is why it cannot be written as "clamp the start to
the end": at the right-hand limit the binding constraint is the minimum
duration, not the project start.

Four outcomes dispatch nothing: cancellation, reversal to the anchor, a
sub-minimum duration, and **a clamp that was already in force**. The last is
worth naming — dragging further left an overlay that already starts at zero
produces a stream of identical clamped values, and the reducer would return the
same project for each, but not saying it is a stronger guarantee than being
ignored.

No reducer branch was added. A move is `overlay/move`, a trim is `overlay/trim`,
a duplicate is `overlay/add` with the established duplicate rule, a delete is
`overlay/remove`.

### Accessibility is not an afterthought here

Each bar announces its words, its start and its length — `"Opening, starts
0:00.000, lasts 0:02.000"` — and carries nine adjustment actions, because a drag
is not a timing path everyone has, and an exact repeatable step is also the only
way to set a boundary precisely. Traversal follows **timeline order**,
deliberately independent of lane: a person moving through captions is moving
through time, not down a column of rows.

### The fixture contains the cases it claims

Three clips — 10 s, 6 s, 6 s — giving seams at 10 s and 16 s and a 22 s project.

| overlay | span | what it is for |
|---|---|---|
| `first` | `[0, 2s)` | at the project start; the left clamp |
| `mid-a` | `[3s, 6s)` | wholly inside the first clip |
| `mid-b` | `[5s, 8s)` | overlaps `mid-a`; forces a second lane |
| `seam` | `[9s, 11s)` | crosses the first seam |
| `multiseam` | `[9.5s, 17s)` | crosses **both** seams |
| `adjacent` | `[11s, 12s)` | touches `seam`'s end exactly |
| `last` | `[20s, 22s)` | ends exactly at the project end |

The third clip was added specifically because the gate asks for an overlay
crossing *multiple* seams, and a two-clip fixture cannot contain that case at
all — reporting it covered would have been reporting on a case nobody ran. Clip
durations were measured with `ffprobe`, not assumed; a guessed duration puts a
seam where the media is not and every seam gate then measures the mistake.

The arrangement is asserted in its own test rather than trusted, since the
description is the only thing anyone reads afterwards.

### The track rendered off the bottom of the screen

First device run of the fixture: the project loaded correctly (`0:00.000 /
0:22.000`, three clips) but no bars appeared and no `Text track` node was in the
dump. The track had not failed to render — it had rendered at twice its
intended offset:

```
contentDescription: Text track
boundsInScreen: Rect(0, 3724 - 1080, 2400)   visible: false
```

`3724` is `1862 × 2`. `VideoEditorShell` already wraps every utility row in its
measured `rectStyle(rect)`, and the track wrapper applied `rect` a second time.
The sibling `VideoUtilityRow` takes `rect` as a prop, which is what made
double-positioning look like the established pattern; it uses it for its own
internal layout, not to place itself.

The lane height was wrong for the same reason it was invisible: passing
`laneHeight = rect.height` made a two-lane track twice the reserved row. Lanes
now **divide** the row rather than extending it — a track that grew past its
row would overlap the tool rail.

Worth recording because of how it presented: `uiautomator dump` omits invisible
children entirely, so the top-level dump showed *no track at all*, which reads
as "the component did not render" rather than "it rendered somewhere you cannot
see". The `AccessibilityNodeInfoDumper` lines in logcat carry the bounds of
every skipped child and are what actually identified it. Fourth harness lesson
of this milestone, and the first where the answer was in logcat rather than in
the dump.

### And then it rendered in the wrong place horizontally

With the row fixed, the track appeared with the right bars in the right lanes:

```
lane 0   Opening (0:00.000, 0:02.000)      Middle A (0:03)   Across seam (0:09)
lane 1   Middle B (0:05.000, 0:03.000)     Across two seams (0:09.500, 0:07.500)
```

exactly the assignment the unit tests predict. But `Opening`, which starts at
timeline zero, was drawn at screen x≈1 — while the ruler's `0s` tick sits at
x=540.

The timeline is **centred**: `centeredClipRect` places a clip at
`view.widthPx / 2 + usToPx(start)`, because the playhead is the middle of the
viewport and timeline zero is therefore half a screen in. The track was placing
content at `usToPx(start)` alone, so every bar sat half a viewport to the left
of the video it annotates — internally consistent, and wrong against everything
else on screen.

This is the second time in one component that "correct relative to itself" was
the failure mode, and both times the unit tests were happy because they only
ever compared the track to itself. The fix adds the same leading pad, and the
regression test now compares a bar's placement to `centeredClipRect`'s answer
for the same span rather than to a number written down twice.

The touch decision subtracts the pad before asking which bar was hit, so the
painted position and the hit test still come from one convention.

### A third "consistent with itself, wrong against the timeline"

The track was passed `PX_PER_SECOND`, the module constant. The rest of the
timeline uses `pxPerSecond`, a **state** initialised from that constant and
changed by zoom. At default zoom the two agree, which is why the alignment
measurement passed; the moment anyone zooms, the bars keep the default scale
while the clip track moves, and the track is once again internally consistent
and wrong against the video.

Fixed by passing the live scale. Three instances of the same failure in one
component — the leading pad, the row offset, and now the scale — and the common
thread is that each was a value the track owned a private copy of instead of
sharing the timeline's.

### The accessibility bounds inside the translated track are not usable

While placing taps, three different bar coordinates all selected the same
overlay. The reported bounds explained it: a one-second bar claimed 616 px, and
the ruler's own ticks for 6 s, 8 s, 10 s, 12 s and 14 s **all reported x=97**.

The bounds are wrong for everything inside the timeline's translated container,
the ruler included, so this is a property of the transform architecture rather
than anything the text track introduced. It matters for the harness: tap targets
inside the timeline cannot be taken from `uiautomator`, and must be computed
from the playhead readout and the scale.

The device also reports **physical pixels** while React Native lays out in dp —
40 dp/s is 105 px/s at this density. Both numbers appear in these notes, and
confusing them would make a correct alignment look like a 2.6× error.

### Dragging a bar killed the process

The first retime attempt crashed the app, fatally:

```
FATAL EXCEPTION: main
com.facebook.jni.CppException: Object is not a function
TypeError: Object is not a function
  at RNGestureHandlerEventDispatcher.onHandlerUpdate
  at GestureHandler.dispatchHandlerUpdate
```

The gesture worklets called `moveOverlaySpan`, `trimOverlayStart`,
`trimOverlayEnd` and `commitOverlaySpan` — all `'worklet'` functions, all in
`@pictor-sdk/video-core`. A `'worklet'` function from another package is **not
linked at the call site**, and on the UI runtime that is a fatal exception, not
something a `try` can catch.

This was already written down. `trackTranslateX` lives in `@pictor-sdk/video-ui`,
duplicating a single line of arithmetic, and its comment says exactly why:

> Written out rather than calling `usToPx` because it runs in a worklet, and a
> `'worklet'` function from another package is not linked at the call site.

Prose in a neighbouring file did not prevent it, so the guard is now a test that
extracts every worklet body in the track and fails if it names a `video-core`
function.

**The fix was not to duplicate the rules.** Inlining the clamps into worklets
would have put the timing rules in two places, which is what the reducer's
closed command set exists to prevent. Instead the live draft now carries the one
thing the UI runtime can compute alone — the finger's displacement in pixels —
and the span is derived **once, on the JS runtime**, when the gesture ends:

```
draft:  { overlayId, kind: 'move' | 'trim', edge, deltaPx }
end  →  runOnJS(settle) → video-core clamps → one command, or nothing
```

The visible consequence is honest and small: a bar being dragged past a boundary
overshoots visually until release, when it settles to the clamped span. Making
the preview exact would require the clamps on the UI thread, which is the thing
that cannot be done without duplicating them.

Both packages resolve to `./src/index.ts` under React Native, so this is not
simply "the built output was not workletized" — the same shape
(app → `@pictor-sdk/video-ui`) is what 2b's transform gestures use, and those were
verified working on device. The asymmetry is not fully explained, and the track
is now structured so it cannot matter there.

### Retiming rebuilt every paragraph it touched

`prepare` reused a layout only when the overlay was **the same object**:

```ts
existing.overlay === overlay && existing.docWidth === … && existing.revision === …
```

Object identity is the right check for "did the text change" and the wrong one
for "did anything that decides layout change". `overlay/move` and
`overlay/trim` return `{ ...overlay, start, duration }` — a new object carrying
the *same* `data` reference — so every commit of a timeline drag re-laid out the
paragraph, rebuilt its stroke and refilled its boxes, to produce a box of
identical size. The output was correct and the work was proportional to how much
someone dragged.

Layout depends on `data`, the project width and the fonts. A start and a
duration change none of them, so the key is now `existing.data === overlay.data`.
Five tests pin both directions: a retime re-uses the entry *and* its identity,
so the composition's measurement cache is not invalidated either; a text edit, a
project-width change and a font change all still force a relayout.

### The device results

Run against the isolated fixture, with the playhead readout recorded beside
every observation.

| Gate | Result |
|---|---|
| First / middle / last placement | pass |
| Overlapping overlays, distinguishable | pass — two lanes, both selectable |
| Adjacent overlays share a lane | pass |
| Overlay crossing one seam | pass — drawn at `0:10.097` |
| Overlay crossing two seams | pass — still drawn at `0:16.707` |
| Entry inclusive at an exact boundary | pass — drawn at exactly `0:20.000` |
| Selection shared with preview and Edit Text | pass |
| Move preserves duration | pass — `0:03.000 → 0:04.774`, still `+0:03.000` |
| Move: one command, one Undo | pass — undo and redo both exact |
| Trim end: start fixed | pass — `+0:03.000 → +0:04.203`, start unmoved |
| Trim start: end fixed | pass — `0:03.000 +0:03.000 → 0:03.927 +0:02.072` |
| Clamp in force dispatches nothing | pass — see below |
| Duplicate: new overlay, identical span | pass |
| Delete, Undo, Redo | pass |
| Project duration untouched | pass — `0:22.000` throughout |

The clamp case needed a control to be readable at all. With `Opening` already at
zero, dragging it further left changed nothing — but "nothing changed" and "a
no-op command was dispatched" look identical from outside. So a **known** edit
was made first:

```
known edit       Middle A  +0:04.212
clamped drag     Opening   0:00.000 +0:02.000   (unchanged)
one Undo         Middle A  +0:03.000            ← reverted the KNOWN edit
```

If the clamped drag had dispatched, that Undo would have reverted it and left
`Middle A` long. It reverted the edit before it, so the clamp made no history
entry.

Selection deliberately does **not** return when a delete is undone. Selection is
screen state and not in history, so undo cannot restore it. What is guaranteed,
and was checked, is the pair that matters: it never points at an overlay that no
longer exists, and it never silently moves to a different one.

### The example had become part of the library

`pnpm verify` failed on a workspace invariant, not on anything 2c was testing:

```
the example app is a host, not part of the library
  › acquires media but never constructs, places or records it
    expected [ …(4) ] to deeply equal []
```

Four offences, all mine, two from 2b and two from 2c:

| file | term |
|---|---|
| `media/TextSelectionLayer.tsx` | `Gesture.` |
| `media/TextSelectionLayer.tsx` | `transform:` |
| `screens/ReelsEditor.tsx` | `transform:` |
| `media/textTrackFixture.ts` | `transform:` |

The rule is that a host owns the picker, its permissions and any transcoding,
while the library owns layer construction, placement, history batching and
gestures. `TextSelectionLayer` was a gesture-bearing component that computed
placement, sitting in the example — the editor's most subtle behaviour,
implemented in the one place that is supposed to be replaceable.

Fixed by moving rather than by narrowing the test:

- `TextSelectionLayer` and `textSelection.ts` moved into `@pictor-sdk/video-ui` as
  `VideoTextSelectionLayer`. It depends only on `@pictor-sdk/video-core`, so this
  adds no dependency and does not touch the rule that `video-ui` must never
  import `video-text`.
- Commands are now built by the library. `overlayTransformCommand` and
  `overlaySpanCommand` return the command; the host dispatches it into the store
  it owns. That is a real change, not a rename — deciding that a retime is
  `overlay/move` rather than `overlay/trim` is placement logic, and it had been
  written out in the screen.
- Both fixtures build overlays through `createTextOverlay` instead of assembling
  literals, so the default span, the identity transform and the minimum duration
  are decided in one place.
- `OverlayTransformDraft` is now a named type in `@pictor-sdk/video-core`, used by
  the resolver, the composition and the host. Three inline copies of one shape
  is how one of them grows a field the others lack.

The fixture's arrangement tables were split into `textTrackSpans.ts` so they can
still be asserted in Node: reaching `createTextOverlay` pulls `video-text`'s
entry point, which loads native Skia at import time. Several attempts to alias
Skia to a stub in vitest failed, and the reason is worth recording — pnpm
symlinks `node_modules/@pictor-sdk/*` into `packages/*`, and Vite resolves the link
**before** matching `server.deps.inline`, so a rule written against `@pictor-sdk/`
matches nothing. Splitting the data was simpler and better than winning that
argument. The arrangement is checked in Node; that the builder carries it into a
document is settled on the device, where every bar reports its own start and
duration.

### The gate rail items had been escaping a UI rule by accident

The same verify run flagged four rail entries with no icon, where only the
`fixtures` entry is a documented exception. An icon-less item renders as a bare
rounded rectangle — the thing a reference-image comparison originally caught.

`tg-release` and `tg-dump` had existed for two milestones without being flagged.
They were not compliant; they were **invisible to the check**. Its regex matches
`{ id: '…', label: … }` with `[^}]*?`, which cannot cross a `}` — and both
handlers contain a brace inside a string (`console.log('TGRELEASE {}')`), so the
match terminated early and the block was never tested. Adding two short,
brace-free gate entries made all four visible at once.

Both were fixed by giving every gate entry an icon, which is what the rule
actually asks for. Worth recording because the failure mode is the interesting
one: a source-scanning assertion can silently stop covering a case, and the
symptom is a test that keeps passing.

### The last two gates, and a false alarm worth keeping

**Same-id retime must not rebuild text resources.** First run said it did —
every one of seven prepared entries was replaced by a drag on one bar, and the
renderer's font generation had moved:

```
at rest             layouts=14  fontGen=2
after one retime    layouts=21  fontGen=3      +7 layouts
```

That was **the harness, not the product**. `TEXT_GATE` injects a deferred face
that resolves 45 s after launch; the release makes the font store notify, which
bumps the catalog revision, which correctly calls `setFonts` and invalidates
every paragraph. The measurement straddled that timer.

Two controls separated the causes before anything was concluded. Two dumps with
no action between them returned identical entry identities, so entries do not
churn on their own. Interning the overlays' own `data` references showed the
document was handing the renderer the *same* objects:

```
overlay      overlayRef      dataRef      entry
first          3 -> 3         2 -> 2      1 -> 22
mid-a          6 -> 24        5 -> 5      4 -> 23     (the retimed one)
mid-b          9 -> 9         8 -> 8      7 -> 25
```

`dataRef` unchanged everywhere and `overlayRef` changed only for the dragged
overlay is exactly what the reducer promises, and it ruled out the document as
the cause — leaving the font generation, which the new `fontGeneration`
diagnostic then named outright.

Re-run with the font state settled first, so no font event lands during the
measurement:

```
settled, before retime   layouts=21  fontGen=3  prepared=7
after one retime         layouts=21  fontGen=3  prepared=7

layouts added by the retime : 0
font generation changed     : False
prepared entries reused     : 7 / 7
retimed overlay             : ['mid-a']
```

**Zero layouts for a retime.** The gate passes.

**Track operations leave the clips alone.** Per-clip timing, not project
duration — a trim that shortened one clip and lengthened another would keep the
total and still be a defect:

```
before   [(2x78lb, 0, 10000000, 1), (hv5ofz, 0, 6000000, 1), (2shza6, 0, 6000000, 1)]
after    identical
```

The false alarm is recorded because of what nearly happened: a real-looking
regression, reproducible, with a plausible mechanism already written down in the
commit message — and it was the diagnostics build's own injected face. Two
diagnostics were added to the renderer to settle it (`layoutCount`,
`fontGeneration`) and both are worth keeping: without them, "everything was
rebuilt" and "the fonts changed" are indistinguishable from outside.

### 2c passed, at this commit

```
263f9c6f94e7a4409921e88e11af65f0c7071f69
feat(video-ui): a text overlay timeline track
```

Recorded in full rather than abbreviated: the acceptance gate that follows is
only meaningful against a named tree, and a seven-character prefix is a
convenience for reading, not an identifier for evidence.

`pnpm verify` 10/10 at that commit; clean release verified on device with no
gate controls present, the track rendering, and the ordinary tool rail intact.
Every 2c gate passed except move/trim reversal-to-anchor, which is carried to
the human/device acceptance gate because injected gestures cannot return to an
exact origin.

## Text acceptance — the run, and what it found first

The acceptance document is three sources at three speeds (10 s @1, 6 s @2,
10 s @0.5), giving seams at **10 s and 13 s** and a **33 s** project. Two
overlays differ in alignment, wrap width, size, colour, weight and decoration,
both carry an off-centre rotated scaled transform, each crosses a *different*
seam, and they overlap for one second — an overlap window whose middle is
seam-free, so ordering can be isolated from seam handling.

Ten tests assert the arrangement rather than trusting it. The seam assertion is
the one that matters: `clipDuration` is `sourceDuration / speed`, so reading
source durations alone would put the seams at 10 s and 16 s, and a document that
agreed with that would be testing the bug.

### Bars vanished as the timeline scrolled

The first pre-export pass found a defect in the track committed at `263f9c6`:

```
playhead   9.761  bars=2
playhead  11.472  bars=0
playhead  12.779  bars=0
```

The `Text track` container was present and empty. Nothing errored, and — unlike
the earlier off-screen case — there were no `Skipping invisible child` entries
to explain it, because the bars were not laid out at all.

`TrackSlider` was `StyleSheet.absoluteFill`, so it was one viewport wide. Bars
are positioned in content space, so an overlay eight seconds in sits at a `left`
well past that width; the track clips to its bounds, and Android culls children
laid out outside a clipping parent regardless of the parent's transform. Bars
survived only while their content position happened to fall inside one screen.

The slider is now sized to the whole timeline — `leadingPad * 2 + end ×
pxPerSecond` — so every bar lies inside its parent and the transform moves
content rather than deciding what exists:

```
playhead   9.161  bars=2
playhead  11.474  bars=2
playhead  13.256  bars=2
playhead  14.578  bars=2
```

This is the fourth "the track disagreed with the timeline about a number it
should not have owned" in this component, and the first where the consequence
was silent absence rather than visible misplacement.

### Half-open visibility, on the acceptance document

Nine probes, each recorded against the playhead the transport reported:

```
 7.701  drawn []                          sunrise [8,12)  hills [11,15)
 8.077  drawn [Sunrise]                   entry
10.248  drawn [Sunrise]                   past the 10 s seam
11.165  drawn [Sunrise, hills]            overlap
11.583  drawn [Sunrise, hills]            overlap, seam-free
12.164  drawn [hills]                     sunrise exited
13.269  drawn [hills]                     past the 13 s seam
14.367  drawn [hills]
15.163  drawn []                          both exited
```

Every probe matched the half-open prediction. Microsecond-exact boundaries are
verified in Node against the real resolver; the device confirms the wiring at
the resolution injected scrubbing can reach.

### Pre-export operations

Diagnostics off, and the sheet offered exactly `Font System, ready` — production
faces only, confirmed rather than assumed.

| Operation | Result |
|---|---|
| Edit (text + alignment in one sheet) | one command, one Undo reverts both |
| Move in the preview | committed; undo/redo exact (`424 → 285 → 424`) |
| Retime via the track | see below |
| Duplicate / delete / undo / redo | see below |

Scale and rotate are **not** injectable: they need two-finger pinch and rotation,
which synthetic multitouch under-delivers, and the same limit already carried
move/trim reversal to the human gate. Both overlays nevertheless carry a
non-identity scale and rotation in the document, so the export parity checks
exercise the transform path end to end even though the gesture that would author
it is human-verified.

### The acceptance gate is blocked: overlay export was never wired

The export half of the gate cannot run. `Next` is enabled and pressing it
produces no visible change, and the reason is not a UI fault:

```
apps/example — prepareOverlays : NOT WIRED
apps/example — rasterSink      : NOT SUPPLIED to the text renderer
```

`createMedia3VideoExporter` takes a `prepareOverlays` step and the example does
not pass one. Its documented fallback is a refusal, not a silent omission:

```ts
invalid: [...named].map((overlayId) => ({
  overlayId, kind: 'unknown',
  reason: 'no prepareOverlays was supplied, so this overlay has no portable form',
}))
```

So a project containing text is **rejected before any encoding starts**, naming
each overlay. That is the correct behaviour and it is why the export appeared to
do nothing — but it means every export-parity requirement in this gate is
currently unreachable, along with the two 2b checks that were deferred to it
(preview/export sharing a prepared resource, and ready/pending/missing during
export).

**What exists already.** The native side is done: `OverlayResources.kt` reads a
raw byte sidecar per overlay, validates its length and CRC32, and composites it.
`prepareProgramOverlayExports` in `@pictor-sdk/video-skia` already walks the compiled
program, deduplicates by overlay, and prepares each exactly once across
segments — which is one of this gate's own requirements, satisfied in advance.
The text renderer's `prepareExport` already rasterises to premultiplied RGBA and
computes the bleed-inclusive bounds.

**What is missing is the host's raster sink**, and it is not a small omission by
accident. `OverlayRasterSink.stage` is **synchronous** — it must return
`{ file, byteLength, checksum }` before `prepareExport` continues — and React
Native has no synchronous filesystem. The example has no filesystem dependency
at all.

Two ways to close it, and they are not equivalent:

1. **A filesystem module in the example.** Smallest diff, but it is a new
   runtime dependency, which this repo requires be agreed before it is added.
   It also needs a genuinely synchronous write; most React Native filesystem
   APIs are promise-based, so this may not be satisfiable at all without the
   newer synchronous file APIs.
2. **A sink in `@pictor-sdk/video-android`.** The natural home: the adapter that
   *reads* these sidecars natively is the one that should write them, it needs
   no new npm dependency, and native code in a separately installable adapter is
   exactly what invariant 4 permits. It is real native work — a JSI synchronous
   byte write — rather than wiring.

This is a missing implementation slice, not a gate step, so it is recorded here
rather than worked around.

## Text exports — the sink works, and two problems remain

### The sink, wired

`@pictor-sdk/video-android` now owns an `OverlayRasterSink` backed by a JSI
synchronous staging primitive (committed separately). The host passes it to the
text renderer and wires `prepareOverlays`/`releaseResources` into the exporter.

The first export attempt with it still failed, but the failure moved:

```
EXPORTFAIL {"kind":"failed","message":"…","stage":"encoding"}
```

`stage: "encoding"`, not `"overlays"` — so staging and preparation succeeded and
native accepted the plan. The cause was unrelated to text: `prova.mp4` has **no
audio stream** while `clipa` and `clipb` carry AAC, and a playlist mixing silent
and audio-bearing sources is its own encoding hazard. Swapping the third clip
for `provasnd.mp4` — the same 10 s source with an audio track, so every seam and
span is unchanged — and the export completes.

That substitution is deliberate rather than convenient: an export failing on an
audio-stream mix would have been reported as a text failure.

### Text is in the exported file

Saved to MediaStore and pulled back: `Pictor-20260909-221303.mp4`,
5,640,393 bytes, **duration 33.003 s**, h264 + aac, 990 video frames.

The `Sunrise` overlay is `#ffcc00`, a colour the source footage does not carry,
so counting amber pixels is a clean detector. Sampled from the decoded export:

```
t=6.0, 7.0    amber=0        before entry
t=8.5, 9.5    amber≈1462     visible
t=11.5        amber=1469     still visible, past the 10 s seam
t=12.5+       amber=0        after exit
```

The overlay is present exactly on `[8s, 12s)` **in the encoded video**, it
survives the clip seam at 10 s, and its pixel count barely moves across that
seam — consistent with one raster composited from one sidecar rather than
re-prepared per segment.

### Problem 1: the export is landscape, the project is portrait

The project is 1080×1920. The exported file is **1920×1080**. At `t=11.5` the
amber overlay occupies `x 330–648, y 120–1078` — 318 px wide and nearly the full
frame height, which is what a portrait composition looks like when it is mapped
onto a landscape output.

So text is being placed into a space whose aspect does not match the document it
was laid out for. This is not obviously a text defect — the exporter appears to
take the source's dimensions rather than the project's — but it makes every
placement assertion in the acceptance gate meaningless until it is resolved.

### Problem 2: the second overlay is not detectable after the second seam

`hills` spans `[11s, 15s)` and is white text on a dark fill. Counting near-white
pixels in the lower region:

```
t=9.5, 10.5   white≈245     baseline; hills not yet due
t=11.5, 12.5  white≈263     within noise of the baseline
t=13.5, 14.5  white=0       hills is due and nothing is there
```

At full resolution `t=13.5` has 26 near-white pixels in a thin strip at the top
of the frame, which is source content rather than a caption. The 20-pixel lift
at 11.5/12.5 is not a signal that can be relied on either.

Whether this is a missing second overlay or a consequence of Problem 1 — a
caption placed at `y = 0.72` of a portrait canvas landing outside a landscape
frame — is not yet established, and the two must be separated before either is
called a defect. Problem 1 is the one to resolve first, because it can produce
Problem 2 on its own.

## Orientation attribution, and what it actually was

The question was whether 1920×1080 was a coded surface with a 90° display
transform. It was not — but it is now, and the difference was a real defect.

**Before the fix.** Read independently for input and output:

| | coded | rotation | SAR | display |
|---|---|---|---|---|
| `clipa` | 1080×1920 | none | 1:1 | 1080×1920 |
| `clipb` | 1080×1920 | none | 1:1 | 1080×1920 |
| `provasnd` | 540×960 | none | 1:1 | 540×960 |
| export | 1920×1080 | **none** | 1:1 | 1920×1080 |

`side_data_list` was empty and there were no rotation tags, so coded and display
space were the same and the file was genuinely landscape. The content was not
merely squashed into it: comparing a decoded export frame against the source
transformed three ways settled which had been applied —

```
squashed (no rotation)   meanAbsDiff = 12.49
rotated 90 CW            meanAbsDiff = 12.64
rotated 90 CCW           meanAbsDiff =  2.30
```

— and there was no pillarbox or letterbox (column and row means uniform across
the frame), so the whole landscape frame was rotated portrait content.

**The cause.** Transformer rotates a portrait composition into a landscape coded
frame when the encoder prefers one, and records the correction as an orientation
hint. The production path then re-muxes video and audio into a *fresh*
`MediaMuxer` in `GateMux`, which starts from nothing — so the hint was dropped
and the file said it was landscape.

**The fix** is one call: carry the intermediate's `KEY_ROTATION` onto the output
muxer. After it:

```
coded      1920×1080
rotation   -90  (Display Matrix side data)
→ display  1080×1920
```

which is exactly the coded-with-display-transform arrangement, and correct.

**The probe was also wrong, and this is why the distinction mattered.** The
earlier "hills is missing" reading sampled the *lower region of the coded
frame*. In a rotated frame that is not the bottom of the picture, so the probe
was looking at the wrong edge. Every overlay measurement is now taken in display
space, after rotation is applied.

## Overlay conformance in display space

`hills` was white, and white is not measurable here: its count sat at 87 pixels
against a source noise floor of the same order, so "absent" and "present but
small" were the same reading. It is now `#ff00ff`, a colour the footage does not
contain. With both overlays keyed on saturated colours:

```
t=7.0    amber=0     -    magenta=0     -
t=9.0    amber=1465  S    magenta=0     -
t=10.5   amber=1481  S    magenta=0     -      (past the 10 s seam)
t=11.5   amber=1484  S    magenta=85    H      (overlap)
t=12.5   amber=0     -    magenta=84    H
t=13.5   amber=0     -    magenta=0     H      (past the 13 s seam)
t=14.5   amber=0     -    magenta=0     H
t=14.9   amber=0     -    magenta=0     H
t=15.5   amber=0     -    magenta=0     -
```

`sunrise` is drawn on exactly `[8s, 12s)` and survives the first seam. `hills`
is drawn from its entry through the second clip and then **stops at the 13 s
seam**, absent for the whole second half of its span.

### One sidecar per overlay, across seven segments

The export's own plan, logged once per run:

```
resources: text_sunrise (426008 B, crc 3571640166)
           text_hills   (305976 B, crc 1750166857)
pending: []   invalid: []   segments: 7
```

Two resources for two overlays across seven segments — each distinct overlay is
prepared exactly once per export. That gate passes, and it also localises the
`hills` fault: both sidecars exist and are valid, so the failure is in
compositing, not preparation.

### What distinguishes the segment where it stops

`sunrise` crosses the 10 s seam and continues; `hills` crosses the 13 s seam and
does not. The clips either side differ in two ways:

| | source | speed | resolution |
|---|---|---|---|
| clip 2 (`hills` drawn) | clipb | 2 | 1080×1920 |
| clip 3 (`hills` absent) | provasnd | 0.5 | **540×960** |

Speed alone does not explain it — clip 2 is also off-speed and draws correctly.
The remaining difference is that clip 3's source resolution differs from the
project size, which is the hypothesis to test next. It is recorded as a
hypothesis and not as a conclusion.

## The seam failure is resolution-dependent, not timing

The most separating question was whether native selects and attempts the second
overlay after 13 s. Instrumenting the interpreter answered it immediately, and
ruled out every hypothesis on the list:

```
segment=0 offsetUs=0        resources=true commands=0
segment=1 offsetUs=0        resources=true commands=1
  draw segment=1 id=text_sunrise quad=[-1.334,0.587  1.014,0.293] project=1080x1920
segment=2 offsetUs=10000000 resources=true commands=1
segment=3 offsetUs=10000000 resources=true commands=2
  draw segment=3 id=text_sunrise …
  draw segment=3 id=text_hills   quad=[-0.397,-0.412  0.732,-0.468] logical=648x70
segment=4 offsetUs=10000000 resources=true commands=1
segment=5 offsetUs=13000000 resources=true commands=1
  draw segment=5 id=text_hills   quad=[-0.397,-0.412  0.732,-0.468] logical=648x70
segment=6 offsetUs=13000000 resources=true commands=0
```

Segment 5 is the third shard. The command **is** selected, the resource **is**
found, and the draw **is** issued — with a quad identical to segments 3 and 4,
where the same overlay is visible. So this is not program selection, not
timeline offset, not resource collection or ownership, and not a degenerate
quad.

It is also not a measurement threshold. Relaxing the magenta test from "strongly
saturated" to "red and blue both clearly above green" gives 501 pixels at
12.5 s and **exactly zero** at 13.5 s and 14.5 s. Absent, not faint.

### The control

Clip 3 replaced with a 1080×1920 source, holding everything else — third
position, 0.5 speed, an overlay whose span crosses the seam:

| | 540×960 clip 3 | 1080×1920 clip 3 |
|---|---|---|
| t=11.5 | 501 | 505 |
| t=12.5 | 501 | 501 |
| t=13.5 | **0** | 499 |
| t=14.5 | **0** | 501 |

The overlay draws through its whole span once the third clip is full resolution.
Position, speed and seam-crossing were constant across both runs, so the
differentiator is the decoded source resolution.

### Where it comes from

`SkiaPassThroughEffect.configure` returns `Size(inputWidth, inputHeight)` — the
effect's surface is the *decoded source's* resolution, not the project's. A
540×960 clip therefore renders its shard into a 540×960 surface while the
overlay quad is computed in project space (1080×1920) and converted to clip
space.

Clip space is resolution-independent, so the quad alone does not explain a total
absence; the next step is to record the viewport and the shard's encoded
intermediate dimensions, since a shard whose intermediate is 960×540 and is then
concatenated into a 1920×1080 stream is a second, larger problem than a
misplaced overlay.

The fix must be a shared rule — native receives project-space commands and has
to apply them consistently for every decoded source resolution. Special-casing
540×960, or scaling raster coordinates in the host, would leave the same defect
waiting for the next resolution.

## The larger defect: shards did not share one output format

Measuring each intermediate before concatenation, rather than inferring from the
finished file:

```
shard=0  video/avc 1920x1080 rot=90 fps=30 profile=8 level=2048  csd0=23:814431d8 csd1=8:3d1ba5
shard=1  video/avc 1920x1080 rot=90 fps=30 profile=8 level=2048  csd0=23:814431d8 csd1=8:3d1ba5
shard=2  video/avc  960x540  rot=90 fps=30 profile=8 level=512   csd0=22:fc6f52f4 csd1=8:3d1ba5
```

The 540×960 clip was encoded as a **distinct elementary stream** — different
size, different level, different codec-specific data — and its samples were then
copied under shard 0's track format. The finished file declares 1920×1080 with
shard 0's SPS/PPS for payload that is largely 960×540 encoded with different
SPS. A decoder configured from the declared csd-0 cannot decode those samples.

This is a container and decoder correctness defect. The missing overlay was its
mildest symptom; the same file also carries video frames that no decoder is
configured for.

### The invariant

`SkiaPassThroughEffect.configure` returned `Size(inputWidth, inputHeight)`, so
each shard adopted its own source's size. It now returns the project's output
size, which the compiled export request supplies:

- output dimensions come from the project, independent of the source;
- source sampling is unchanged — the video quad spans the output and reads the
  input texture across its whole extent, so a smaller source is scaled up here
  rather than encoded small and reinterpreted later;
- scene matrices and overlay quads stay in project space, untouched;
- the encoder-orientation convention and the final `setOrientationHint` are
  preserved.

After it, every intermediate agrees:

```
shard=0  1920x1080 rot=90 level=2048 csd0=23:814431d8 csd1=8:3d1ba5
shard=1  1920x1080 rot=90 level=2048 csd0=23:814431d8 csd1=8:3d1ba5
shard=2  1920x1080 rot=90 level=2048 csd0=23:814431d8 csd1=8:3d1ba5
```

byte-identical codec-specific data included, so the sample copy is now a copy of
compatible streams rather than a reinterpretation.

### A guard, so it cannot silently return

Concatenation now compares every part against the first — dimensions, rotation,
MIME, profile, level, colour range/standard/transfer, and codec-specific data
byte for byte — and refuses by clip name rather than copying samples under
another shard's metadata. "clip 3 encoded a different width (960) than clip 1
(1920)" is actionable; a corrupt picture halfway through a video is not.

### Both overlays, both seams

```
t=7.0    amber=   0 .   magenta=  0 .
t=8.5    amber=1465 S   magenta=  0 .
t=9.5    amber=1465 S   magenta=  0 .
t=10.5   amber=1481 S   magenta=  6 .     (past the first seam)
t=11.5   amber=1484 S   magenta=505 H     (overlap)
t=12.5   amber=   0 .   magenta=501 H
t=13.5   amber=   0 .   magenta=445 H     (past the second seam — was 0)
t=14.5   amber=   0 .   magenta=443 H     (was 0)
t=14.9   amber=   0 .   magenta=443 H
t=15.5   amber=   0 .   magenta=  0 .
```

Both overlays are drawn through their complete half-open spans, across both
seams. Coded dimensions and rotation are unchanged: 1920×1080 with rotation −90,
displaying as the project's 1080×1920.

The six magenta-ish pixels at 10.5 s are noise from a deliberately permissive
threshold — 6 against 129,600, where a present overlay reads 443 or more. It is
recorded rather than tuned away, because a threshold adjusted until the answer
looks right is not a measurement.

The output grew from 5.6 MB to 8.2 MB, which is what encoding the third clip at
full resolution instead of quarter area costs.

### The CSD check is deliberately conservative

Concatenation compares codec-specific data **byte for byte**. Two encoders can
emit semantically equivalent SPS/PPS that differ in bytes — VUI ordering,
optional fields, trailing bits — so this can refuse a concatenation that would
in fact have decoded correctly.

That is the intended trade for now: a false refusal is a named error a person
can act on, while a false accept is a file that declares one format and contains
several, which is silent and reaches the user. The measured failure was of the
second kind.

It should be verified on a second encoder and a second device before being
relaxed, and any relaxation must compare parsed SPS/PPS semantics rather than
widening the byte comparison. Not weakened during this gate.

## Text acceptance — the run

Diagnostics off except for the two refusal cases, which need the injected faces.

### Boundary frames, with accurate seeking

The first attempt read both overlays one frame early at each edge. That was the
probe: `ffmpeg -ss` **before** `-i` seeks to a keyframe, so the decoded frame is
not the one asked for. Seeking after `-i` decodes to the exact frame:

```
sunrise [8.000, 12.000)              hills [11.000, 15.000)
  7.966  amber=   0   not due          10.966  magenta=  6   noise floor
  8.000  amber=1465   entry            11.000  magenta=516   entry
  8.033  amber=1465                    11.033  magenta=512
 11.933  amber=1484                    14.933  magenta=443
 11.966  amber=1484   last visible     14.966  magenta=443   last visible
 12.000  amber=   0   exit             15.000  magenta=  0   exit
```

Entry inclusive, exit exclusive, at frame precision, for both overlays across
both seams. The apparent offset was entirely a seek artefact — the same trap
already recorded once in these notes for a different measurement.

### Placement parity, display space against the document

```
                measured centroid      document
sunrise   y     0.2848                 0.28
hills     y     0.7208                 0.72
hills     x     0.560                  0.58
```

Both overlays land where the project places them, carrying a non-identity
scale and rotation through the export. `sunrise` is left-aligned inside a 0.95
box, so its glyph centroid is not its placement centre and is not compared.

At `t=11.500` — inside the overlap, away from both seams — both are drawn, and
the native trace shows them issued in z order, `sunrise` then `hills`.

### Resource invalidation

Using the export plan's own checksums rather than a diagnostics counter:

```
baseline            text_sunrise 426008 3571640166   text_hills 305976 1750166857
after a retime      text_sunrise 426008 3571640166   text_hills 305976 1750166857
after a text edit   text_sunrise 426008   95156724   text_hills 305976 1750166857
```

A retime reuses the prepared resource exactly; a same-id content edit changes it,
and changes only the overlay that was edited.

### One sidecar per overlay

`resources: 2, pending: [], invalid: [], segments: 8` — two overlays, eight
scene segments, two sidecars.

### Lifecycle

| | result |
|---|---|
| Cancel during export | `Export cancelled`; ledger `created 2, released 2, live 0` |
| Retry in the same process | completes; ledger `created 4, released 4, live 0` |
| Save | `Pictor-20260910-004411.mp4` in `Movies/Pictor` |
| Share | chooser opened on the saved item |

### A defect found by the refusal gate

The **missing**-font case reported `pending` with the message *"is still
preparing"*, for a face that will never arrive. `prepareExport` treated "no
prepared entry" as a wait without consulting the rejected record, so the only
action left to a person was to retry indefinitely.

Both states leave an overlay with no prepared entry, which is why they were
indistinguishable. The rejected record already held the gate's reason, so the
fix is a lookup before the pending branch:

```
invalid: [{ overlayId: 'gate_gate-rejecting_2', kind: 'text',
            reason: "font 'gate-rejecting' is unavailable" }]
pending: []
failure: rejected — "overlay 'gate_gate-rejecting_2' (text): font 'gate-rejecting' is unavailable"
ledger : created 2, released 2, live 0
```

The still-loading face continues to report `pending`, which is correct — that
one *is* worth waiting for.

**One qualification on "before staging".** The refused overlay is never staged
and no native export work begins. Its ready siblings *are* staged first and then
released, so the ledger shows `created 2` on a refused run and settles at
`live 0`. That is the honest description: nothing leaks, but the refusal is not
detected before every sidecar is written.

### Qualification 1 closed: preflight before staging

The refusal was correct but late. A single pass that staged as it went wrote
sidecars for every overlay it reached before the one that refused — released
afterwards, so nothing leaked, but rasterised, encoded and written for an export
that was never going to happen. Worse, *whether* any were written depended on
the order the segments happened to name the overlays in.

Preparation is now two passes. Preflight collects every distinct overlay,
captures each renderer's revision, and asks `measure` — which answers ready,
pending or invalid from what the renderer already knows, without producing
bytes. Staging runs only if the whole batch preflights clean, and the captured
revisions are rechecked afterwards: a font arriving mid-staging would otherwise
give a batch with one overlay rasterised before the change and another after it,
each valid and the pair inconsistent. That case releases everything staged and
refuses by name rather than mixing revisions.

On device, with two ready overlays and one refusing:

```
ready siblings + PENDING   staged 0   pending ['gate_gate-deferred_2']   invalid []
                           ledger created 0, released 0, live 0
ready siblings + MISSING   staged 0   pending []
                           invalid ["font 'gate-rejecting' is unavailable"]
                           ledger created 0, released 0, live 0
```

`created 0`, not "created then released". A terminal refusal is still reported
as invalid and a genuinely loading face still as pending.

The fully ready export is unchanged — the same two sidecars across seven
segments with identical CRCs:

```
text_sunrise 426008 3571640166
text_hills   305976 1750166857
ledger created 2, released 2, live 0
```

One existing test had to change with the contract. It asserted that a
duplicate-resource-id collision still left one staged resource, which was the
stage-as-you-go behaviour showing through; the program path now stages none. The
scene-level `prepareOverlayExports` is untouched and keeps its old assertion.

## Music fixtures

`apps/example/android/` is generated by prebuild and gitignored, so every raw
fixture is local-only — the video ones included. These are the audio ones, and
these are the commands that make them. Synthetic tones, never real media.

```
cd apps/example/android/app/src/main/res/raw

# 30 s AAC in an m4a. Track MIME is audio/mp4a-latm, not the container's
# audio/mp4 — the probe reads the track, and the allow-list accepts both.
ffmpeg -y -f lavfi -i "sine=frequency=440:duration=30:sample_rate=44100" \
  -c:a aac -b:a 128k music_a.m4a

# 20 s MP3: a different container and a different track MIME (audio/mpeg).
ffmpeg -y -f lavfi -i "sine=frequency=660:duration=20:sample_rate=44100" \
  -c:a libmp3lame -b:a 128k music_b.mp3

# An m4a carrying only cover art. Reported by a picker exactly like a song,
# and it contains no audio at all.
ffmpeg -y -f lavfi -i "color=c=blue:s=64x64:d=1" \
  -c:v mpeg4 -frames:v 1 -f mp4 cover_only.m4a
```

`cover_only` is the one worth keeping. It is what forced the refusal order in
`acceptAudioSource`: a probe reports the *track's* MIME, so a file with no audio
track has no audio MIME either, and checking the format first told a person that
their ordinary `.m4a` was "not a supported audio format" when the truth was that
it held nothing but a picture. Measured on the Pixel 7:

| fixture | track MIME | duration | track | seekable | outcome |
|---|---|---|---|---|---|
| `music_a` | `audio/mp4a-latm` | 30.000 s | yes | yes | accepted, trimmed to the room left |
| `music_b` | `audio/mpeg` | 20.036 s | yes | yes | accepted, trimmed to the room left |
| `cover_only` | *(none)* | 0.040 s | no | no | refused: has no audio track |
| *(missing file)* | — | — | — | — | probe fails: `Failed to instantiate extractor` |
