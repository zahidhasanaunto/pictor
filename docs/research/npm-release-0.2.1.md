# Prepared npm release: 0.2.1

Status: prepared locally, **not published**. No commit, push or tag was made
during preparation. Registry checks on 2026-09-13 found 0.1.0 and 0.2.0 only
for Skia and UI. Recheck before publishing if publication is delayed.

## Publish only these packages, in order

1. `@pictor-sdk/skia@0.2.1`: publish text measurements after scene commit,
   keeping abandoned renders out of live hit geometry.
2. `@pictor-sdk/ui@0.2.1`: catch measurements committed before the gesture
   subscription mounts. Packed Skia peer dependency is `^0.2.1`.

Core remains 0.2.0. All other package versions remain unchanged and must not be
republished. Native peers and runtime dependencies are unchanged. New React test
dependencies are development-only. Changesets consumed the patch changeset and
updated the two versions/changelogs without promoting other packages.

## Verification

- `pnpm verify` passes: build, API inventory, JS tests, Kotlin suite, typechecks
  and lint. Six existing lint warnings, no errors.
- `git diff --check` is clean.
- `pnpm release:pack` audits all nine packages; that is a compatibility audit,
  not a nine-package publish plan.
- Both release archives' source, bundles, declarations and documentation match
  the working tree byte-for-byte. Packed manifests resolve workspace peer ranges.
- Prior Pixel 7 verification of this patch: two native fixture runs covering
  text edit, undo/redo, remount, deletion/restoration and PNG export; real text
  selection works. Development React regression tests reject the old behavior.
  See [measurement evidence](text-measure-publication.md). No iOS device claim.
- `npm publish --dry-run` succeeds for both exact archives, with integrity
  identical to the pack manifest. Dry runs do not publish or reserve versions.

## Independent packed consumer

`/tmp/pictor-021-consumer-GCePPH` installed the two audited tarballs and **registry
Core 0.2.0**, with no workspace links and native installation scripts disabled.
It pins Expo 54.0.30, RN 0.81.5, React 19.1.4, Skia 2.2.12, Reanimated 4.1.1,
Worklets 0.5.1 and Gesture Handler 2.28.0.

- Installation and `npm ls` pass; SDK/native peers are deduplicated.
- Package versions and CJS/ESM/types/React Native entrypoint files resolve inside
  the consumer, not the workspace. Core's runtime import works.
- Strict TypeScript compilation passes for public measurement-store and Layout
  APIs against the installed packages.
- Expo Android export builds a 1,342-module Hermes bundle using EditorCanvas,
  EditorProvider, InteractionProvider and LayerGestureSurface.

This is packed-package/build evidence, not a new device or Timxel acceptance run.

## Artifacts

Directory:
`/var/folders/fc/l5bnvshs2057xr7scp2v45mh0000gn/T/pictor-release-BbNeqg`

`manifest.json` contains the audit and SHA-512 integrity values. Publish the
audited files, not newly packed working-tree contents.

| File | Bytes | Integrity |
| --- | ---: | --- |
| skia-0.2.1.tgz | 202514 | sha512-T2tQZgpuxH9Hf4oYWCjS1Kudoyj36FLqUsntc3wZalDztSHT6FPkjLZmuDOUWXiNKa3f7wx/+2NWKawpMavr2Q== |
| ui-0.2.1.tgz | 323910 | sha512-ztC1RtEcNJNY+RMbhs6ikMWAUXBtVmE22cwJJZKnMdqnBnaf+beXMcyGOdShzRqpN5HPudz6qxVAJJVnSHXjdA== |

When ready, run locally:

```sh
cd /var/folders/fc/l5bnvshs2057xr7scp2v45mh0000gn/T/pictor-release-BbNeqg
npm publish ./skia-0.2.1.tgz --access public --registry https://registry.npmjs.org/
npm publish ./ui-0.2.1.tgz --access public --registry https://registry.npmjs.org/
```

Afterward, check both versions' registry `dist.integrity` against this manifest
and verify UI's `@pictor-sdk/skia` peer is `^0.2.1`. Do not share tokens or OTPs.

## Timxel handoff — after publication

```sh
pnpm add --save-exact @pictor-sdk/core@0.2.0 @pictor-sdk/skia@0.2.1 @pictor-sdk/ui@0.2.1
```

Commit Timxel's lockfile, keep native peers unchanged, and retest adding/editing
text near mount and after picker return. Use public package imports only, without
node_modules patches or a warning-suppression workaround. This patch does not
address host pinch-preview math, Google authentication or Instagram UI parity.
