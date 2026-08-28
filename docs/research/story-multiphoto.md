# Story multi-photo composition and extended zoom-out

Specification for the milestone. Slice 1 of six: research, API design and the
acceptance plan. No implementation.

Companion to [`story-editor-ux.md`](./story-editor-ux.md), which measured the
reference Story composer, and [`story-gap-analysis.md`](./story-gap-analysis.md).

## Method, and one limitation stated up front

Two sources fed this: the **measured** Story research from milestone 1, and a
close reading of the **current implementation**, recorded below with file
references so each claim can be checked.

A fresh measurement pass on the reference app was attempted and **abandoned**.
Two entry routes — the composer button and an `instagram://story-camera` deep
link — both landed on the personal feed, showing other people's photos and
account avatars. Rather than keep navigating a private account for marginal
gain, the pass was stopped and both captures deleted. That leaves two questions
answered from first principles rather than measurement, and they are flagged as
such where they arise: how far the reference lets the base photo shrink, and
exactly how an added photo is presented. The precedent is milestone 7 slice 4,
where the same call was made for the same reason.

Nothing was posted, saved or shared.

## What already works

The audit that matters most for scoping: **most of this milestone's manipulation
requirements are already satisfied by existing code.** The gaps are narrower and
more specific than the brief assumes, which changes what the slices should
contain.

| Requirement | Status | Evidence |
| --- | --- | --- |
| Derived background covers the whole Story in preview, animation and export | **Already holds** | `renderers/mediaBackdrop.tsx` draws it as a *document background* — a cover fill of the canvas computed from the photo's pixels, deliberately outside the layer so the live preview transform cannot drag it. It lives inside `renderDocument`, so it is in the export by construction. |
| Added photos pan, pinch, rotate, snap and select | **Already holds** | `STORY_PROFILE.interaction.layers.movableTypes` already contains `'image'`, and `isDirectManipulationLayer` excludes the base by **index 0 + type image**, not by type. An image layer at index > 0 is therefore already a first-class direct-manipulation layer. |
| Topmost photo wins hit-testing | **Already holds** | `hitTestDocument` iterates `layers.length - 1` downward. |
| Reorder, duplicate, delete | **Already holds** | `layer/reorder`, `layer/duplicate`, `layer/remove` are in the closed `Command` union. |
| No selection chrome in exports | **Already holds** | Story sets `selectionChrome: false`, and chrome is `isExport`-gated regardless. |
| Free repositioning while smaller than the canvas | **Already holds** | `mediaPanBounds` returns the full `0..1` on both axes — media is freely positionable, a milestone-5 change made after pinning was measured to feel like the photo fighting the finger. |
| Resistance, settling, focal-point pinch, rebasing, double-tap | **Already holds** | `MediaGestureConfig` carries `resistance`, `settleMs`, `doubleTapScale`; `StoryMediaGestureSurface` implements focal pinch, pointer-count rebasing and settle. All were built and device-verified in milestone 5. |

## The four real gaps

**Gap A — the base photo cannot shrink below its fitted scale.**
`DEFAULT_MEDIA_CONFIG.minScaleFactor` is `1`, and `mediaScaleLimits` computes
`min = fit × minScaleFactor`. The knob already exists and is already profile-
configurable; only the Story default is wrong for this milestone.

**Gap B — there is no insertion API.** `createTextDraft` is the only layer
creator in core. Nothing constructs an image layer from a decoded source, and
nothing decides its initial size or placement.

**Gap C — the colour panels always target the base photo.**
`useBaseImageLayer()` returns `document.layers.find(l => l.type === 'image')` —
*the first* image layer. Every adjustment, filter, Lux, Color, tilt-shift and
perspective panel uses it. With several image layers that silently keeps editing
the base while the user has a different photo selected. **This is the one place
where the milestone's "independent adjustments and filters per photo"
requirement conflicts with current behaviour**, and it is a behaviour change to
an existing shipped path rather than an addition.

**Gap D — there is no host contract for requesting images.** `<Editor>` has no
callback for it. The precedent is `stickers?: StickerAsset[]`, a host-supplied
catalog prop.

