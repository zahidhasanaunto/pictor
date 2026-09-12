# Milestone 7 — core editing-tool capability matrix and plan

Audit of what Pictor's Post and Story editors can do today, what is missing, and
how the missing pieces would be built. **No code has been written for this
milestone**; this document exists for review before any is.

## Research status — resolved

The gap flagged in the first draft of this document has been closed. Instagram's
**post** editor has now been studied empirically and the results are in
[`photo-editor-ux.md`](./photo-editor-ux.md): tool inventory, Lux tone curves on
two probes, tilt-shift falloff, and the Adjust tool's geometry model, value
readout, reset affordance and cover behaviour.

Three of the reviewer's decisions are **confirmed by measurement** rather than
assumed:

- **Lux is image-dependent.** The same slider position produces opposite
  highlight behaviour on a well-exposed probe (highlights pulled *down*) and a
  dark flat probe (highlights pushed *up*). The analyzer-plus-scalar model is
  correct.
- **Reset is per-adjustment**, shown inline as a value pill with a ✕ that clears
  only that adjustment.
- **Perspective auto-covers.** At maximum vertical correction every canvas
  corner still reads image content; no background is exposed.

One finding is **stronger than the plan assumed**: Instagram treats straighten
and both perspective axes as a single geometric family sharing one ruler dial —
which supports the unified cover calculation directly rather than by analogy.

What remains unmeasured is recorded as open questions at the end of the research
document, and is reflected in the acceptance criteria below.

## Capability matrix

### Complete — in the document model, rendered, and reachable from the default UI

| Capability | Owner | Notes |
| --- | --- | --- |
| brightness, contrast, saturation, warmth, tint, exposure, fade | core → skia colour matrix | One composed matrix product; each is a provable no-op at 0 |
| highlights, shadows, vignette, grain | skia effects shader | Single pass, skipped entirely when all four are 0 |
| structure, sharpen | skia convolution shader | 3×3, sample step scales with render scale |
| LUT filters + intensity | core `LutRef` → skia runtime shader | Intensity mixes original↔graded in-shader |
| Crop, aspect presets, 90° rotate, straighten | core geometry → skia | Straighten rotates about the crop centre with cover scaling |
| Draw (5 brushes), stickers, layers, layout | core + skia + ui | |
| Text composition | Milestone 6 | Full-screen composer, one undo entry per session |
| Export, thumbnails | skia | Same `renderDocument` as preview |

All 13 adjustment keys are in `ALL_ADJUSTMENTS`, all are implemented in the
renderer, and `AdjustPanel` iterates `registry.adjustments` — so **every existing
adjustment is already reachable** through both the public API and the default UI.
That part of the brief is satisfied by the current code; the audit below records
it rather than proposing work.

### Adjust UI parity — mostly met

| Requirement | Status |
| --- | --- |
| Centered sliders | ✅ `centered` with a ±0.05 detent |
| Value feedback | ✅ header label plus a floating value label on the thumb |
| Cancel / Done | ✅ from `ToolPanelHost` |
| One undo entry per session | ✅ **verified**: batches nest by depth, so the per-drag `beginBatch`/`endBatch` inside a tool session decrements to 1 and only the session's own `endBatch` pushes |
| Per-adjustment reset | ❌ **missing** — no control returns one adjustment to 0 |

### Partial — capability exists but is not reachable

| Capability | Gap |
| --- | --- |
| Horizontal / vertical flip | `Transform.flipX/flipY` are in the contract and honoured by every renderer and by hit-testing, but **no UI exposes them**. Reachable today only by dispatching `layer/transform` by hand. |

### Missing — required by this milestone

| Capability | Document model needed | Render stage |
| --- | --- | --- |
| Lux / auto-enhance | `ColorPipeline.lux` — intensity **plus stored analysis** | colour, driven by the stored analysis |
| Shadow / highlight colour tint | new field — a number cannot carry a colour | colour, after the matrix |
| Tilt shift (radial + linear) | new field on `ImageLayerData` | new blur pass, after colour |
| Perspective (vertical + horizontal) | new field on `ImageLayerData` | geometric, **before** crop |

