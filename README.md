# Pictor

**An Instagram-grade photo editor for React Native, built on Skia. Headless core, swappable UI, zero native code.**

Pictor is a library, not an app. Drop in the default editor and get a polished post/story-style editing experience, or throw the UI away and build your own on the same headless core — filters, adjustments, crop, text, stickers, and drawing all keep working.

> Status: pre-release. API is `@experimental` until 1.0. All planned 0.1 + 0.2
> features are implemented, unit-tested, and hardened on a Pixel 7; API stabilization
> and packaging are the current focus (see [Implementation status](#implementation-status)).

## Implementation status

All phases of [`IMPLEMENTATION.md`](./IMPLEMENTATION.md) are code-complete, with 260 tests
across the workspace and `build · test · typecheck · lint` green in CI.

**Done and unit-tested**

- **`@pictor/core`** — document model seeded from the types contract, pure reducer for the
  full `Command` union, history with gesture batching (a drag = one undo step) and a
  100-entry cap, serialize/deserialize with `schemaVersion` migrations (unknown layer types
  round-trip), plugin registry (duplicate ids and unknown profile references throw at init),
  vanilla store + `useSyncExternalStore` hooks (`EditorProvider`, `useEditor`, `useLayer`,
  `useTools`, `useLuts`), hit-testing/snapping geometry, stroke math, drafts with pluggable
  storage. ~95% line coverage; runs in plain Node.
- **`@pictor/skia`** — the single render path (`<EditorCanvas/>` preview and offscreen
  export both call the same `renderDocument`), image layer with crop/straighten, LUT
  `RuntimeShader` (64³ strips, in-shader intensity mix), composed adjustment chain
  (color-matrix product → SkSL highlights/shadows/vignette/grain → structure/sharpen
  convolution; fixed documented order; each stage at 0 is skipped), async asset cache,
  export with dimension clamping and unresolved-asset errors, cached thumbnails, text layer
  (Paragraph, stroke/shadow, solid + `@experimental` per-line fill), draw layer
  (pen/marker/neon/highlighter/eraser), stickers with tint, plugin fonts, eyedropper,
  selection chrome.
- **`@pictor/ui`** — slot-based `<Editor>` (TopBar / CanvasStage / ToolRail /
  ToolPanelHost, all replaceable), theme tokens, filter strip with cached live thumbnails
  and second-tap intensity, 13-adjustment slider with centre detent, crop tool (profile
  aspects, 90° rotate, ±45° straighten), tap/pan/pinch/rotate gestures with snap callbacks,
  text/draw/sticker/layout panels, layers panel, story drawing surface. The Post crop surface
  uses UI-thread focal pinch, bounded pan, resistance/settling, double-tap zoom, an active
  thirds grid, and transactional Cancel/Done tool sheets.
- **`@pictor/luts-classic`** — 12 original looks as generated 512×512 strips
  (`scripts/generate-luts.mjs`, zero dependencies).
- **`apps/example`** — Post Editor (default UI), Story Editor, Render Lab (1× vs 4×
  render-path comparison), and a Headless screen built only on core hooks +
  `<EditorCanvas/>`, proving `@pictor/ui` is optional.

**On-device hardening complete**

The four manual surfaces in `IMPLEMENTATION.md` have been exercised end-to-end on a Pixel
7: Post Editor, Story Editor, Render Lab, and Headless. The pass covered photo picking,
live LUT thumbnails and intensity, all adjustment controls, crop/straighten, layer gestures,
text, drawing, stickers, layouts, undo, and JPEG export. Selecting a cloud HEIF image from
Google Photos was verified after host-level normalization (see
[Image inputs and normalization](#image-inputs-and-normalization)); asset failures now
surface through `<EditorCanvas onError>` instead of rendering a blank canvas. Preview/export spatial
effects now agree in document space, straighten keeps the crop covered, and rendered layer
sizes agree with hit-testing and selection chrome.

The Post crop experience now follows the interaction model users expect from modern social
photo editors:

- focal two-finger pinch and single-finger pan run through Reanimated shared values on the
  UI thread; React state and history update once when the gesture settles;
- configurable contain/cover minimum scale, maximum scale, boundary resistance, focal
  double-tap zoom, optional rotation, and rotation-aware pan bounds;
- a rule-of-thirds grid while interacting and a short bounded settle animation on release;
- transactional tool sessions: **Cancel** restores the complete pre-tool document and
  **Done** records the session as one undo step;
- the same transient-transform mechanism is available for movable story layers, including
  focal pinch, rotation, scale limits, and snap callbacks.

**Story direct-manipulation layer (Milestone 1)**

Overlay layers — text and stickers — use a direct-manipulation model calibrated against a
recorded study of a shipping social Story composer
([`docs/research/story-editor-ux.md`](./docs/research/story-editor-ux.md), with the gap
matrix in [`story-gap-analysis.md`](./docs/research/story-gap-analysis.md)):

- grab the top-most layer under the finger — no select-then-drag step, and locked layers
  are skipped;
- pan, focal pinch and rotation compose in one gesture about the touch centroid, so the
  document point under the fingers stays under them;
- the gesture frame re-bases whenever the pointer count changes, so lifting one finger of
  a two-finger gesture does not jump;
- centre guides and right-angle snapping with release hysteresis, so an engaged guide does
  not flicker; thresholds, scale limits and resistance are profile config;
- a drag-to-delete target with a hover state that only deletes on release over it, and the
  editing chrome hides for the duration of a drag;
- exactly one undo entry per completed gesture, and none at all when nothing moved.

This milestone covers direct manipulation only. Full-screen Story text composition,
keyboard choreography, layer-to-layer alignment guides, and host-provided haptics remain
separate UX milestones; the example must not be treated as a pixel-for-pixel clone of any
third-party editor.

The gesture geometry is pure normalized maths in `@pictor/core`, unit-tested in Node; the
UI-thread worklet that mirrors it is held to it by a parity test across an input grid.
Guides and the delete target are React Native overlays rather than Skia nodes, so transient
interaction chrome has no path into an export.

The final Android pass used an ARM64 release APK with its JS bundle embedded—no Metro,
Fast Refresh, LogBox, or debug validation. A synthetic crop-gesture sample on the Pixel 7
reported a 5 ms median UI frame, 14 ms at p90, zero missed vsync events, and a 7 ms p95 GPU
frame. Treat these numbers as a smoke test rather than a cross-device benchmark.

**Not started (by design)** — see Roadmap: plugin API stabilization for 0.3, docs site,
and the "later" packages (web renderer, video, cutout).

## Why

Every "Instagram-like editor" for React Native is either a paid native SDK or an abandoned bridge around 2019-era native libraries. Pictor is pure TypeScript over `@shopify/react-native-skia` — no pods, no gradle edits, no config plugins, New Architecture native, works in Expo.

- **Preview = export.** One render path. What you see at 390px is byte-equivalent to the 4096px export.
- **Headless first.** Every capability is reachable through hooks. The bundled UI is optional and built on the same public API you get.
- **Plugin layer types.** Need a poll sticker, a price tag, a watermark layer? Register a layer type with its own renderer and panel — no fork.
- **Profiles, not flags.** "Post", "Story", or your own surface is a config object: canvas size, aspect ratios, ordered tool list, LUT set, export spec.
- **Bring your own look.** Zero filters bundled. Load LUT packs (or `@pictor/luts-classic`) and name them whatever you like.

## Install

```sh
npm i @pictor/core @pictor/skia @pictor/ui
# peers
npm i @shopify/react-native-skia react-native-reanimated react-native-gesture-handler
```

Requires React Native 0.76+ (New Architecture).

## Quick start — batteries included

```tsx
import { Editor, POST_PROFILE } from '@pictor/ui'
import { lutsClassic } from '@pictor/luts-classic'

export function EditScreen({ photoUri, onDone }) {
  return (
    <Editor
      profile={POST_PROFILE}
      plugins={[lutsClassic]}
      source={{ uri: photoUri }}
      onExport={async (bytes) => onDone(bytes)}
    />
  )
}
```

The Story profile includes text, drawing, stickers, layouts, direct-manipulation gestures,
and the protected overlay Layers panel. Applications only provide their content catalogs
and decide where exported bytes go:

```tsx
import { Editor, STORY_PROFILE } from '@pictor/ui'

export function StoryScreen({ photoUri, stickers, onDone }) {
  return (
    <Editor
      profile={STORY_PROFILE}
      source={{ uri: photoUri }}
      stickers={stickers}
      onExport={async (bytes) => onDone(bytes)}
    />
  )
}
```

## Quick start — headless (your UI)

```tsx
import { EditorProvider, useEditor, useLuts } from '@pictor/core'
import { EditorCanvas } from '@pictor/skia'

function MyFilterStrip() {
  const { document, dispatch } = useEditor()
  const luts = useLuts()
  const imageId = document.layers[0].id
  return luts.map((lut) => (
    <Thumb key={lut.id} lut={lut}
      onPress={() => dispatch({
        type: 'layer/patchData', id: imageId,
        patch: { color: { lut: { id: lut.id, intensity: 1 } } },
      })} />
  ))
}

function MyEditor() {
  return (
    <EditorProvider profile={POST_PROFILE} plugins={[lutsClassic]}>
      <EditorCanvas style={{ flex: 1 }} />
      <MyFilterStrip />
    </EditorProvider>
  )
}
```

## Custom layer type (plugin)

```tsx
import type { EditorPlugin } from '@pictor/core'

export const priceTag: EditorPlugin = {
  id: 'acme.price-tag',
  layerTypes: [{
    type: 'acme.priceTag',
    defaultData: { amount: '$0', currency: 'USD' },
    render: ({ layer, scale }) => <PriceTagSkia data={layer.data} scale={scale} />,
    measure: () => ({ width: 0.3, height: 0.1 }),
  }],
  tools: [{ id: 'acme.priceTag', label: 'Price', surfaces: ['story'], Panel: PricePanel }],
}
```

## Profiles

```ts
const STORY: EditorProfile = {
  id: 'story',
  canvas: { width: 1080, height: 1920 },
  aspects: [9 / 16],
  tools: ['sticker', 'text', 'draw', 'filter', 'adjust'],
  export: { format: 'jpeg', quality: 0.9 },
}
```

## Image inputs and normalization

Pictor decodes whatever the **platform Skia build** can decode. In practice that
means:

| Input | Support |
| --- | --- |
| JPEG, PNG, WebP file/remote URIs | Expected everywhere, and what the library is tested against |
| `data:` URIs (base64) | Supported — decoded inline, no fetch |
| HEIF/HEIC | **Decoder-dependent. Do not assume it works.** |
| Anything else | Whatever the platform decoder happens to accept |

Pictor ships zero native code, so it has no transcoder: **acquisition and
normalization are the host app's job**. That matters because photo pickers and
cloud providers (Google Photos in particular) hand back HEIF — sometimes in a
cache file whose extension claims otherwise. Normalize anything questionable to
a real JPEG or PNG *file* before building the document, and prefer a file URI
over base64 so a full-resolution photo does not sit in memory twice.

With Expo Image Picker, one option does it:

```ts
import * as ImagePicker from 'expo-image-picker'

const result = await ImagePicker.launchImageLibraryAsync({
  mediaTypes: 'images',
  // Must be < 1. At exactly 1 the picker returns the original bytes untouched,
  // so a HEIC stays HEIC — on Android it even lands in a file named `.jpeg`,
  // which Skia then fails to decode and the canvas comes up blank. Any value
  // below 1 re-encodes to a genuine JPEG on both platforms.
  quality: 0.99,
})
```

`launchImageLibraryAsync` uses the system photo picker, so no media-library
permission request is needed.

If an asset still fails, you will hear about it rather than seeing a blank
canvas — `<EditorCanvas onError>` reports an `AssetLoadError` naming the failing
URI. A broken source is remembered rather than retried on every render, and is
announced once per editor session, so a remount does not repeat it:

```tsx
<EditorCanvas onError={(error) => console.warn('asset failed', error)} />
```

Export is stricter: `editor.export()` rejects with `UnresolvedAssetsError`
listing the layer ids whose assets could not be loaded.

## Roadmap

The goal: the default choice for photo editing in React Native — an embeddable,
Instagram-grade editor with zero native code, where preview and export are the same
pixels and any part of the UI can be replaced without forking.

- **0.1** Post profile: LUT filters, 13 adjustments, crop/rotate/straighten, full-res export, headless hooks, default UI — *implemented and hardened on Android*
- **0.2** Story canvas: text (fonts, fill, stroke, shadow), drawing brushes, stickers, layouts, drafts — *implemented and hardened on Android*
- **0.3** Plugin API stabilization, theming polish, docs site, publish to npm
- **Later / separate packages:** cutout stickers (native), video overlays, web renderer (CanvasKit) — `@pictor/core` already runs in any React app today; the full editor can run on web via react-native-web + CanvasKit

Not planned in core: AR effects, music, anything requiring native code.

## Development

```sh
pnpm i               # Node ≥20, pnpm 10
pnpm build           # turbo build all packages
pnpm test            # vitest — core is the bulk
pnpm typecheck       # tsc --noEmit across the workspace
pnpm lint            # eslint
pnpm example         # Expo dev server for apps/example
```

Keep all five green before every commit — CI runs the same five.

The example app needs a dev build (Skia/reanimated are native peers, so Expo Go won't
work): `cd apps/example && npx expo run:android` (or `run:ios`). React and the native
modules are pinned to Expo SDK 54's bundled set via `pnpm.overrides` in the root
`package.json` — RN's bundled renderer requires the *exact* same react version, and the
dev client's native side must match the JS side, so don't loosen those pins casually.

Use the dev client for iteration, but do not use it as the final gesture-performance
measurement: Metro, Fast Refresh, LogBox, and runtime validation add overhead. For an
Android device performance pass, build and install the bundled release variant:

```sh
cd apps/example
npx expo prebuild --platform android
cd android
NODE_ENV=production ./gradlew app:installRelease \
  -PreactNativeArchitectures=arm64-v8a
```

The generated native project is ignored by Git. The APK is written to
`apps/example/android/app/build/outputs/apk/release/app-release.apk`. Change the ABI when
testing a non-ARM64 target. The generated `android/` directory remains example-app build
output and is not part of the library packages.

See `CLAUDE.md` for the non-negotiable invariants, `ARCHITECTURE.md` for the design, and
`IMPLEMENTATION.md` for the phase plan and per-phase test gates.

## Contributing

PRs that add native code or a second render path will be declined kindly. LUT packs,
layer-type plugins, and alternative UIs make great community packages.

## License

MIT
