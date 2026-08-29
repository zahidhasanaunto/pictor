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

Latest stable is **1.11.0**, all modules moving together.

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

**No Media3 type crosses Pictor's public API** — not in `@pictor/video-core`,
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