### Intentionally excluded

Video and timeline, AR and face effects, cutout/segmentation, music,
`customShader` execution, collaboration and a web renderer — all listed as out of
scope for v1 in CLAUDE.md and unchanged by this milestone.

## Design of the missing tools

### Lux — analyzer plus editable scalar

Measurement showed Lux is **image-dependent**, so a fixed-proportion slider is
ruled out. Two layers, per the reviewer's decision:

**Analyzer.** A pure, deterministic function from image statistics to a proposed
correction. It cannot live in core — core decodes no pixels and depends on no
Skia (invariant 5) — so core defines the *contract* and an adapter provides the
implementation:

```
LuxAnalysis  = { shadowLift, highlightRecovery, ... }   // normalized, serializable
LuxAnalyzer  = (stats: ImageStatistics) => LuxAnalysis  // pure, injectable
```

`@pictor-sdk/skia` supplies the histogram/statistics gathering and an analyzer built
on it; a host may inject its own. Core stays renderer-free.

**Stored result.** The document holds **both** the scalar intensity and the
analysis it was computed against:

```
ColorPipeline.lux?: { intensity: number /* 0..1 */, analysis: LuxAnalysis }
```

Storing the analysis is what makes reopening and exporting stable: the look
cannot drift because a later analyzer version, a different decode or a resized
preview produced different statistics. Export uses the stored analysis, never a
fresh one. Intensity blends from the unmodified image toward the analysed target,
so `0` is an exact no-op.

**Slider shape.** One-directional `0..1`, resting at zero — measured as
Instagram's shape, and *not* the centred adjustment slider.

### Shadow and highlight tinting

`tint` already exists but is a green↔magenta white-balance shift, not a colour
cast. Tinting needs a colour *and* a strength, which a single `-1..1` number
cannot express, so this cannot be an `AdjustmentKey`.

**Model.** `ColorPipeline` gains an optional
`tinting?: { shadows?: { color, strength }, highlights?: { color, strength } }`
with `strength` normalized `0..1`. Rendered in the effects pass, which already
computes a luminance mask for highlights and shadows — the same mask selects
where each tint applies, so no new pass is needed.

### Tilt shift

**Model.** `ImageLayerData` gains
`tiltShift?: { mode: 'radial' | 'linear', x, y, radius, feather, rotation, blur }`
— all normalized, `x`/`y` in 0..1 of the document, `radius`/`feather`/`blur` as
fractions of document width, `rotation` in radians. Resolution-independent by
construction, so preview and export agree.

**Render.** A new pass after the colour pipeline: blur the layer, then composite
sharp-over-blurred through a mask the shader computes from the same normalized
parameters. Skipped entirely when `blur` is 0, exactly as the effects pass is.

**Gesture.** A dedicated surface, following the media surface's hard-won rules:
one recognizer set composed with `Race` (never `Exclusive` against a tap — that
mistake cost several rounds in Milestone 5), origins captured at `onStart` so
touch slop does not jump the focus, commit-on-settle inside the tool's batch.

### Perspective

**Model.** `ImageLayerData` gains `perspective?: { vertical: number, horizontal: number }`,
each `-1..1`.

**Render.** A geometric transform applied **before** crop, so the crop window
still selects from the corrected image — the order the crop tool's maths already
assumes. Implemented as a 4-point homography on the image quad.

**Cover.** Confirmed by measurement that Instagram auto-covers: at maximum
vertical correction no background is exposed. Pictor will do the same, and — per
the reviewer's direction and supported by the observation that Instagram drives
straighten and both perspective axes from one control — with a **single unified
cover calculation** over the composed transform, not `straightenCoverScale`
multiplied by a separate perspective zoom.

**Spike first.** Before the document types are fixed, prototype and record:
extreme values at both ends of both axes; numerical stability of the homography
near degeneracy; the inverse mapping used by hit-testing; preview↔export parity
at 1× and 4×; and interaction with an existing crop. This is the riskiest part of
the milestone, and the per-line text fill spike is the precedent.

#### Spike results

