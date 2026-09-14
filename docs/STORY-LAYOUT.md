# Fixed-cell Story layouts

New API prepared for core/Skia/UI 0.2.0 (not available in published 0.1.0).
Upgrade these packages together. Existing `LayoutCell.x/y` remain
centres; `layoutCellBounds()` returns top-left normalized `Rect` values instead.
All presets use the same geometry: `1`, `2v`, `2h`, `3v`, `4grid`, `6grid`.
`6grid` means two columns, three rows; cells are row-major.

```ts
import { layoutCellBounds, fitImageToLayoutCell } from '@pictor-sdk/ui'

const cell = layoutCellBounds('6grid')[0]!
const fit = fitImageToLayoutCell(cell, document.size, decodedSourceSize, {
  zoom: 2,
  center: { x: 0.5, y: 0.5 },
})
dispatch({ type: 'history/beginBatch', label: 'layout crop' })
dispatch({ type: 'layer/transform', id, patch: fit.transform })
dispatch({ type: 'layer/patchData', id, patch: { crop: fit.crop, pixelSnap: fit.pixelSnap } })
dispatch({ type: 'history/endBatch' })
```

Zoom is clamped to 1–32 relative to the largest source crop filling the cell.
Center is normalized in the source image; it is clamped so the source crop never
leaves the image. Positive center.x selects content further right (dragging the
image right usually moves the crop center left). Keep these controls in host
gesture state and call the helper with absolute values; do not scale/translate
the layer with the general free-layer gesture surface. Commit on release using
a single history batch; use the existing draft mechanism for interactive preview.

The complete transform resets rotation, anchor and flips to an axis-aligned cell.
The crop changes source sampling, not the cell's displayed size. Image color and
other data are preserved. The existing image renderer clips its source to that
rectangle in both preview and export. Intrinsic dimensions must match the decoded,
orientation-corrected image. Invalid dimensions or non-finite controls throw before
any command is issued. Source replacement should reset controls to their defaults,
recompute the fit from the replacement dimensions, and batch source/intrinsic,
crop, pixelSnap and transform together. Recompute fits when the document size changes.

`pixelSnap` aligns shared cell edges to physical pixels, avoiding separately
antialiased fractional boundaries. It is optional on image data: existing images
are unchanged. It applies only to unrotated, center-anchored images. EditorCanvas
supplies device density automatically; a custom on-screen renderer should pass
`pixelRatio` with its document-to-view `scale`. Offscreen coordinates use density 1.

This is an arrangement API, not a persisted collage container: the host owns slot
assignment, empty-cell UI and whether extra images are removed or kept. The default
panel arranges only the first N image layers and leaves extra layers untouched.
Free rotation/translation after fitting intentionally leaves the fixed-cell contract.

Verification: geometry/source bounds, all presets, zoom/pan limits, replacement and
atomic undo/redo have Node regressions. The updated Pixel 7 matrix includes cell
edges and runs all 24 cases in one process. See
[device evidence](research/story-layout-device.md) for scope and rendering/resource
checks. Timxel's picker, gesture chrome and persistence still need host integration tests.
