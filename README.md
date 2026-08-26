# Pictor

**An Instagram-grade photo editor for React Native, built on Skia. Headless core, swappable UI, zero native code.**

Pictor is a library, not an app. Drop in the default editor and get a polished post/story-style editing experience, or throw the UI away and build your own on the same headless core — filters, adjustments, crop, text, stickers, and drawing all keep working.

> Status: pre-release. API is `@experimental` until 1.0. All planned 0.1 + 0.2 features are implemented and unit-tested; on-device hardening is the current focus (see [Implementation status](#implementation-status)).

## Implementation status

All phases of [`IMPLEMENTATION.md`](./IMPLEMENTATION.md) are code-complete, with 141 tests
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

**In progress: on-device hardening**

The example app boots on device (Expo SDK 54 dev client, versions pinned to the SDK's
native-module set). Still to verify on hardware: shader output correctness, filter-strip
and slider performance budgets, export fidelity (preview vs 4× export comparison in Render
Lab), gesture feel, and the manual checklists in `IMPLEMENTATION.md`. Expect fixes here —
this is normal first-hardware territory, not missing features.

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

## Roadmap

The goal: the default choice for photo editing in React Native — an embeddable,
Instagram-grade editor with zero native code, where preview and export are the same
pixels and any part of the UI can be replaced without forking.

- **0.1** Post profile: LUT filters, 13 adjustments, crop/rotate/straighten, full-res export, headless hooks, default UI — *implemented, hardening on device*
- **0.2** Story canvas: text (fonts, fill, stroke, shadow), drawing brushes, stickers, layouts, drafts — *implemented, hardening on device*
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

See `CLAUDE.md` for the non-negotiable invariants, `ARCHITECTURE.md` for the design, and
`IMPLEMENTATION.md` for the phase plan and per-phase test gates.

## Contributing

PRs that add native code or a second render path will be declined kindly. LUT packs,
layer-type plugins, and alternative UIs make great community packages.

## License

MIT