Run as plain arithmetic in Node, so the answers do not depend on Skia being
reachable. It earned its keep immediately: **the first version failed the parity
check.**

*Parity — the finding that mattered.* With the perspective divide as a fixed
pixel constant, the same correction came out *stronger at export scale than at
preview scale* — the cover scale differed at 1× and 4×, and at 4× it went
degenerate outright. Making the viewer distance relative to the document width
fixed it: the two now agree to 12 decimal places. This would have shipped as a
broken export and been very hard to attribute after the fact.

*Range.* Cover zoom by correction angle on a 4:5 document:

| degrees | vertical | horizontal | both |
| --- | --- | --- | --- |
| 5 | 1.05 | 1.04 | 1.09 |
| 10 | 1.11 | 1.09 | 1.19 |
| **15** | **1.18** | **1.15** | **1.30** |
| 20 | 1.26 | 1.22 | 1.42 |
| 30 | 1.47 | 1.41 | 1.72 |

±15° chosen: past it the auto-cover eats more of the frame than the correction
is worth. The one dial reading measured on the reference was 4.9°, well inside.

*Degeneracy — there isn't any.* The homography's minimum `w` never approaches
zero, even at 89° (0.4566). The quad stays well-conditioned far beyond anything
usable, so **the range limit is a quality choice, not a numerical one** — worth
knowing, because it means the clamp exists for taste and can be retuned freely.

*Inverse.* Worst round-trip error over the whole document, at 5°, 15° and 30°:
**2.5 × 10⁻¹³ px**. Hit-testing can invert the render matrix directly.

*Cover holds.* Sampling 200 points along each document edge, at every
combination of extreme perspective and straighten tested, no point fell outside
the transformed quad.

*Composition.* One cover calculation over the composed transform is strictly
cheaper than multiplying separate zooms, and — checked afterwards — reproduces
the existing `straightenCoverScale` **exactly** for pure rotation, so replacing
it changes no already-straightened document.

## Schema and compatibility

Every addition is an **optional field or an added union member**, so existing
serialized documents load unchanged and round-trip. Per CLAUDE.md's standing
practice a `SCHEMA_VERSION` bump ships with a migration and a fixture test even
when the migration is an identity, so that old documents are provably covered.

CLAUDE.md invariant 7 requires approval for *changing or removing* existing
shapes. Nothing here does that — but `AdjustmentKey` gaining `'lux'` and
`ColorPipeline` gaining `tinting` are contract changes worth calling out
explicitly rather than slipping in.

## Order of work — individually reviewed slices

Each slice ships with its own conventional commits, tests, README tracker update,
device verification where applicable, and all five checks green.

| # | Slice | Schema change? |
| --- | --- | --- |
| 1 | Instagram photo-tool research and finalized specification | — *(this slice)* |
| 2 | Reset and flip UI | No |
| 3 | Lux | Additive `ColorPipeline.lux` — **no version bump**, see below |
| 4 | Shadow/highlight tinting | Additive `ColorPipeline.tinting` — **no version bump** |
| 5 | Tilt shift | Additive `ImageLayerData.tiltShift` — **no version bump** |
| 6 | Perspective — spike, then implementation | Additive `ImageLayerData.perspective` — **no version bump** |

