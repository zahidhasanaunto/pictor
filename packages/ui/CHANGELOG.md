# @pictor-sdk/ui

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
