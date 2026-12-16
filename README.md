# Pictor

[![CI](https://github.com/zahidhasanaunto/pictor/actions/workflows/ci.yml/badge.svg)](https://github.com/zahidhasanaunto/pictor/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@pictor-sdk/core?label=%40pictor-sdk%2Fcore)](https://www.npmjs.com/package/@pictor-sdk/core)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

**A composable photo and video editor for React Native, built on [Skia](https://shopify.github.io/react-native-skia/).**

[Website](https://zahidhasanaunto.github.io/pictor/) · [npm](https://www.npmjs.com/package/@pictor-sdk/core) · [API surface](./docs/API-SURFACE.md)

Pictor is a library, not an app. Embed it as the post, story or reel editor in
your own product: drop in the default UI for a polished editing experience, or
discard the UI entirely and build your own on the same headless core. Filters,
adjustments, crop, text, stickers and drawing keep working either way.

> **Status: pre-1.0.** The API is experimental and may change in any release
> until 1.0. Every exported name and its stability label is listed in
> [`docs/API-SURFACE.md`](./docs/API-SURFACE.md).

## Features

**Photo editor**

- LUT filters with adjustable intensity and cached live thumbnails
- 13 adjustments: brightness, contrast, saturation, warmth, tint, exposure,
  highlights, shadows, fade, structure, sharpen, grain, vignette
- Crop, rotate and straighten
- Story canvas: text (fonts, fill, stroke, shadow), drawing brushes, stickers,
  multi-photo layouts and a layers panel, all with direct-manipulation gestures
- Undo/redo history, serializable documents and drafts
- Export at document resolution through the same render path as the preview

**Video editor**

- Multi-clip timeline: trim, split, reorder, speed, text overlays and music
- Preview and export through optional native adapters
  (Android via Media3; iOS via AVFoundation, experimental)

**Built to be embedded**

- **Headless first.** Every capability is reachable through hooks. The bundled
  UI is optional and uses the same public API you get.
- **Preview is export.** The on-screen canvas and the exported image are drawn
  by one `renderDocument()` implementation, not two that are kept in sync.
- **Profiles, not flags.** "Post", "Story" or your own surface is a config
  object: canvas size, aspect ratios, ordered tool list, LUT set, export spec.
- **Plugins.** Register your own layer types and tools, each with its own
  renderer and panel, without forking.
- **Bring your own look.** No filters are bundled in the core. Load your own
  LUTs or the optional `@pictor-sdk/luts-classic` pack.
- **No native code in the image editor.** The core, renderer and UI packages are
  TypeScript over peer dependencies. Native code exists only in the optional
  video adapters.

## Packages

| Package | Description | Native code |
| --- | --- | --- |
| [`@pictor-sdk/core`](./packages/core) | Headless document model, commands, history, serialization and React hooks. Runs in plain Node. | No |
| [`@pictor-sdk/skia`](./packages/skia) | Skia renderer: `<EditorCanvas />`, layer renderers, LUT and adjustment pipeline, export, thumbnails. | No |
| [`@pictor-sdk/ui`](./packages/ui) | Default slot-based editor UI, built only on the public headless API. | No |
| [`@pictor-sdk/luts-classic`](./packages/luts-classic) | Optional pack of 12 original LUT looks. | No |
| [`@pictor-sdk/video-core`](./packages/video-core) | Headless video timeline: model, commands, history, serialization, playback arithmetic. Runs in plain Node. | No |
| [`@pictor-sdk/video-skia`](./packages/video-skia) | Time-aware Skia compositor and preview for video. | No |
| [`@pictor-sdk/video-ui`](./packages/video-ui) | Customizable timeline and editor components. | No |
| [`@pictor-sdk/video-text`](./packages/video-text) | Opt-in text overlay renderer for video. | No |
| [`@pictor-sdk/video-android`](./packages/video-android) | Android video playback and export adapter (Media3). | Yes |
| [`@pictor-sdk/video-ios`](./packages/video-ios) | iOS video playback and export adapter (AVFoundation). Experimental. | Yes |

Install only what you use. Everything marked "No" is TypeScript over peer
dependencies, with no podspec, Gradle code or config plugin.

## Requirements

- React Native 0.76 or newer, New Architecture only
- Peer dependencies, installed once in the host app:
  `@shopify/react-native-skia`, `react-native-reanimated`,
  `react-native-gesture-handler` and `react-native-worklets`

The reference host, and the combination the library is tested against, is
Expo SDK 54, React Native 0.81, React 19.1, Skia 2.2.12, Reanimated 4.1 and
Worklets 0.5.1. Wider peer ranges are declared in each `package.json`, but they
are not a claim that every combination has been verified on a device.

## Installation

```sh
npm install @pictor-sdk/core @pictor-sdk/skia @pictor-sdk/ui @pictor-sdk/video-core

# peer dependencies
npm install @shopify/react-native-skia react-native-reanimated \
  react-native-gesture-handler react-native-worklets

# optional filter pack
npm install @pictor-sdk/luts-classic
```

`@pictor-sdk/video-core` is a peer of the renderer, which uses its frame-timing
helpers for animated stickers. It is pure TypeScript and adds no native code.

Keep React, React Native, Skia, Reanimated and Worklets as single instances in
your app. The rest of the video packages are installed separately; see
[Video](#video).

## Quick start

### Default editor

```tsx
import { Editor, POST_PROFILE } from '@pictor-sdk/ui'
import { lutsClassic } from '@pictor-sdk/luts-classic'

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

### Story editor

The Story profile adds text, drawing, stickers, layouts, direct-manipulation
gestures and the layers panel. Your app supplies its content catalogs and
decides where the exported bytes go:

```tsx
import { Editor, STORY_PROFILE } from '@pictor-sdk/ui'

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

### Headless: your own UI

Skip `@pictor-sdk/ui` and drive the editor from hooks:

```tsx
import { EditorProvider, POST_PROFILE, useEditor, useLuts } from '@pictor-sdk/core'
import { lutsClassic } from '@pictor-sdk/luts-classic'
import { EditorCanvas } from '@pictor-sdk/skia'

function MyFilterStrip() {
  const { document, dispatch } = useEditor()
  const luts = useLuts()
  const imageId = document.layers[0]!.id
  return luts.map((lut) => (
    <Thumb
      key={lut.id}
      lut={lut}
      onPress={() =>
        dispatch({
          type: 'layer/patchData',
          id: imageId,
          patch: { color: { lut: { id: lut.id, intensity: 1 } } },
        })
      }
    />
  ))
}

export function MyEditor() {
  return (
    <EditorProvider profile={POST_PROFILE} plugins={[lutsClassic]}>
      <EditorCanvas style={{ flex: 1 }} />
      <MyFilterStrip />
    </EditorProvider>
  )
}
```

## Customization

### Profiles

A profile describes an editing surface:

```ts
import type { EditorProfile } from '@pictor-sdk/core'

const STORY: EditorProfile = {
  id: 'story',
  canvas: { width: 1080, height: 1920 },
  aspects: [9 / 16],
  tools: ['sticker', 'text', 'draw', 'filter', 'adjust'],
  export: { format: 'jpeg', quality: 0.9 },
}
```

### Slots and theme

`<Editor>` is composed from replaceable parts. Pass `slots` to swap individual
pieces of the default UI and `theme` to restyle it with a token object, without
giving up the rest.

### Plugins

Add a layer type with its own renderer and tool panel:

```tsx
import type { EditorPlugin } from '@pictor-sdk/core'

export const priceTag: EditorPlugin = {
  id: 'acme.price-tag',
  layerTypes: [
    {
      type: 'acme.priceTag',
      defaultData: { amount: '$0', currency: 'USD' },
      render: ({ layer, scale }) => <PriceTagSkia data={layer.data} scale={scale} />,
      measure: () => ({ width: 0.3, height: 0.1 }),
    },
  ],
  tools: [{ id: 'acme.priceTag', label: 'Price', surfaces: ['story'], Panel: PricePanel }],
}
```

The plugin API is `@experimental` until 1.0.

## Video

Video is a separate, optional set of packages. The timeline model lives in
`@pictor-sdk/video-core`, which is pure TypeScript and can be used on its own:

```ts
import {
  createVideoClip,
  createVideoHistory,
  createVideoProject,
  secondsToMicros,
  serializeVideo,
} from '@pictor-sdk/video-core'

const intro = createVideoClip(
  'video',
  { uri: introUri },
  { duration: secondsToMicros(6), size: { width: 1080, height: 1920 } },
)
const history = createVideoHistory(createVideoProject({ clips: [intro] }))

history.apply({ type: 'clip/trim', id: intro.id, sourceIn: 0, sourceOut: secondsToMicros(3) })
history.apply({ type: 'history/undo' })

const draft = serializeVideo(history.present)
```

Timeline time is integer microseconds, never floating-point seconds.

Decoding and encoding need a native adapter:

```sh
npm install @pictor-sdk/video-core @pictor-sdk/video-skia \
  @pictor-sdk/video-ui @pictor-sdk/video-text @pictor-sdk/video-android
```

**Android.** Add `"@pictor-sdk/video-android"` to the `plugins` array of your
Expo app config, then run `npx expo prebuild` and rebuild the app. The adapter is
a native module, so it needs a development or release build and does not run in
Expo Go. It builds with `minSdkVersion` 24; the code paths for API 24 to 28 have
not yet been verified on a device. See the
[package README](./packages/video-android).

**iOS.** `@pictor-sdk/video-ios` is experimental. Its
[package README](./packages/video-ios) records what has been verified and what
has not.

Two things to know before integrating:

- Own one long-lived video session and store above your editor's navigation, so
  that unmounting a screen does not take the project with it. The example app's
  [`VideoSession.tsx`](./apps/example/src/media/VideoSession.tsx) shows the
  pattern.
- Picking media, permissions, durable storage of sources and the destination of
  exported files belong to the host app. Licensed music catalogs, transcription
  and text-to-speech are host integrations too: Pictor provides the timeline and
  the contracts, not the content or services.

The example app's Reels editor is the reference integration of all the video
packages together.

## Image inputs and normalization

Pictor decodes whatever the platform's Skia build can decode:

| Input | Support |
| --- | --- |
| JPEG, PNG, WebP file or remote URIs | Expected everywhere, and what the library is tested against |
| `data:` URIs (base64) | Supported; decoded inline with no fetch |
| HEIF/HEIC | Decoder-dependent. Do not assume it works. |
| Anything else | Whatever the platform decoder happens to accept |

The image packages ship no native code, so they have no transcoder:
**acquiring and normalizing images is the host app's job.** Photo pickers and
cloud providers often hand back HEIF, sometimes in a cache file whose extension
claims otherwise. Normalize anything questionable to a real JPEG or PNG file
before building the document, and prefer a file URI over base64 so a
full-resolution photo does not sit in memory twice.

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

If an asset still fails to load, `<EditorCanvas onError>` reports an
`AssetLoadError` naming the failing URI instead of leaving a silent blank
canvas. A broken source is remembered rather than retried on every render and is
reported once per editor session.

```tsx
<EditorCanvas onError={(error) => console.warn('asset failed', error)} />
```

Export is stricter: `editor.export()` rejects with `UnresolvedAssetsError`,
listing the layer ids whose assets could not be loaded.

## Example app

[`apps/example`](./apps/example) is an Expo app that demonstrates every package:
the default Post and Story editors, a headless editor built only on core hooks
and `<EditorCanvas />`, a headless video timeline, and the Reels editor.

```sh
pnpm install
pnpm build
cd apps/example
npx expo run:android   # or: npx expo run:ios
```

It needs a development build rather than Expo Go.

## Documentation

- [`ARCHITECTURE.md`](./ARCHITECTURE.md): package graph, document model,
  rendering pipeline, gestures, plugins
- [`docs/API-SURFACE.md`](./docs/API-SURFACE.md): every exported name and its
  stability label
- [`docs/STORY-LAYOUT.md`](./docs/STORY-LAYOUT.md): host guide to fixed-cell
  Story layouts
- [`docs/RELEASING.md`](./docs/RELEASING.md): contributor setup, release
  checklist and support boundaries
- [`docs/MILESTONES.md`](./docs/MILESTONES.md): implementation status and the
  milestone-by-milestone engineering record, including device measurements
- [`docs/research`](./docs/research): design research and investigation notes

## Roadmap

Tracked in detail in [`docs/MILESTONES.md`](./docs/MILESTONES.md). In short:

- Production hardening and a stable package release
- Video editor accessibility: timeline clips are not yet exposed to screen
  readers
- Stabilizing the iOS video adapter and validating export across more Android
  devices
- Plugin API stabilization on the way to 1.0

Out of scope for v1: AR and face effects, cutout or segmentation stickers,
custom shader execution, collaboration and a web renderer.

## Development

Requires Node 20 or newer and pnpm 10.

```sh
pnpm install
pnpm build        # build all packages
pnpm test         # unit tests (vitest)
pnpm typecheck    # tsc --noEmit across the workspace
pnpm lint         # eslint
pnpm api          # regenerate docs/API-SURFACE.md
pnpm verify       # everything CI runs, in order
pnpm example      # Expo dev server for apps/example
```

Run `pnpm verify` before opening a pull request. It builds first, then checks
the API surface, the tests, types and lint. `pnpm test` alone is not enough,
because the API-surface check reads the built type declarations.

`verify` also runs the Android adapter's Kotlin tests, which need JDK 17, the
Android SDK and the generated example project. See
[`docs/RELEASING.md`](./docs/RELEASING.md) for that setup.

## Contributing

Issues and pull requests are welcome.

- Add a changeset for any package change: `pnpm changeset`.
- Use small conventional commits (`feat(core): …`, `fix(skia): …`).
- Every exported name is a compatibility promise. If your change adds or removes
  one, regenerate `docs/API-SURFACE.md` with `pnpm api` and explain the diff.
- Native code belongs only in the video adapter packages, and there is one
  scene resolver shared by preview and export. Changes that add native code to
  the image packages or a second render path will be declined. The full list of
  design invariants is in [`CLAUDE.md`](./CLAUDE.md).

LUT packs, layer-type plugins and alternative UIs make great community
packages.

## License

[MIT](./LICENSE)