## Design

### 1. Extended base-photo zoom-out

Change the Story profile's `minScaleFactor` to **0.3**, and nothing else. The
resistance, settle and focal-pinch machinery already applies to whatever range
`mediaScaleLimits` returns.

No document schema change: a profile is code, not serialized state. A document
saved while zoomed out stores an ordinary `Transform.scale`, which already
round-trips.

*First principles, not measured.* The reference's lower bound was not observed
(see Method). 0.3 is the brief's figure and is retained; it is a configuration
default, so a host that disagrees changes one number.

Two things to prove rather than assume, because they are where a floor change
usually breaks:

- ~~`mediaFitScale` depends on rotation, so the floor moves as the photo
  rotates.~~ **Corrected in slice 2 by the tests.** `mediaFitScale` returns
  exactly `1` for `fit: 'width'` whatever the source aspect or rotation, because
  the renderer normalizes a layer's natural width to one document-width unit. The
  Story floor is therefore a *constant* 0.3, not a computation, and rotation
  cannot invalidate it. The concern is real for `cover` and `contain` fits, where
  `composeMediaGesture` already recomputes the limits from the live rotation each
  frame — asserted so a profile that switches fit is covered before it exists.
- The backdrop is a *cover* fill of the canvas computed from the source image,
  independent of the photo's transform — so it should already cover at 0.3×.
  This is exactly the kind of claim that is true structurally and worth a device
  measurement anyway.

### 2. Image-overlay insertion

Core gains a pure creator and a transaction helper. No new layer type, no new
command: `layer/add` already exists, and the image renderer already draws any
image layer wherever it sits.

```ts
/** A decoded source the host has already normalized. */
export interface InsertableImage {
  source: unknown
  intrinsic: Size
}

export interface InsertImageOptions {
  /** Width as a fraction of the canvas. Default 0.62. */
  width?: number
  /** Offset applied per photo when inserting several, so they do not stack exactly. */
  cascade?: number
}

/** One image layer, sized and placed from its decoded aspect ratio. Pure. */
export function createImageLayer(
  image: InsertableImage,
  doc: EditorDocument,
  options?: InsertImageOptions & { index?: number },
): Layer

/** The commands that insert one or many, as one transaction. */
export function insertImageCommands(
  images: readonly InsertableImage[],
  doc: EditorDocument,
  options?: InsertImageOptions & { batch?: boolean },
): Command[]
```

**Placement.** Width defaults to 0.62 of the canvas; height follows from the
decoded aspect, so a portrait and a landscape photo inserted together read as
the same "size" rather than one dwarfing the other. Centred, with a small
cascade offset per additional photo so a multi-select does not produce a single
visible photo with others hidden exactly beneath it.

**Selection.** The last inserted layer becomes selected, so the overlay surface
is immediately operating on the thing the user just added.

**Transactions.** `insertImageCommands` wraps in `history/beginBatch` /
`endBatch` when `batch` is true (the default), giving one undo entry for a whole
picker result; `batch: false` gives one entry per photo. Cancel maps to
`cancelBatch`, which adds nothing — the same mechanism the text composer uses,
where `endBatch` compares by identity and a batch that changed nothing must be
cancelled rather than ended.

### 3. Per-photo colour state (Gap C)

Add `useActiveImageLayer()`: the selected image layer if one is selected,
otherwise the base. Every colour panel switches to it.

This is a **behaviour change to an existing path** and is called out for review
rather than slipped in: today, selecting an overlay and opening Adjust edits the
base photo. After the change it edits the selected photo. That is what the
milestone asks for and is almost certainly what a user expects, but it is not
additive, so it belongs in its own reviewable slice with its own tests.

`ImageLayerData` already carries a full `ColorPipeline` per layer, so nothing in
the document model changes — the state was always per-layer; only the panels'
choice of target was global.

### 4. Host contract

```ts
// on EditorProps
/**
 * Asked to supply images when the user taps the add-photo tool.
 * Resolve with normalized sources, or null to add nothing.
 */
requestImages?: () => Promise<readonly InsertableImage[] | null>
```

