# Story interaction — capability and gap analysis

Audit of `@pictor/core`, `@pictor/skia`, `@pictor/ui` and `apps/example`
against the behaviour recorded in [`story-editor-ux.md`](./story-editor-ux.md)
and the Milestone 1 requirements.

Milestone decisions are **now** (in Milestone 1) or **defer**.

## 1. `LayerGestureSurface` audit

The brief calls out specific capabilities. Current state of
`packages/ui/src/gestures/LayerGestureSurface.tsx`:

| Capability | State | Detail |
| --- | --- | --- |
| Simultaneous focal pinch + rotate + pan | ⚠️ partial | Composed in `update()`, but the focal math is re-derived inline instead of reusing `focalZoomTransform`, and nothing tests it |
| Stable transition when pointer count changes | ❌ **broken** | `begin()` re-bases only when `active === 0`. Lifting one finger of a two-finger gesture finalises Pinch/Rotation while Pan continues; Gesture Handler re-centres the Pan centroid, so `translationX/Y` jumps and the layer visibly snaps. This is the most user-visible defect |
| Centre / edge / rotation snapping | ⚠️ partial | `snapCenter` / `snapRotation` exist in core and are applied, but **only inside the debounced commit** — never during the gesture, so there is no live feel and no guide |
| UI-thread-only preview updates | ✅ | Shared values + `previewTransforms` through the existing render path |
| One history commit after settling | ⚠️ fragile | A `setTimeout(…, 24)` debounce emits one `layer/transform`. No `beginBatch`/`endBatch`; a pending timer is cancelled by a new gesture and can drop a commit |
| Drag-to-delete | ❌ missing | No target, no hover state, no delete-on-release |
| Selection switching | ⚠️ partial | Tap hit-tests and selects, but a layer can only be *dragged* once selected. Instagram grabs the top-most layer directly ([OBS]) |
| Locked layers | ✅ | Guarded in `commit`, the preview effect and gesture construction |
| Text / sticker natural-size geometry | ✅ | Fixed in `17647fd`; renderer and `layerBoxPx` now share one formula |
| Cancel / Done transactions | ❌ missing | `history/cancelBatch` exists in core but this surface never opens a batch |

## 2. Capability matrix

| # | Instagram behaviour | Pictor today | Package | Missing work | Test strategy | Decision |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Focal pinch keeps the point under the fingers [INF] | `focalZoomTransform` exists for crop; layer surface re-derives it | core | Promote one shared `composeLayerGesture()` for pan+pinch+rotate | Pure: assert the focal doc-point maps to the same doc-point after | **now** |
| 2 | Pan, pinch, rotate compose in one gesture [INF] | Composed but untested | core + ui | Pure composition function; ui only wires it | Pure: apply all three, compare against a hand-built matrix | **now** |
| 3 | Lifting one finger does not jump [INF] | Broken (see §1) | ui | Re-base the gesture frame whenever pointer count changes | Pure: `rebase()` invariant — transform before == after | **now** |
| 4 | Min / max scale | `profile.interaction.layers.minScale/maxScale` | core | Keep; add rubber-band resistance past the limits | Pure: clamp + resistance monotonicity | **now** |
| 5 | Centre guide line at canvas centre [OBS] | No guides at all | ui | Guide overlay + live snap state | UI: snap state → guide visibility | **now** |
| 6 | Snap threshold tight (~6–13 px ≈ 2–5 dp) [OBS] | `CENTER_SNAP_THRESHOLD = 0.02` (≈21 px @1080) fixed | core | Make thresholds configurable through the profile | Pure: threshold boundary cases | **now** |
| 7 | Rotation snap at 0/90/180/270 [INF] | `snapRotation` correct, applied only at commit | core + ui | Apply live; add release hysteresis | Pure: engage/release asymmetry | **now** |
| 8 | Drag-to-delete with hover state [OBS] | Missing | core + ui | Pure target hit-test in core; target UI + hover in ui | Pure: hit test in/out; UI: delete only on release over target | **now** |
| 9 | Composer UI hides during drag [OBS] | Always visible | ui | Drive chrome visibility from interaction state | UI: state flag flips | **now** |
| 10 | No persistent selection chrome [OBS] | Selection chrome drawn when selected | skia | Make chrome opt-in per profile | Render-path unit already covers `!isExport` | **now** (flag only) |
| 11 | Delete is final [OBS] | Pictor has undo | core | Nothing — Pictor's history is a deliberate superset | Pure: undo restores a deleted layer | **now** |
| 12 | Layer pickup feedback ≈5% shrink [OBS] | None | ui | Optional; low value | — | **defer** |
| 13 | Media fit-to-width + derived background fill [OBS] | Story media uses the same path as Post | skia | Background fill generation | Snapshot of fill geometry | **defer** (Milestone 2) |
| 14 | Media pinch independent of overlays [OBS] | Crop surface is Post-only | ui | Story media transform surface | — | **defer** (Milestone 2) |
| 15 | Text session: left size slider, font pills, fill toggle [OBS] | `TextPanel` exists with fill/align | ui | Keyboard coordination while dragging | UI: editing session opens/closes cleanly | **now** (coordination only) |
| 16 | Sticker tray with search [OBS] | `StickerPanel` renders a host-supplied catalog | ui | Original demo sticker assets in the example | — | **now** (assets) |
| 17 | Interactive stickers (poll, questions, …) [OBS] | — | — | Out of scope for a library | — | **defer** (plugin territory) |
| 18 | Discard / Save draft / Keep editing [OBS] | `drafts.ts` + `cancelBatch` | core | Wire a tool-session transaction | Pure: cancel restores transform/add/delete | **now** |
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
