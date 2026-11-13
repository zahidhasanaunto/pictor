# Animated-layer release preparation — 2026-11-13

Status: prepared on isolated branch `release/animated-layers`, based on accepted Pictor `4d7860c`. Not pushed, merged or published at this checkpoint.

The user requested version bumps and a merge to main for npm publication. Inspection found that main (`2b37e1f`) predates staging (`dbf4a45`, including the iOS adapter and Android fixes), and GitHub has only CI, not a publishing workflow. Merge scope and publication mechanism are awaiting clarification. An existing staging PR is #2. Do not infer a completed release from these version numbers.

## Versions

| Package | Prepared version |
| --- | --- |
| @pictor-sdk/core | 0.3.0 |
| @pictor-sdk/luts-classic | 0.3.0 |
| @pictor-sdk/skia | 0.4.0 |
| @pictor-sdk/ui | 0.4.0 |
| @pictor-sdk/video-android | 0.2.0 |
| @pictor-sdk/video-core | 0.2.0 |
| @pictor-sdk/video-ios | 0.2.0 |
| @pictor-sdk/video-skia | 0.2.0 |
| @pictor-sdk/video-text | 0.3.0 |
| @pictor-sdk/video-ui | 0.2.0 |

The existing animated-layer changeset is consumed in this release. Changesets' peer-dependency propagation proposed major releases for dependent pre-1.0 packages; the explicit minor bumps here retain pre-1.0 status. `workspace:^` peers resolve to the new versions when packed. LUT, text and iOS bumps carry compatibility changes, not new device claims. Changelogs distinguish them. The pnpm lockfile remains unchanged because workspace links are unchanged.

## Preparation and verification

A fresh isolated checkout was installed and the example was prebuilt locally without installing or launching an app. The example's generated-project test still hardcoded minimum Android SDK 29 although the adapter's documented build floor is 24; it now checks the exported plugin constant. No SDK runtime behavior was changed for this correction.

`pnpm release:pack` audited all ten tarballs; a separate check verified all 14 internal peer ranges match the prepared versions. Audited artifacts and integrity manifest are at `/var/folders/js/xlkvx65j2k78gz4h0qp320xr0000gn/T/pictor-release-DpZPJJ/manifest.json` (local, temporary). `pnpm verify` passed (build, API surface, worklet ordering, JavaScript suites, Android Kotlin suite, typechecks and lint). Lint reported 0 errors and 7 warnings. The generated-project tests now ran rather than being skipped. Full logs are recorded in the shared release evidence. This is not new phone/iOS acceptance.

## Publication boundary

No credentials were read or changed. `npm whoami` returned 401 and GitHub exposes no npm publishing workflow; a push alone is not verified to publish packages. The original runtime-linked Pictor worktree, Timxel checkout and Metro servers are unchanged. After authorized publication, verify registry versions/integrities before replacing Timxel's local links in a separately assigned integration task.
