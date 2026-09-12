# IMPLEMENTATION.md — Pictor

Brief, phased, gated: a phase starts only when the previous phase's criteria pass. Claude Code works top to bottom.

## Phase 0 — Scaffold (½ day)

Monorepo (pnpm + turbo), four packages + Expo example, tsconfig strict, eslint/prettier, vitest, tsup, changesets, GitHub Actions running `build · test · typecheck · lint`. Seed `packages/core/src/types.ts` from `editor-core.types.ts` verbatim.

**Pass when:** `pnpm i && pnpm build && pnpm test && pnpm typecheck && pnpm lint` all green in CI; example app boots showing a placeholder screen.

## Phase 1 — Core engine (2–3 days)

Reducer for the full `Command` union, history with batching + 100-cap, `createDocument`, `serialize`/`deserialize` + migration runner, vanilla store + `useSyncExternalStore` bindings, plugin registry (layerTypes/tools/luts/fonts, duplicate ids throw), `corePlugin` registering the five built-in layer types (data only, no rendering yet), profile resolution.

**Tests (node, vitest — target ≥90% line coverage on core):**
- Every command: applies correctly, is immutable (input doc unchanged), unknown ids are no-ops that don't throw.
- Undo/redo round-trips; a begin/endBatch gesture of 50 transforms = one undo step; redo stack clears on new command.
- serialize→deserialize is deep-equal; unknown layer types survive round-trip; a v1→v2 migration fixture upgrades.
- Registry: duplicate layer type throws; profile with unknown tool id throws at init.
- Hooks: state updates propagate; selection/activeTool never appear in serialized output.

## Phase 2 — Renderer: image pipeline (3–4 days)

`<EditorCanvas/>` (viewport → scale mapping), async asset cache, image layer renderer with crop/straighten, LUT `RuntimeShader` with intensity mix, composed adjustment chain (matrix product + SkSL + convolution, fixed order), `exportDocument` via offscreen surface, `renderThumbnail` + cache.

**Spike (do first, timeboxed 1 day):** text `perLine` fill via Paragraph line metrics. Outcome recorded as `// DECISION:` — implement in Phase 5 or demote to `@experimental` with `solid` fallback.

**Tests:**
- Unit (node where possible): adjustment matrix composition against known fixtures; LUT strip coordinate math; export dimension clamping (`scale`, `maxDimension`).
- Example-app manual screen "Render Lab": same doc at 1× and 4×, 4× downsampled — visually identical; a checklist item in the PR.
- Every adjustment at 0 is a provable no-op (matrix = identity ⇒ skip pass).
- Export of doc with unresolved asset rejects with layer ids.

## Phase 3 — Interaction (2–3 days)

Gesture composition (pan/pinch/rotate on UI thread, commit-on-end with batch), hit-testing with per-type override, selection state + selection chrome (handles, dashed bbox) rendered only when `!isExport`, rotation/center snapping with optional haptic callback.

**Tests:** hit-test math unit tests (inverse transform, rotated layers, anchor offsets); gesture commit produces exactly one history entry; snap thresholds unit-tested. Manual: drag/pinch/rotate at 60fps on a mid-range Android (checklist).

## Phase 4 — Default UI: Post profile (3–4 days)

`@pictor-sdk/ui`: `<Editor>` with slots, TopBar (cancel/undo/redo/next), Filter tab (thumbnail strip, second-tap intensity slider), Adjust tab (tool grid + centered slider with detent), Crop tool (aspect presets from profile, rotate, straighten dial), theme tokens, export flow with progress.

**Tests:** slot override snapshot tests (replace TopBar, editor still functions); UI dispatches only public commands (lint rule: `@pictor-sdk/ui` may import only public entry points). Manual: full IG-style post edit flow in example app.

## Phase 5 — v0.1 hardening (2 days)

Headless demo screen in example (minimal custom UI, no `@pictor-sdk/ui` import), README examples compile as typechecked snippets, TSDoc on all public exports, `@experimental` tags, changeset + publish dry-run, demo GIF recorded from example app.

**v0.1 ships when:** CLAUDE.md "Definition of done" checklist passes + all CI green + `npm publish --dry-run` clean for the four packages.

## Phase 6 — Story canvas (v0.2, ~2 weeks)

Text layer (fonts via plugin, fill/stroke/shadow, alignment, edit-in-place), draw layer (pen/marker/neon/highlighter/eraser, stroke smoothing), sticker layer (static + animated), z-order UI, drag-to-delete, eyedropper (pixel read from snapshot), layout grids, drafts (serialize to consumer-provided storage callback), STORY_PROFILE in `@pictor-sdk/ui`.

**Tests:** stroke smoothing + distance hit-test units; text measure units; draft round-trip including custom plugin layers; manual story-composition checklist in example app.

## Standing best practices

- Conventional commits; changesets per user-visible change; semver — document `schemaVersion` bumps always come with a migration + test.
- Public API only via package entry points; no deep imports (`exports` map enforced).
- Peer-dep ranges wide (`>=` current minor of skia/reanimated/gesture-handler), verified in CI against lowest supported.
- Every bug fix lands with a regression test.
- No new runtime deps without approval (CLAUDE.md).
- Keep `apps/example` the living documentation: every feature demoed there before it's considered done.
