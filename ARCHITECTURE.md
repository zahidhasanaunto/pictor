# ARCHITECTURE.md — Pictor

## Package graph

```
@pictor-sdk/core ──(peer: react)──────────────┐
     ▲                                    │
     │ types, hooks, dispatch             │
@pictor-sdk/skia ──(peer: RN, skia)──── @pictor-sdk/ui ──(peer: RN, reanimated, gesture-handler)
     ▲
@pictor-sdk/luts-classic (assets only, depends on core types)
apps/example (Expo) consumes all
```

`core` knows nothing about rendering. `skia` knows nothing about toolbars. `ui` is a consumer of the same public API third parties get — if `ui` needs a private import from `core`, the public API is wrong; fix the API.

## Document model

`EditorDocument` = export size + background + ordered `Layer[]` (index = z, bottom first) + `schemaVersion`. All geometry normalized 0..1 (see CLAUDE.md invariant 2). Layer `type` is an open string; `data` is an opaque payload owned by the layer-type definition. Built-ins: `image`, `text`, `draw`, `sticker`, `shape`.

The image layer carries the color pipeline: `{ lut?: {id,intensity}, adjustments: {-1..1 per key} }`.

## State: commands → reducer → history

- One pure reducer: `reduce(doc, cmd) -> doc`. Immutable updates (use immer internally if convenient; never leak drafts).
- History is a wrapper around the reducer keeping past/future stacks of documents (structural sharing makes this cheap). `history/beginBatch`/`endBatch` collapse a gesture into one undo step. Cap stack at 100 entries.
- Store: a small vanilla store in core (`createEditorStore(profile, initialDoc)`) + React bindings via `useSyncExternalStore`. No redux, no zustand dependency.
- Selection and `activeTool` are **ephemeral UI state** in the store, outside the document, excluded from history and serialization.
- Tool sheets use `beginBatch → edits → endBatch`; `cancelBatch` restores the opening document without creating an undo entry.

## Rendering pipeline (@pictor-sdk/skia)

```
<EditorCanvas>                       exportDocument(doc, spec)
  measures viewport → scale            scale = spec → offscreen surface
      └────────────┬───────────────────────┘
             renderDocument(doc, {scale, isExport, selection})
                    │  for each visible layer (z order):
                    │    registry.get(layer.type).render(ctx)
                    │  image → crop/straighten transform → LUT shader → adjustment chain
                    │  draw  → strokes as paths (neon = blurred duplicate underneath)
                    │  text  → Skia Paragraph (+ per-line fill, see below)
                    └  selection chrome only when !isExport
```

- **LUT filter:** `RuntimeShader` sampling a 512×512 strip (64³). `intensity` = mix(original, graded, t) inside the shader.
- **Adjustments:** one composed pass — color-matrix product for brightness/contrast/saturation/warmth/tint/exposure/fade; small SkSL for highlights/shadows/vignette/grain; 3×3 convolution for structure/sharpen. Order fixed and documented; changing order changes output = breaking change.
- **Asset resolution:** renderer resolves `source` (require/uri) → `SkImage` via an async cache keyed by source identity. Layers render null until resolved; canvas redraws on resolve.
- **Thumbnails:** `renderThumbnail(doc, lut, size)` renders the base image once at thumb size, then one shader pass per LUT; cache `Map<sourceId+lutId, SkImage>`; invalidate on crop change only.
- **Export:** `Skia.Surface.MakeOffscreen(w, h)` at document size × `spec.scale`, same `renderDocument`, `makeImageSnapshot().encodeToBytes()`. Clamp by `maxDimension`. Never snapshot the on-screen view.
- **Text fill (known-hard):** `perLine` rounded highlight requires Paragraph line metrics → build one rounded-rect path per line with corner joins between adjacent lines of different width. Prototype first (IMPLEMENTATION Phase 2 spike). If metrics are insufficient, fall back to `solid` block fill for v0.1 and keep `perLine` experimental.

## Gestures (@pictor-sdk/ui, reusable from @pictor-sdk/skia helpers)

Pan/pinch/rotate composed on the UI thread (Gesture Handler + Reanimated shared values). During gesture: write to shared values only; on end: `beginBatch → layer/transform → endBatch`. Snapping: rotation ±0/90/180 within 4°, center guides at x/y = 0.5; haptic on snap (via optional callback prop — no haptics dependency in the library). Hit-testing: inverse-transform the touch into layer space, default bbox, per-type override (`draw` tests stroke distance).

The base photo uses a separate crop surface: fixed viewport, one-finger bounded pan,
focal-point pinch, contain/cover minimum scale, resistance and settle, active thirds grid,
and double-tap zoom. Its live shared transform is preview-only UI state passed through the
same `renderDocument`; it is committed to normalized document geometry before export.

## Plugins & profiles

`createEditor({ profile, plugins })` builds a registry: layerTypes, tools, luts, fonts. Built-ins are themselves a plugin (`corePlugin`) registered first — proves the API is sufficient. Duplicate type/tool ids throw at init. Profiles select and order tools/luts/adjustments; UI renders from the profile, never from hardcoded lists.

## Default UI (@pictor-sdk/ui)

Slot-based: `<Editor>` composes `TopBar / CanvasStage / ToolRail / ToolPanelHost / FilterStrip / AdjustmentSlider / LayerHandles`, each overridable via a `slots` prop and all built on public hooks. Theming via a token object (colors, radii, spacing, font) on context — no style props on individual components.

## Errors & edge cases

- Failed asset load → layer renders a placeholder + `onError` event; export rejects listing unresolved layer ids.
- `deserialize` runs migrations by `schemaVersion`; unknown layer types are preserved (round-trip safe) and rendered as placeholder unless a plugin claims them.
- Memory: preview surfaces at viewport resolution only; decoded full-res source kept once; thumbnails ≤ 128px.

## Performance budgets

- Filter strip scroll: 60fps with 25 LUTs on a mid-range Android (thumbnail cache makes this free after first render).
- Adjustment slider drag: re-render ≤ 8ms/frame at preview scale.
- Export 4096px, 8 layers: < 3s, no OOM at 2GB heap.