A new `addPhoto` tool with no panel: activating it calls `requestImages`,
inserts, and clears the active tool — the direct-action shape `ToolDefinition`
already supports via `onActivate`.

The example supplies `requestImages` from `expo-image-picker` with
`allowsMultipleSelection`, reusing the existing HEIF/HEIC normalization in
`samplePhoto.ts`, which already documents why `quality` must be below 1.

### 5. Masks — deferred

Rectangular photos are the required capability. Masks (original / square /
circle / rounded) would add a `mask` field to `ImageLayerData`, a shader or clip
path, and their own hit-test geometry — enough to be its own milestone. Recorded
as a follow-up rather than attempted here, per the brief's allowance.

## Acceptance criteria

**Zoom-out.** Minimum is `fit × 0.3` and maximum is unchanged; both track
rotation. Resistance applies below minimum and above maximum and settles
smoothly. The pinch focal point stays under the fingers. Double-tap cycles
predictably between fitted and zoomed. Cancel restores the exact original
transform; Done is one undo entry. The backdrop covers the full canvas at 0.3×,
during the settle animation, and in the export. Post crop behaviour is
untouched — asserted, since both surfaces share `mediaScaleLimits`' shape.

**Insertion.** Adding one photo is one undo entry; adding several from one
picker result is one entry by default and configurable to one each. Cancel adds
nothing. A failed or missing asset reports through the existing
`AssetLoadError` contract rather than rendering a silent placeholder. Serialized
documents with several image layers round-trip. Preview and export agree at 1×
and 4×.

**Manipulation.** Three or more photos hold independent transforms, crops,
adjustments, filters and opacity. The topmost wins hit-testing where they
overlap. Pointer-count transitions do not jump. Duplicate, reorder and delete
each behave as one entry.

**Boundary.** The example contains no geometry, history, rendering or gesture
logic — enforced by the existing workspace-invariant test, extended to the new
screens.

## Device verification plan

Pixel 7, ARM64 release build, generated fixtures plus gallery photos.

1. Story with a base photo; pinch to ≈30% of fitted size; confirm the backdrop
   covers, and that move and rotate stay smooth with no jump.
2. Measure the fitted and minimum scales on **portrait, landscape and square**
   sources — the floor is aspect-dependent, so one source proves little.
3. Add three photos in one selection; confirm one undo entry.
4. Pan, pinch, rotate, reorder, duplicate and delete each independently.
5. Cancel/Done and undo/redo.
6. Export; compare placement, background and quality against the preview.
7. Record real-finger responsiveness, `dumpsys gfxinfo` frame timing, `meminfo`
   GPU memory across the add-many path, and any app-scoped fatal log lines.

The picker is unreliable on this device — it enters a state where it silently
refuses to open — so the fixture entry point added in milestone 7 covers the
base photo, and the gallery is used only where multi-select is the thing under
test.

## Slice plan

| # | Slice | Notes |
| --- | --- | --- |
| 1 | Research, API design, acceptance plan | *this slice* |
| 2 | Extended base-media zoom geometry and gestures | Gap A. Small — one default plus rotation-tracking tests. |
| 3 | Core insertion API | Gap B. `createImageLayer`, `insertImageCommands`, transactions. |
| 4 | Per-photo colour targeting, and the reusable add-photo tool | Gaps C and D. **Slice 4 contains the one behaviour change**; keep it separate so it can be rejected on its own. |
| 5 | Example integration | Picker, multi-select, normalization, `requestImages`. |
| 6 | Release-device verification and documentation | |

## Open questions for the reviewer

1. **0.3× is unmeasured.** Accepted from the brief. Worth a real-finger check
   during slice 6 for whether it feels like the right floor.
2. **Slice 4 changes existing behaviour** — colour panels would follow the
   selection instead of always editing the base. Confirm before it is built.
3. **Initial width of 0.62 of the canvas is a choice, not a measurement.**
4. **Masks deferred.** Confirm that rectangular photos satisfy this milestone.
