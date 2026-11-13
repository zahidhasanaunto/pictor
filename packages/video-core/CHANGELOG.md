# @pictor-sdk/video-core

## 0.2.0

### Minor Changes

- Add bounded GIF frame parsing and schedules and resolve animated image frames in the shared video scene.

## 0.1.2

### Patch Changes

- Opening an editor is no longer an undoable edit

  `history/establish` replaces the whole project and clears both history stacks,
  and `useVideoEditor().establish(project)` dispatches it. A host filling a new
  editor with the clips someone just picked is establishing what they are
  editing, not changing it.

  Before this, intake had to add one clip per command. Undo immediately after
  opening then walked back into a document holding some of the chosen clips and
  not others — a state nobody asked for, and one no edit could have produced.
  Establishing the document in one step removes that history entry and the moment
  where a partially filled project is on screen. Later additions and removals are
  ordinary commands and stay undoable, back to the established document and no
  further.

  Released as a patch deliberately. It is additive, and the video adapters peer
  on `^0.1.1`, which a 0.2.0 would not satisfy — a minor would force every
  dependent package to be republished to widen a range, for an API nothing yet
  depends on.

## 0.1.1

### Patch Changes

- Fix `layout` crashing on the UI runtime. Reanimated's Babel plugin rewrites every `'worklet'` function into a factory invoked where the declaration stood, which removes function hoisting and captures each referenced worklet by value at that point — so `audioDuration`, declared below `layout`, was captured as `undefined`. On the UI runtime the resulting throw has no handler and the process aborts with no message. `scripts/check-worklet-order.mjs` now rejects the shape across the workspace.
