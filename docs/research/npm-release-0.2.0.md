# Prepared npm release: 0.2.0

Status: prepared locally, **not published**. No release commit, push or tag has
been made during preparation. Registry checks found only 0.1.0 for each of the
five packages below; recheck before publication.

## Versions and publish order

| Package | Version | Change |
| --- | --- | --- |
| @pictor-sdk/core | 0.2.0 | Optional pixel-aligned image cells |
| @pictor-sdk/skia | 0.2.0 | Cell edges, CPU offscreen lifetime, bounded blur sampling |
| @pictor-sdk/luts-classic | 0.2.0 | Core peer compatibility only; LUT assets unchanged |
| @pictor-sdk/ui | 0.2.0 | Six-cell layout, rectangle and crop-to-fill/zoom/pan helpers |
| @pictor-sdk/video-text | 0.2.0 | Core/Skia peer compatibility only |

video-core, video-android, video-skia and video-ui remain 0.1.0. Do **not**
republish those versions. Native dependencies and adapter source are unchanged.

Changesets consumed the two feature/fix changesets and generated changelogs. Its
default peer policy promoted dependents to 1.0.0; the release versions and generated
changelog references were reviewed and corrected to 0.2.0. This is not a stable
1.0 declaration. Lockfile-only installation completed without a lockfile diff:
internal workspace references still resolve to the same local paths, and pnpm
packing resolves public internal peer ranges to the corresponding new versions.

## Checks

- `pnpm verify`: build, API inventory, JS/Kotlin suites, typechecks and lint pass;
  six existing lint warnings, zero lint errors.
- `pnpm release:pack`: all nine tarballs audited for entrypoints, licensing,
  public metadata, resolved peer ranges, forbidden files and Android inputs.
  Auditing all nine is a compatibility check, not a nine-package publish plan.
- Prior Pixel 7 device evidence: 24 Layout cases including boundaries, 60 normal
  exports with bounded graphics memory, and 17 GPU-preview/encoded-export filter
  cases. See [the measured scope](story-layout-device.md).
- iOS is not device-tested by this release. Timxel's picker/gesture integration
  remains a host check.

## Independent packed consumer

A fresh consumer at `/tmp/pictor-020-consumer-fdWAFV` installed all nine audited
tarballs with npm, without workspace links or native install scripts. Peers were
pinned to Expo 54.0.30, React Native 0.81.5, React 19.1.4, Skia 2.2.12,
Reanimated 4.1.1, Worklets 0.5.1 and Gesture Handler 2.28.0.

- npm installation and peer-tree validation passed, with core/Skia and native
  animation peers deduplicated.
- ESM/CommonJS core imports and document serialization round-trip passed.
- All nine real entrypoint paths resolve inside the consumer's own node_modules.
- Public Layout types (`6grid`, cell bounds, crop fitting and `pixelSnap`) and
  `SkiaRenderer.renderDocumentImage` compile under strict TypeScript.
- Expo Android/Hermes export imports all nine packages and bundles the LUT assets.
- Packed Android autolinking resolves `PictorVideoPackage` and the
  `PictorVideoSpec` codegen library; the Android-only plugin/config imports pass.

This is package/build compatibility evidence, not a second device acceptance run.

## Audited artifacts

Local artifact directory:
`/var/folders/fc/l5bnvshs2057xr7scp2v45mh0000gn/T/pictor-release-jf86ov`

`manifest.json` records each tarball's SHA-512 integrity, size and file count.
Publish these audited files, not a newly packed working tree. If package contents
change, rerun verification, packing and the packed-consumer checks first.

After release review and authorisation, commit/push the release and publish only
the following files from that directory, in order:

```sh
npm publish ./core-0.2.0.tgz --access public --registry https://registry.npmjs.org/
npm publish ./skia-0.2.0.tgz --access public --registry https://registry.npmjs.org/
npm publish ./luts-classic-0.2.0.tgz --access public --registry https://registry.npmjs.org/
npm publish ./ui-0.2.0.tgz --access public --registry https://registry.npmjs.org/
npm publish ./video-text-0.2.0.tgz --access public --registry https://registry.npmjs.org/
```

Authenticate locally; never paste tokens or OTPs into source or release notes.
Afterwards verify registry versions, public peer ranges and `dist.integrity`
against the manifest before marking this release published.

## Timxel handoff — only after publication

```sh
pnpm add --save-exact @pictor-sdk/core@0.2.0 @pictor-sdk/skia@0.2.0 @pictor-sdk/ui@0.2.0
```

Use published public imports only, commit Timxel's lockfile, and leave native peers
unchanged. If the optional LUT pack or video-text is installed, upgrade that package
to 0.2.0 too. Replace the host six-cell/rectangle stopgaps with `layoutCellBounds`
and `fitImageToLayoutCell`. Apply `fit.crop`, `fit.pixelSnap` and `fit.transform`
together in one history batch; see [Story Layout](../STORY-LAYOUT.md).
