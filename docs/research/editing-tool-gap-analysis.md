# Milestone 7 — core editing-tool capability matrix and plan

Audit of what Pictor's Post and Story editors can do today, what is missing, and
how the missing pieces would be built. **No code has been written for this
milestone**; this document exists for review before any is.

## A research gap to settle first

The brief says to compare against "the current Instagram editors already
researched". That research covers the **Story composer only**
([`story-editor-ux.md`](./story-editor-ux.md), Milestone 1): canvas, overlay
gestures, snapping, drag-to-delete, session lifecycle.

There is **no empirical study of Instagram's photo-editing tools** — no
measurements of Lux behaviour, tilt-shift interaction, perspective ranges or
adjustment response curves. Three of the four required gaps below are photo
tools. "Match interaction quality and behavior" cannot be verified against
research that does not exist.

**Recommendation.** Run a photo-editor research pass before implementing tilt
shift and perspective, using the method already established: Pixel 7, generated
probe fixtures, screen recording, landmark measurement. Roughly the same shape as
the Story pass. Alternatively, specify these tools from first principles and drop
the Instagram comparison for them — cheaper, and defensible, but then "matches
Instagram" is not a claim we can make.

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
| Lux / auto-enhance | new adjustment key | colour matrix + effects |
| Shadow / highlight colour tint | new field — a number cannot carry a colour | colour, after the matrix |
| Tilt shift (radial + linear) | new field on `ImageLayerData` | new blur pass, after colour |
| Perspective (vertical + horizontal) | new field on `ImageLayerData` | geometric, **before** crop |

### Intentionally excluded

Video and timeline, AR and face effects, cutout/segmentation, music,
`customShader` execution, collaboration and a web renderer — all listed as out of
scope for v1 in CLAUDE.md and unchanged by this milestone.

## Design of the missing tools

### Lux

**Not** a hidden auto-contrast. The brief requires *deterministic and adjustable*
output, so Lux is a single normalized `-1..1` adjustment that drives a fixed
combination of existing operations — a shadow lift, a highlight recovery, a mild
structure gain and a small saturation gain, all in fixed proportion. Deterministic
because the proportions are constants, not image statistics; adjustable because it
is an ordinary slider; and reversible because it is one value in the document.

If image-dependent auto-enhance is wanted later, it belongs in a separate
`analyze()` API that *proposes* adjustment values the user can then edit — the
document would still store plain adjustments, never a "magic" flag.

**Model.** `AdjustmentKey` gains `'lux'` (additive to a union). No new field.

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

**Consequence to decide.** Correcting perspective necessarily exposes empty
corners. Instagram scales the image up to cover them. That means perspective
changes the effective cover scale, which interacts with the existing
`straightenCoverScale`. This is the single riskiest part of the milestone and I
would want to prototype it before committing to the model — the same way the
per-line text fill was spiked in Phase 2.

## Schema and compatibility

Every addition is an **optional field or an added union member**, so existing
serialized documents load unchanged and round-trip. Per CLAUDE.md's standing
practice a `SCHEMA_VERSION` bump ships with a migration and a fixture test even
when the migration is an identity, so that old documents are provably covered.

CLAUDE.md invariant 7 requires approval for *changing or removing* existing
shapes. Nothing here does that — but `AdjustmentKey` gaining `'lux'` and
`ColorPipeline` gaining `tinting` are contract changes worth calling out
explicitly rather than slipping in.

## Proposed order of work

Each slice is independently shippable, with tests and all five checks green.

1. **Reset control + flip UI.** Closes the two "reachable" gaps. Small, no schema
   change, no new rendering. Good first slice because it exercises the tool
   session and gesture routing without new maths.
2. **Lux.** One adjustment key, fixed proportions, matrix + effects. Pure maths,
   fully unit-testable, no new pass.
3. **Shadow/highlight tinting.** Extends the existing effects shader with the
   luminance mask it already computes.
4. **Tilt shift.** New pass, new gesture surface. The largest UI slice.
5. **Perspective.** Spike first, then implement. The riskiest, so last.

Steps 4 and 5 are where the missing Instagram research bites; I would rather
settle that question before starting step 4 than discover mid-implementation that
"matches Instagram" is unverifiable.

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

## Open questions for the reviewer

1. **Instagram research for photo tools** — commission the pass, or specify tilt
   shift and perspective from first principles and drop the comparison claim?
2. **Lux** — is a deterministic fixed-proportion slider the intended reading of
   "deterministic, adjustable output", or is an image-analysing `analyze()` that
   proposes editable values wanted as well?
3. **Perspective cover behaviour** — auto-scale to hide exposed corners (matching
   Instagram), or leave them and let the existing background fill show?
4. **Scope** — five slices is a large milestone. Is it acceptable to land and
   review them individually rather than as one?
