# Text measurement publication

## Defect

`EditorCanvas` calls `renderer.renderDocument()` during its React render.
The scene builder lays out text and calls `TextMeasureStore.set()`.
Previously this wrote directly to the shared store and synchronously notified
`LayerGestureSurface`, whose listener calls React state setters. That produces
“Cannot update a component … while rendering a different component”.

## Correction

Each preview render measures into a private store. Its selection chrome reads
that same store, so drawing does not fall back to old text dimensions. A
transparent scene component publishes the complete measurement map in a layout
effect after the scene commits. No timeout or microtask is used: discarded or
suspended renders cannot change live hit geometry.

Publication is atomic and deduplicated, including StrictMode repeated effects.
Removed measurements are pruned on commit. The gesture subscription refreshes
once after subscribing to catch an initial commit that preceded its effect.
Export continues through the same scene builder without publishing preview
measurements. The public store methods and package API are unchanged.

## Regression coverage

- Real renderer, stubbed native scene builder: notifications occur outside
  component render, committed edits update sibling hit geometry, and constructing
  a discarded scene or rendering an export does not publish measurements.
- Both tests fail when the renderer's previous direct-publication behavior is
  restored, and pass with commit-time publication.
- Suspended renders, StrictMode, edit/remount, atomic multi-layer publication,
  pruning, unchanged measurements and unsubscribe are covered separately.
- Existing public measurement-store tests remain unchanged.

`apps/example/device-tests/TextMeasureCheck.tsx` exercises the actual native
Canvas, text layout and gesture surface using a generated document only. Its
export check validates PNG bytes and absence of measurement notifications; it
is not an exported-pixel parity oracle.

The React warning regression runs against development React in jsdom. An
Android release build can verify native scene commits and hit geometry, but
absence of that warning in release logs is not evidence by itself.

## Pixel 7 result (2026-09-13)

Two consecutive runs of the generated fixture passed on the actual release
Canvas with `LayerGestureSurface` mounted throughout:

- Initial natural size: `{ width: 0.8, height: 0.09444444444444444 }`.
- Larger multiline edit: height `0.2833333333333333`.
- Undo and redo restored their respective measured heights.
- Canvas/gesture remount followed by a monospace text edit: height
  `0.08333333333333333`.
- Delete removed the measurement; undo restored it.
- Both PNG exports were 5,345 bytes, with no measurement notifications during
  export. Runs emitted seven/eight notifications respectively; the second run
  also removed the previous run's layer before starting.
- Tapping the rendered text after remount changed the real editor selection
  from `none` to `measure-check`.

An earlier fixture run omitted the required font family and failed in paragraph
construction. It is not a pass and was corrected in the fixture, not in the SDK.

`pnpm verify` passed (build, API check, JS tests, Kotlin suite, typecheck, lint).
There are six existing lint warnings outside this change and no lint errors.
The targeted text measurement tests total 18 passing tests. `git diff --check`
is clean. The device check is Pictor's example app, not Timxel integration proof.

No Timxel workaround, warning suppression, runtime dependency, Google auth
change or Layout gesture API change is included. The patch changeset has been
applied for Skia/UI 0.2.1; this fix is not published to npm yet.
