# @pictor-sdk/video-skia

## 0.2.0

### Minor Changes

- Render animated overlays on the UI runtime and stage one raster per distinct export frame with bounded memory.

## 0.1.1

### Patch Changes

- Fix `returnSurfaces` crashing on the UI runtime. `returnToPool` was declared below its only caller, and Reanimated's Babel plugin captures a referenced worklet by value where the declaration stands — so it arrived `undefined` and every surface return threw. On the UI runtime that throw has no handler and the process aborts with no message. `scripts/check-worklet-order.mjs` now rejects the shape across the workspace.
