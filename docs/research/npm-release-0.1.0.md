# Public package release: 0.1.0

Date: 2026-09-12. Scope: `@pictor-sdk`. npm account `auuntoo` is the organisation owner.

## Preparation verified

- All nine packages renamed from the unreleased `@pictor` scope, including imports,
  example config, peer ranges, source-boundary tests, API inventory and tooling.
- Explicit public npm access, repository metadata, per-package README and MIT license.
- Android tarball includes `react-native.config.js`, Expo plugin, Kotlin/C++/CMake,
  manifest and TurboModule input. Native build outputs and JVM tests excluded.
- UI Worklets peer range now includes the tested 0.5.1 instead of rejecting it.
- Stale four-package initial changeset removed; all first-release versions are 0.1.0.
- Full `pnpm verify` passed: build, API inventory, 3,562 JS tests, Kotlin suite,
  workspace typechecks and lint. `git diff --check` passed.
- `pnpm release:pack` audited all nine tarballs, resolved internal workspace ranges
  to `^0.1.0`, checked entrypoints/native inputs, and recorded SHA-512 integrity.
- No private-key/token patterns detected in unpacked artifacts; no signing files,
  credentials, native build output or nested node_modules in the package inventories.

## Independent packed consumer

A fresh temporary consumer outside the workspace installed all nine tarballs via npm,
with Expo 54.0.30, RN 0.81.5, React 19.1.4, Skia 2.2.12, Reanimated 4.1.1,
Worklets 0.5.1 and Gesture Handler 2.28.0. Native install scripts were not run.

- npm resolved internal peers locally and deduplicated the native peers.
- ESM and CommonJS core imports and document round-trip passed.
- Every package entrypoint resolved from the consumer's own node_modules.
- Expo config plugin evaluation and Android prebuild passed.
- Android autolinking found PictorVideoPackage and PictorVideoSpec in the tarball.
- React Native codegen generated the PictorVideoSpec Java/C++ artifacts.
- Expo Android/Hermes export imported all nine packages and bundled the LUT PNGs.

This is a packaging/build smoke test, not a fresh device acceptance run. Pixel 7
product acceptance remains the previously recorded evidence. iOS video is not supplied.

## Contributor CI

The Android CI job now generates the gitignored example Android project before calling
the Kotlin suite. Previously a fresh checkout lacked the Gradle wrapper/project.

## Publication

The first publish attempt (`@pictor-sdk/core@0.1.0`) was refused with E403:
"Two-factor authentication or granular access token with bypass 2fa enabled is
required to publish packages." npm login and organisation ownership were verified,
but that credential does not authorise publishing under npm's authentication policy.
That attempt published nothing. The owner subsequently completed publication with
local npm authentication. All nine `@pictor-sdk/*@0.1.0` packages are now public.
Each registry `dist.integrity` SHA-512 matches its audited release tarball exactly;
the published internal peer ranges use `@pictor-sdk/*` at `^0.1.0`.
Never put a token or OTP in this document or chat.
