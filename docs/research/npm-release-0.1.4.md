# Published: @pictor-sdk/video-android 0.1.4

Status: published by the user, tagged latest, and verified on 2026-09-24. The
registry tarball was downloaded and compared byte-for-byte with the audited
artifact; its SHA-512 integrity also matches. Only the Android adapter is versioned; the
other eight packages keep their published versions and compatible peer ranges.

## Scope

- Pass the untrimmed source duration to Media3; clipping must not be applied twice.
- Preserve latched-frame readiness on duplicate seeks before Play.
- Assign each CompositionPlayer frame its own clip window from project PTS and
  compiled boundaries, fixing the held first picture after multi-clip transitions.

No native peer upgrade, speed-range change, export algorithm change or iOS backend.

## Evidence

- Full `pnpm verify` passes (build, API inventory, worklets, JS/Kotlin tests,
  typecheck, lint). Lint has six warnings and zero errors.
- 132 native tests; 533 adapter tests. Device evidence is in
  `docs/qa/composition-start-trim-2026-09-23.md` and
  `docs/qa/composition-multi-clip-preview-2026-09-23.md`.
- Timxel on Pixel 7/API 36: three videos, trim, playback across both seams,
  backwards scrub/replay; exported file independently decoded on 2026-09-24.
  Timeline 14.829 s → export 14.848104 s, 444 H.264 frames, displayed 1080×1920,
  AAC stereo. Correct clip content/order in 70 samples, trimmed marker starts
  at frame 36, second/third audio tones 880/440 Hz.
- `release:pack` passes. Installed the exact tarball in an isolated consumer;
  Expo autolinking resolves PictorVideoPackage/PictorVideoSpec from that install,
  not the checkout. Expo plugin loads; codegen/native inputs and consumer rules
  are present. Fixed Kotlin files are byte-identical to tested checkout sources.
- Timxel: 220 tests, typecheck, touched-file lint; iOS production bundle excludes
  all Pictor video packages. Its working tree remains locally linked until publish.

## Artifact

Persistent sibling directory (outside git):
`../pictor-releases/video-android-0.1.4/video-android-0.1.4.tgz`

- 99 files, 740708 bytes
- Peer `@pictor-sdk/video-core: ^0.1.1`
- Integrity:
  `sha512-0RBAnoRco/LRlmekXq/AE89H7obbyucKV2p2NtEptJrKzyk/zAbW4UjDgQ+YcSDJKC+h925K93E/qVO/uLTfKg==`

The user published this audited artifact. Original command, recorded for provenance
(do not republish the same version):

```sh
npm publish ../pictor-releases/video-android-0.1.4/video-android-0.1.4.tgz --access public
```

After publication: verify registry integrity, disable Timxel local mode, pin
0.1.4, install, run the no-local-deps gate, rebuild and smoke-test the Pixel,
then complete the PR merges. Do not merge Timxel while its committed adapter
pin is still 0.1.3; that artifact lacks these fixes. Neither a workspace-linked
build nor this isolated package audit replaces the published-package smoke test.

Limits unchanged: one Android device/vendor, legacy flow on iOS/API 24–28,
recovery thread residue and non-persistent upload retry remain tracked.
