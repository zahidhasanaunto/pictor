# CLAUDE.md — Pictor

> Public name "Pictor", npm scope `@pictor-sdk/*`. All package imports, peer dependencies and Expo plugin entries use this scope.

## What this is

An open-source (MIT), Instagram-grade photo and video editor **library** for React Native, built around `@shopify/react-native-skia`. Not an app. Consumers embed it as their post / story / reel editor and can replace any part of the UI. The image editor and all core/timeline/UI packages ship as pure TS/TSX over peer dependencies; production video decoding and encoding live only in separately installable native adapter packages.

## Non-negotiable invariants

Violating any of these requires stopping and asking the user first.

1. **One scene, one resolver.** Image preview and export both call `renderDocument()` — unchanged, and still a single drawing implementation.

   **Video is a controlled relaxation, forced by a measured failure.** Preview and export must use the same time-aware **scene resolver and command representation**. Platform raster backends may differ, but each must pass pixel-conformance gates. Scene selection, timing, placement, transforms, opacity and overlay ordering may exist **only** in the shared resolver — two independent project interpreters are never permitted.

   The relaxation is from "same drawing implementation" to "same scene, conformant backends", and it is not a convenience. The V3.3 gate established that Media3 creates a fresh GL thread and EGL context per export, that the Reanimated UI runtime offers no synchronous entry from an arbitrary native thread, and that a Skia context made for Transformer's EGL context would have to be released on a thread Media3 destroys. "Skia composes inside a `GlEffect`" therefore meant reimplementing the composition in C++ — the second renderer this invariant exists to prevent, wearing its name. See the V3.3 section of `docs/MILESTONES.md`.
2. **Normalized spatial coordinates; integer media time.** Documents store spatial values in 0..1 units relative to document size. Pixels exist only inside renderers and gesture translation. Video timelines store integer microseconds or rational frame time — never floating-point seconds.
3. **Closed command sets.** All image mutations go through the image `Command` union and reducer; all video mutations go through the video command union and reducer. Plugins never add reducer branches; they patch data through declared generic patch commands.
4. **Native code is adapter-only.** `@pictor-sdk/core`, `@pictor-sdk/skia`, `@pictor-sdk/ui`, `@pictor-sdk/video-core`, `@pictor-sdk/video-skia` and `@pictor-sdk/video-ui` contain no podspec, Gradle code, config plugin or native module. Native decoding/encoding is permitted only in separately installable `@pictor-sdk/video-*` adapter packages. The existing image packages must never acquire a native dependency, and video-native adapters must never become mandatory dependencies of core, Skia or UI packages.
5. **Core packages import nothing from React Native or Skia.** `@pictor-sdk/core` and `@pictor-sdk/video-core` must run and be fully testable in plain Node.
6. **Skia, Reanimated, Gesture Handler are peerDependencies** everywhere. Never dependencies.
7. **The types contract.** `packages/core/src/types.ts` is the source of truth (seeded from `editor-core.types.ts`). Additive changes are fine; changing or removing existing shapes requires explicit user approval in the session.
8. **No IG trademarks.** No "instagram" in package names or exports; no Meta filter names (Clarendon, Juno, etc.) for LUTs. Invent our own names.

## Repo layout

```
packages/core          pure TS: types, reducer, history, serialize, migrations, react hooks (react peer only)
packages/skia          renderer: <EditorCanvas/>, layer renderers, LUT shader, adjustments, export, thumbnails
packages/ui            default UI built ONLY on public hooks/slots from core
packages/luts-classic  optional LUT pack (assets + definitions)
packages/video-core    pure TS: timeline, commands, history, serialization, playback arithmetic
packages/video-skia    optional time-aware video preview/compositor over public video-core contracts
packages/video-ui      optional Reels-style timeline and controls over public contracts
packages/video-*       separately installable decoder/export adapters; only adapter packages may be native
apps/example           Expo app: demo, manual test bed, GIF source
```

Tooling: pnpm workspaces + turborepo, TypeScript strict, tsup builds, vitest, eslint + prettier defaults, changesets for versioning. RN 0.76+ / New Architecture only.

## Commands

```
pnpm i                 install
pnpm build             turbo build all packages
pnpm test              vitest (core is the bulk)
pnpm typecheck         tsc --noEmit across workspace
pnpm lint              eslint
pnpm example           start the Expo example app
pnpm api               regenerate docs/API-SURFACE.md
pnpm verify            build → api:check → test → typecheck → lint
```

Run `pnpm verify` before every commit. CI runs the same thing.

`pnpm test` alone is not sufficient: the API-surface check reads the built
`.d.ts` and `turbo test` does not depend on `build`, so it skips on a fresh
clone. `verify` builds first and runs `api:check` as its own gate.

`verify` also runs the adapter's Kotlin suite (`test:android`). It did not, and
a change to `FrameClock`'s identity check left four Kotlin tests red for several
commits with every JS gate green. CI runs it too, as a separate `android` job
with a JDK and the Android SDK — separate because a JS-only change should not
wait on a toolchain it does not touch.

Every exported name is a compatibility promise recorded in `docs/API-SURFACE.md`.
Adding or removing one is a reviewable change — regenerate with `pnpm api` and
explain the diff. Nothing is labelled `stable` until it is tagged `@stable`
deliberately; the default before 1.0 is `pre-1.0`.

## Workflow rules

- Follow `IMPLEMENTATION.md` phases in order; do not start a phase before the previous phase's test criteria pass.
- Core is TDD: write the reducer/history/serialization test first.
- Small conventional commits (`feat(core): …`, `fix(skia): …`). One concern per commit.
- New runtime dependency in any package → ask first. Dev-deps are fine.
- Public API additions get TSDoc. Anything unstable is tagged `@experimental` (the whole plugin API is `@experimental` until 1.0).
- When a decision isn't covered here or in `ARCHITECTURE.md`, prefer the boring option and leave a `// DECISION:` comment.

## Out of scope for v1 (do not build, even if easy)

AR/face effects, cutout/segmentation stickers, `customShader` execution, collaboration, and the web renderer. Licensed music catalogs, transcription and text-to-speech services are host integrations: Pictor provides the timeline and injectable contracts, not proprietary services or content.

## Definition of done (v0.1)

Post profile end-to-end in the example app: pick photo → LUT filter strip with cached live thumbnails → 13 adjustments → crop/rotate/straighten → export JPEG at document resolution → export pixels match preview (see IMPLEMENTATION.md §Tests). Headless: the example app includes one screen that rebuilds a minimal editor UI using only `@pictor-sdk/core` hooks + `<EditorCanvas/>`, proving `@pictor-sdk/ui` is optional.
