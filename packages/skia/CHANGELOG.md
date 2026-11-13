# @pictor-sdk/skia

## 0.4.0

### Minor Changes

- Decode and render animated GIF layers using media time; add photo-base story video conversion and export staging.

## 0.3.0

### Minor Changes

- Draw an uncommitted crop on the canvas. `EditorCanvas` and `renderDocumentNode` accept `previewCrops`, which replaces where an image layer's source sits inside its box while a gesture is running. The layer's box, clip, colour pipeline and place in the layer order still come from the committed document, so a photo in a layout cell keeps the cell's bounds and stays under the overlays while its crop moves. Ignored for export, and the export path is never given the state that resolves an override — two independent guarantees rather than one flag.

  An override carries identity and a lifecycle rather than just a value, because a value cannot say when a gesture is finished. `createCropPreviewState` retires one permanently by generation, so an undo past a completed gesture cannot resurrect it; on a changed `source`, so a replacement at identical crop coordinates is caught; and on a changed `placement`, so a template change that moves the cell without touching the crop is caught too. A settling override is released only when the scene shows `to` — the crop _that_ gesture committed — so when two gestures finish before React renders either, the first one's commit arriving cannot expose the older picture.

  Export the renderer's own crop arithmetic: `imageSourceTransform`, `croppedBoxHeight` and `sameCrop`, all `'worklet'`. A live preview is driven from the UI thread, so the transform it draws has to be computed there; exporting these is what stops a host transcribing the same geometry a second time. `@pictor-sdk/ui` adds `layoutCellBox`, the box a photo fills one cell with.

  Consumers driving a preview must let Reanimated's Babel plugin process these functions. Metro does so by default; a project that narrows the plugin's scope has to include `@pictor-sdk/*`, or the `'worklet'` directive stays an ordinary string and the function arrives on the UI thread undefined.

### Patch Changes

- Fix `imageSourceTransform` arriving undefined. Reanimated's Babel plugin rewrites every `'worklet'` function into a factory invoked where the declaration stood, which removes function hoisting and captures each referenced worklet by value at that point. `zeroed` was declared below its only caller, so it was captured as `undefined` and every call failed with "undefined is not a function" — in the renderer, on the JS thread, the first time an image layer was drawn. No test could see it: without the plugin these are ordinary hoisted declarations. `scripts/check-worklet-order.mjs` now rejects the shape across the workspace.

- Keep a crop-preview retirement after its layer leaves the document. Undo removes layers and redo restores them under the same id, so forgetting on absence let a finished gesture's override apply again to the restored layer: the canvas drew a crop the document did not have, permanently, and the export disagreed with the screen. `CropPreviewState.retain` is gone — retirement is now for the life of the state, which is one small number per layer that has actually been cropped.

## 0.2.1

### Patch Changes

- Publish text hit-test measurements only after the preview scene commits, avoiding React updates during EditorCanvas render. Discard abandoned render measurements, publish changed geometry atomically, and catch measurements committed before gesture subscription.

## 0.2.0

### Minor Changes

- Add opt-in pixel-aligned image cells and output pixel density to eliminate fractional Layout seams without changing free-positioned photos. Rasterize offscreen exports, thumbnails and eyedropper samples on CPU through the same scene/picture commands to avoid native GPU temporary lifetime growth. Clamp tilt-shift blur input to the logical image bounds so backing allocation does not change edge sampling between CPU export and GPU preview. Expose renderDocumentImage for safe offscreen pixel consumers.

### Patch Changes

- Updated dependencies
  - @pictor-sdk/core@0.2.0
