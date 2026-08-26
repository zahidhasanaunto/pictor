# Story interaction — capability and gap analysis

Audit of `@pictor/core`, `@pictor/skia`, `@pictor/ui` and `apps/example`
against the behaviour recorded in [`story-editor-ux.md`](./story-editor-ux.md)
and the Milestone 1 requirements.

Milestone decisions are **now** (in Milestone 1) or **defer**.

> **Status, updated for Milestone 2.** Milestone 1 (Story overlay direct
> manipulation) shipped; §1 below is kept as the historical audit that drove it,
> with each row resolved. §4 and §5 are new and define Milestone 2 (Story
> base-media interaction).

## 1. `LayerGestureSurface` audit (Milestone 1 — resolved)

The state that drove Milestone 1, and how each row was closed in
`packages/ui/src/gestures/LayerGestureSurface.tsx`:

| Capability | State then | Resolution |
| --- | --- | --- |
| Simultaneous focal pinch + rotate + pan | ⚠️ partial | ✅ Composed by `composeLayerGesture` in core, about the gesture centroid; the UI-thread twin is held to it by a parity test |
| Stable transition when pointer count changes | ❌ broken | ✅ Every recognizer value is read relative to an origin captured at the last re-base, and the frame re-bases whenever the pointer count changes |
| Centre / edge / rotation snapping | ⚠️ partial | ✅ Applied live during the gesture with release hysteresis, and published as snap state that drives the guide overlay |
| UI-thread-only preview updates | ✅ | Unchanged — shared values through `previewTransforms` |
| One history commit after settling | ⚠️ fragile | ✅ The `setTimeout` debounce is gone; the document is written exactly once on settle, and not at all when the transform is unchanged |
| Drag-to-delete | ❌ missing | ✅ Circular target with a hover state, deleting only on release over it; undoable, unlike the studied app |
| Selection switching | ⚠️ partial | ✅ The top-most eligible layer under the finger is grabbed directly — no select-then-drag step |
| Locked layers | ✅ | Unchanged — locked layers are never hit-test candidates |
| Text / sticker natural-size geometry | ✅ | Unchanged — renderer and `layerBoxPx` share one formula |
| Cancel / Done transactions | ❌ missing | ✅ Provided generically by `ToolPanelHost`: a tool session opens a batch, Done commits it, Cancel and unmount roll it back |

## 2. Capability matrix

| # | Instagram behaviour | Pictor today | Package | Missing work | Test strategy | Decision |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Focal pinch keeps the point under the fingers [INF] | ✅ shipped — `composeLayerGesture` | core | Promote one shared `composeLayerGesture()` for pan+pinch+rotate | Pure: assert the focal doc-point maps to the same doc-point after | **now** |
| 2 | Pan, pinch, rotate compose in one gesture [INF] | Composed but untested | core + ui | Pure composition function; ui only wires it | Pure: apply all three, compare against a hand-built matrix | **now** |
| 3 | Lifting one finger does not jump [INF] | ✅ shipped — generation-free re-base on pointer change | ui | Re-base the gesture frame whenever pointer count changes | Pure: `rebase()` invariant — transform before == after | **now** |
| 4 | Min / max scale | `profile.interaction.layers.minScale/maxScale` | core | Keep; add rubber-band resistance past the limits | Pure: clamp + resistance monotonicity | **now** |
| 5 | Centre guide line at canvas centre [OBS] | ✅ shipped — `InteractionGuides` | ui | Guide overlay + live snap state | UI: snap state → guide visibility | **now** |
| 6 | Snap threshold tight (~6–13 px ≈ 2–5 dp) [OBS] | `CENTER_SNAP_THRESHOLD = 0.02` (≈21 px @1080) fixed | core | Make thresholds configurable through the profile | Pure: threshold boundary cases | **now** |
| 7 | Rotation snap at 0/90/180/270 [INF] | `snapRotation` correct, applied only at commit | core + ui | Apply live; add release hysteresis | Pure: engage/release asymmetry | **now** |
| 8 | Drag-to-delete with hover state [OBS] | ✅ shipped | core + ui | Pure target hit-test in core; target UI + hover in ui | Pure: hit test in/out; UI: delete only on release over target | **now** |
| 9 | Composer UI hides during drag [OBS] | ✅ shipped — hidden by opacity so canvas metrics hold still | ui | Drive chrome visibility from interaction state | UI: state flag flips | **now** |
| 10 | No persistent selection chrome [OBS] | Selection chrome drawn when selected | skia | Make chrome opt-in per profile | Render-path unit already covers `!isExport` | **now** (flag only) |
| 11 | Delete is final [OBS] | Pictor has undo | core | Nothing — Pictor's history is a deliberate superset | Pure: undo restores a deleted layer | **now** |
| 12 | Layer pickup feedback ≈5% shrink [OBS] | None | ui | Optional; low value | — | **defer** |
| 13 | Media fit-to-width + derived background fill [OBS] | Story media is created with the Post `cover` fit and has no background | core + skia | Fit-to-width placement; profile-driven derived background inside `renderImageLayer` | Pure geometry tests; renderer source/config tests | **Milestone 2** |
| 14 | Media pinch independent of overlays [OBS] | The base image is excluded from overlay gestures (`excludeBaseImage`) and nothing else can move it | core + ui | Story media gesture surface plus explicit routing | Pure geometry tests; routing tests independent of the example | **Milestone 2** |
| 15 | Text session: left size slider, font pills, fill toggle [OBS] | `TextPanel` exists with fill/align | ui | Keyboard coordination while dragging | UI: editing session opens/closes cleanly | **now** (coordination only) |
| 16 | Sticker tray with search [OBS] | `StickerPanel` renders a host-supplied catalog | ui | Original demo sticker assets in the example | — | **now** (assets) |
| 17 | Interactive stickers (poll, questions, …) [OBS] | — | — | Out of scope for a library | — | **defer** (plugin territory) |
| 18 | Discard / Save draft / Keep editing [OBS] | ✅ tool sessions are transactional via `ToolPanelHost`; `drafts.ts` remains available to hosts | core + ui | — | — | done |
| 19 | Drawing must not steal layer gestures | `DrawingSurface` swaps in when `activeTool === 'draw'` | ui | Keep; add a regression test | UI: routing by active tool | **now** |

