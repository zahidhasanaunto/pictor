# @pictor-sdk/ui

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
