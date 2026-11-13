# @pictor-sdk/ui

## 0.4.0

### Minor Changes

- Keep text editing in place with a measured Android caret, finish on empty-canvas taps, and expose selected-layer taps.

## 0.3.0

### Minor Changes

- Draw an uncommitted crop on the canvas. `EditorCanvas` and `renderDocumentNode` accept `previewCrops`, which replaces where an image layer's source sits inside its box while a gesture is running. The layer's box, clip, colour pipeline and place in the layer order still come from the committed document, so a photo in a layout cell keeps the cell's bounds and stays under the overlays while its crop moves. Ignored for export, and the export path is never given the state that resolves an override — two independent guarantees rather than one flag.

  An override carries identity and a lifecycle rather than just a value, because a value cannot say when a gesture is finished. `createCropPreviewState` retires one permanently by generation, so an undo past a completed gesture cannot resurrect it; on a changed `source`, so a replacement at identical crop coordinates is caught; and on a changed `placement`, so a template change that moves the cell without touching the crop is caught too. A settling override is released only when the scene shows `to` — the crop _that_ gesture committed — so when two gestures finish before React renders either, the first one's commit arriving cannot expose the older picture.

  Export the renderer's own crop arithmetic: `imageSourceTransform`, `croppedBoxHeight` and `sameCrop`, all `'worklet'`. A live preview is driven from the UI thread, so the transform it draws has to be computed there; exporting these is what stops a host transcribing the same geometry a second time. `@pictor-sdk/ui` adds `layoutCellBox`, the box a photo fills one cell with.

  Consumers driving a preview must let Reanimated's Babel plugin process these functions. Metro does so by default; a project that narrows the plugin's scope has to include `@pictor-sdk/*`, or the `'worklet'` directive stays an ordinary string and the function arrives on the UI thread undefined.

### Patch Changes

- Updated dependencies
  - @pictor-sdk/skia@0.4.0

## 0.3.0

### Minor Changes

- Draw an uncommitted crop on the canvas. `EditorCanvas` and `renderDocumentNode` accept `previewCrops`, which replaces where an image layer's source sits inside its box while a gesture is running. The layer's box, clip, colour pipeline and place in the layer order still come from the committed document, so a photo in a layout cell keeps the cell's bounds and stays under the overlays while its crop moves. Ignored for export, like `previewTransforms`.

  An override declares the committed crop it stands in for. It applies only while the document still holds that crop and is released the instant it does not — onto the crop it was already drawing when a commit lands, or onto whatever an undo, a replacement or a new template put there. A host can no longer clear an override and expose the previous crop for the frames before the new one is drawn, which is the flicker this seam removes. This is reconciliation of document state, not evidence that pixels were presented.

  Export the renderer's own crop arithmetic: `imageSourceTransform`, `croppedBoxHeight` and `sameCrop`, all marked `'worklet'`. A live preview is driven from the UI thread, so the transform it draws has to be computed there; exporting these is what stops a host transcribing the same geometry a second time. `@pictor-sdk/ui` adds `layoutCellBox`, the box a photo fills one cell with.

### Patch Changes

- Updated dependencies
  - @pictor-sdk/skia@0.3.0

## 0.2.2

### Patch Changes

- Settle a layer gesture from the touch stream rather than the pan recognizer alone. On iOS a two-finger twist could leave the pan without a finalize: the layer rotated on screen, the document was never written, and the preview and its guides stayed up — what you saw was not what exported. Pinch and rotation now finalize too, and the last finger leaving settles the gesture whatever the recognizers report.

  Place the composer's caret over the text it is editing. The transparent input was canvas-height and relied on `textAlignVertical`, which exists only on Android, so on iOS the caret sat near the top of the screen while its glyphs were halfway down. The input is now sized to the drawn text box, preferring the renderer's measurement.

  `TextComposerHost` accepts an optional `safeArea`. Hosts running edge-to-edge can now put the composer's Cancel/Done bar below the status bar instead of underneath it, where Done was untappable. Omitting it keeps the previous position.

## 0.2.1

### Patch Changes

- Publish text hit-test measurements only after the preview scene commits, avoiding React updates during EditorCanvas render. Discard abandoned render measurements, publish changed geometry atomically, and catch measurements committed before gesture subscription.
- Updated dependencies
  - @pictor-sdk/skia@0.2.1

## 0.2.0

### Minor Changes

- Add six-cell Story layout, normalized cell rectangles and fixed-cell crop-to-fill/zoom/pan helpers. Preserve the legacy LayoutCell contract. The default Layout panel now applies crop and placement in one undo batch rather than allowing uncropped images to overlap cells.

### Patch Changes

- Updated dependencies
  - @pictor-sdk/core@0.2.0
  - @pictor-sdk/skia@0.2.0