## 3. Architectural decisions

**No second render path.** Guides and the delete target are ordinary React
Native views overlaid on `<EditorCanvas>`, *not* Skia nodes inside
`renderDocument`. They are therefore structurally incapable of reaching an
export, which is stronger than an `isExport` check, and it keeps invariant 1
untouched.

**Geometry lives in core.** All gesture math — composition, focal zoom,
clamping, resistance, snapping with hysteresis, delete-target hit testing — is
pure, normalized and Node-testable in `@pictor/core`. `@pictor/ui` owns only
Gesture Handler wiring and presentation. This keeps the split the architecture
already mandates and makes the required tests pure geometry tests.

**One gesture frame, re-based on pointer changes.** The fix for the
pointer-transition jump is to treat every change in pointer count as the end of
one gesture frame and the start of another: capture a fresh base from the
*current live transform* and reset the recognizer deltas. The layer's on-screen
transform is unchanged across the re-base, so there is no visible jump, and the
whole interaction still commits as a single history entry.

**Slop.** Instagram leaves ≈24 px of uncompensated slop [OBS]. Pictor will not
copy that: Gesture Handler reports translation from the touch-down point, so the
layer stays under the finger. Deliberate difference, recorded in §5 of the
research doc.

## 4. Milestone 2 — Story base-media interaction

> **Delivered.** All eight acceptance criteria below are met and verified on a
> Pixel 7 release build; see the milestone tracker in the README for the
> measurements and the remaining limitations.

### What the audit found

| Question | Finding |
| --- | --- |
| How is the base image distinguished? | Bottom-most layer that is an `image` — index `0` with `type === 'image'`. `isDirectManipulationLayer` encodes exactly that, and `@pictor/ui`'s `useBaseImageLayer` finds the same layer for the filter/adjust/crop tools. |
| Why is it excluded from overlay gestures? | `STORY_PROFILE.interaction.layers.excludeBaseImage = true`. Without it, dragging anywhere on the canvas would move the photo, because the base image covers every point and would win every hit test. |
| What can be reused from Post crop? | The *shape* of `CropGestureSurface`: shared-value pan/pinch/rotate, focal zoom, rubber-band resistance, `withTiming` settle, double-tap zoom, rotation-aware bounds. Its bounds/resistance maths is re-derived inline in the worklet rather than shared with core, and it re-bases only when all recognizers end — so it still carries the pointer-transition jump that Milestone 1 fixed for overlays. It is reused as a *model*, not extended in place, so the Post surface is not destabilised. |
| Can the existing model represent Story media positioning? | **Yes, with no public document-type change.** Position, zoom and rotation are exactly `Transform.{x, y, scale, rotation}` on the base image layer. `crop` and `straighten` stay untouched: Story positioning is not cropping — the canvas clips, and the source is never rewritten. |
| Is additive configuration needed? | Yes, and only additive: an `interaction.media` block on `EditorProfile` (fit mode, scale limits, rotation, resistance, double-tap, settle, background), plus a `media` tool id in `STORY_PROFILE.tools`. No existing shape changes. |
| How do Cancel/Done work? | Already generic. `ToolPanelHost` opens `history/beginBatch` when a tool with a panel activates, `Done` → `endBatch`, `Cancel` → `cancelBatch`, and unmount/tool-switch → `cancelBatch` unless finalised. A `media` tool with a panel inherits all of it; no second transaction system is needed. |
| How can the background stay on one render path? | `EditorRegistry` carries `profile`, and the renderer receives the registry. So `renderImageLayer` can read `registry.profile.interaction?.media?.background` and draw the fill itself. One layer, one source, one cache entry, no document flag — and because preview and export share the renderer, they cannot disagree. |

