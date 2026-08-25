# Pictor

**An Instagram-grade photo editor for React Native, built on Skia. Headless core, swappable UI, zero native code.**

Pictor is a library, not an app. Drop in the default editor and get a polished post/story-style editing experience, or throw the UI away and build your own on the same headless core — filters, adjustments, crop, text, stickers, and drawing all keep working.

> Status: pre-release. API is `@experimental` until 1.0. Post profile is the current focus.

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

- **0.1** Post profile: LUT filters, 13 adjustments, crop/rotate/straighten, full-res export, headless hooks, default UI
- **0.2** Story canvas: text (fonts, fill, stroke, shadow), drawing brushes, stickers, free-transform gestures, layouts, drafts
- **0.3** Plugin API stabilization, theming, docs site
- **Later / separate packages:** cutout stickers (native), video overlays, web renderer (CanvasKit)

Not planned in core: AR effects, music, anything requiring native code.

## Contributing

pnpm monorepo. `pnpm i && pnpm test && pnpm example`. See `ARCHITECTURE.md` for design invariants — PRs that add native code or a second render path will be declined kindly. LUT packs, layer-type plugins, and alternative UIs make great community packages.

## License

MIT
