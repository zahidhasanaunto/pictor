# @pictor-sdk/video-core

## 0.1.1

### Patch Changes

- Fix `layout` crashing on the UI runtime. Reanimated's Babel plugin rewrites every `'worklet'` function into a factory invoked where the declaration stood, which removes function hoisting and captures each referenced worklet by value at that point — so `audioDuration`, declared below `layout`, was captured as `undefined`. On the UI runtime the resulting throw has no handler and the process aborts with no message. `scripts/check-worklet-order.mjs` now rejects the shape across the workspace.
