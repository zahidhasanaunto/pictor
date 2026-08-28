# CLAUDE.md — Pictor

> Working name "Pictor" (`@pictor/*` scope) — verify npm availability before first publish; renaming is a find-replace, do it before v0.1 if needed.

## What this is

An open-source (MIT), Instagram-grade photo editor **library** for React Native, built on `@shopify/react-native-skia`. Not an app. Consumers embed it as their post / story / reel editor and can replace any part of the UI. Ships **zero native code** — pure TS/TSX over peer dependencies.

## Non-negotiable invariants

Violating any of these requires stopping and asking the user first.

1. **Single render path.** Preview and export both call `renderDocument()`. There is never a second drawing implementation. Differences are only `scale` and `isExport`.
2. **Normalized coordinates.** The document stores 0..1 units relative to document size. Pixels exist only inside the renderer and gesture translation, never in `EditorDocument`.
3. **Closed command set.** All mutations go through the `Command` union and one reducer. Plugins never add reducer branches; they patch their layer's `data` via `layer/patchData`.
4. **Zero native code.** No podspec, no gradle, no config plugin, no native module — in any package, ever. Capabilities needing native (cutout, AR, video) are out of scope or future optional packages.
5. **`@pictor/core` imports nothing from react-native or Skia.** It must run and be fully testable in plain Node.
6. **Skia, Reanimated, Gesture Handler are peerDependencies** everywhere. Never dependencies.
7. **The types contract.** `packages/core/src/types.ts` is the source of truth (seeded from `editor-core.types.ts`). Additive changes are fine; changing or removing existing shapes requires explicit user approval in the session.
8. **No IG trademarks.** No "instagram" in package names or exports; no Meta filter names (Clarendon, Juno, etc.) for LUTs. Invent our own names.

## Repo layout

```
packages/core          pure TS: types, reducer, history, serialize, migrations, react hooks (react peer only)
packages/skia          renderer: <EditorCanvas/>, layer renderers, LUT shader, adjustments, export, thumbnails
packages/ui            default UI built ONLY on public hooks/slots from core
packages/luts-classic  optional LUT pack (assets + definitions)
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

Video/timeline playback, AR/face effects, cutout/segmentation stickers, music, `customShader` execution, collaboration, web renderer. Type fields for these may exist — leave them inert.

## Definition of done (v0.1)

Post profile end-to-end in the example app: pick photo → LUT filter strip with cached live thumbnails → 13 adjustments → crop/rotate/straighten → export JPEG at document resolution → export pixels match preview (see IMPLEMENTATION.md §Tests). Headless: the example app includes one screen that rebuilds a minimal editor UI using only `@pictor/core` hooks + `<EditorCanvas/>`, proving `@pictor/ui` is optional.