### Acceptance criteria

1. Base media pans, focal-pinches and rotates independently, with no overlay
   layer moving and no base movement while dragging an overlay.
2. The document point under the fingers stays under them through pinch and
   rotation, including when the pointer count changes mid-gesture.
3. Initial placement fits the canvas **width** with aspect preserved: portrait
   overflows vertically and stays pannable, landscape leaves canvas uncovered,
   square is centred, nothing is ever distorted.
4. Where the media does not cover the canvas, a background derived from the same
   source is rendered through `renderDocument`, so it appears in the export.
5. Bounds are rotation-aware, exceeded only with rubber-band resistance, and
   settle within bounds on release; double-tap zooms about the tapped point and
   the second double-tap returns toward the initial fit.
6. A media session is exactly one undo entry; a no-op session is none; Cancel
   restores the pre-session state exactly; undo/redo cross the session as a unit.
7. All gesture geometry is pure and unit-tested in `@pictor/core`; routing lives
   in `@pictor/ui` and is tested without the example; `apps/example` contains no
   geometry, rendering, history or gesture logic.
8. Post documents render and behave exactly as before.

## 5. Design note — Milestone 2

**Persistent representation.** Nothing new. The base image layer's existing
normalized `Transform` carries position, zoom and rotation; `crop`/`straighten`
are left alone. Intrinsic pixel dimensions are only ever *inputs* to geometry —
they never reach the document, which keeps invariant 2 intact for very large
photos.

**Transient representation.** The same mechanism Milestone 1 proved: shared
values on the UI thread, published through `previewTransforms` so the preview
re-renders without React state, with a single `layer/transform` written when the
gesture settles. Pure maths lives in `@pictor/core` (`storyMedia.ts`); the UI
thread runs a worklet twin that a parity test pins to core across an input grid,
because a worklet may only call other worklets and core cannot carry the
directive.

**Bounds and scale.** `fit: 'width'` makes the baseline scale the one where the
media spans the canvas width. Minimum scale is that fit (you cannot shrink below
the composition baseline); maximum is profile config. Pan bounds are computed
from the *rotated* media box: along an axis where the media is larger than the
canvas the anchor may travel by the overflow, and along an axis where it is
smaller the anchor is pinned to centre — which is what lets landscape media
deliberately leave canvas uncovered instead of being forced to cover. Beyond
bounds, movement is rubber-banded; on release the transform settles to the
clamped value over a bounded animation.

**Background.** `renderImageLayer` draws, beneath the foreground, a cover-scaled
copy of the *same* `SkImage` with a blur and a slight darken/desaturate colour
filter. Same source, same asset-cache entry, no second document layer, and the
whole thing is inside `renderDocument`, so export matches preview by
construction. The blur sigma is expressed in document pixels — consistent with
the Milestone 2 (Android hardening) finding that runtime image filters evaluate
in the layer's local document space — so it is scale-invariant across preview
and export. It is enabled only by profile config, so Post documents are
untouched. If blur proves unstable, the documented fallback is a deterministic
derived colour/gradient, still inside `renderDocument`.

**Transactions.** Reuse `ToolPanelHost`. The media tool is an ordinary tool with
a panel, so opening it captures the pre-session document, Done commits one undo
entry, Cancel and unmount roll back, and switching tools cannot leave a batch
open.

**Routing.** Precedence is explicit and lives in `@pictor/ui`, decided by the
active tool: `media` → base-media surface only; `draw` → drawing owns the
surface; otherwise → overlay hit-testing, which already excludes the base image
via `excludeBaseImage`. Overlay *image* layers stay eligible overlays because
eligibility is decided by index-0-ness, not by type alone.
