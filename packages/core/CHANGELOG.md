# @pictor-sdk/core

## 0.3.0

### Minor Changes

- Add optional animated sticker metadata to the image document contract.

## 0.2.0

### Minor Changes

- Add opt-in pixel-aligned image cells and output pixel density to eliminate fractional Layout seams without changing free-positioned photos. Rasterize offscreen exports, thumbnails and eyedropper samples on CPU through the same scene/picture commands to avoid native GPU temporary lifetime growth. Clamp tilt-shift blur input to the logical image bounds so backing allocation does not change edge sampling between CPU export and GPU preview. Expose renderDocumentImage for safe offscreen pixel consumers.