**Schema-version policy** (per the reviewer's direction): a `SCHEMA_VERSION` bump
lands only where the serialized shape or its *interpretation* actually changes —
not merely because new UI exists. Every field above is optional and additive, so
old documents load and round-trip unchanged; a bump is warranted only if a
default has to be reinterpreted, and each slice must state which case it is
rather than bumping reflexively.

## Acceptance criteria

Per slice, in addition to the standing test list:

**Reset and flip.** Reset affects only the active adjustment and stays inside the
current session transaction — it is not its own undo entry. Flip is a public
library control, works on transformed and cropped media, and leaves gesture and
hit-test geometry in agreement with the rendered result.

**Lux.** Intensity `0` is a bit-exact no-op. The analyzer is pure and
deterministic: the same statistics give the same analysis. The stored analysis is
what renders, so reopening a document or exporting it cannot change the look —
tested by rendering with a deliberately different analyzer injected and asserting
the output is unchanged. Preview and export agree at 1× and 4×.

**Tinting.** Zero strength is an exact no-op. Shadow and highlight tints are
independently addressable and do not contaminate each other's tonal range.

**Tilt shift.** `blur: 0` skips the pass entirely. The focus centre is
bit-identical to the unblurred image. Falloff is monotonic outward. Gestures
follow the media surface's rules: composed with `Race`, origins captured at
activation, commit on settle inside the tool batch — no `Exclusive`-against-tap.

**Perspective.** Zero is an exact no-op. No background is exposed anywhere in the
supported range, at any straighten angle, with or without a crop — asserted by
sampling the frame edges, which is how it was measured on Instagram. Hit-testing
uses the same transform as rendering.

## Verification plan

Per capability: zero/default is an exact no-op; clamping; one undo entry per
session; Cancel restores document *and* selection; unmount rollback; shader/math
fixtures; 1× preview vs 4× export parity; serialization round-trip.

Device (release APK, Pixel 7) across portrait, landscape, square, large, remote,
normalized HEIF and EXIF-rotated fixtures: real-finger response, no gesture-start
delay, transactional Cancel/Done/undo/redo, stability while zooming, preview↔export
parity, bounded memory across repeated sessions, no blank canvases or silent asset
failures. Quantitative parity and frame timing recorded, as in Milestones 5 and 6.

A boundary test asserting the example contains no editor implementation logic will
be added alongside slice 1 and kept green throughout.

## Questions from the first draft — all now answered

1. **Instagram research** — done; see [`photo-editor-ux.md`](./photo-editor-ux.md).
2. **Lux model** — analyzer plus editable scalar, and measurement confirms Lux is
   image-dependent, so the fixed-proportion alternative is ruled out.
3. **Perspective cover** — auto-cover, with one unified calculation. Confirmed as
   Instagram's behaviour by corner sampling.
4. **Scope** — six individually reviewed slices, as tabulated above.

## Renderer-chain coverage

The vitest suites are pure maths in plain Node and stop at the boundary where
Skia image filters are composed. A real bug lived on the other side of it
undetected through slices 1–3: the effects pass chained through Skia's
single-child `MakeRuntimeShader`, so **any** matrix + effects combination
rendered the image completely unfiltered, while every stage alone was correct.

Slices 4–6 each add a stage to that same chain, so the gap is closed first. The
example app carries a **Pipeline Check** screen — a generated fixture, nine
cases (each stage alone, matrix + effects, LUT + matrix + effects, effects +
convolution, the full chain), rendered at preview and export scale through the
same `renderDocument` and sampled at documented points, with the screen checking
its own expectations and reporting PASS/FAIL.

Run it on a release device build after any change to the filter chain, and add a
case whenever a stage is added. It is validated in both directions: PASS 9/9 on
the fixed code, FAIL 3/9 with the bug reintroduced.

## Remaining uncertainty, carried into the slices

- Lux correction **magnitude** on real photographs is uncalibrated: both probes
  were synthetic and already well-formed. Slice 3 should tune magnitude against a
  generated image with genuinely clipped shadows, and state the tuning basis.
- Tilt-shift **blur radius and feather width** in absolute terms are uncalibrated
  for the same reason. Slice 5 needs a finer, higher-contrast probe.
- **Perspective range endpoints** were not measured; only one dial position
  (`4.9°`). Slice 6's spike should establish a defensible range.
- **Linear tilt-shift** gestures (band width, rotation, repositioning) were not
  exercised. Slice 5 needs either a follow-up pass or a first-principles spec.
- The **`Color`** tool was never opened. **Resolved for slice 4 by specifying
  from first principles instead**, which the plan allowed. Two reasons: a second
  measurement pass meant navigating a personal Instagram feed again, and unlike
  Lux — where "is the correction image-dependent?" was a real architectural fork
  that measurement settled — tinting has no comparable unknown. A colour plus a
  strength applied through a luminance mask is ordinary colour grading, and the
  one thing a measurement would have added, the swatch palette, is exactly what
  the constraints forbid copying.