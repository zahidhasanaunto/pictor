# Publishing and contributing

Pictor is a pnpm workspace. Public npm packages use `@pictor-sdk/*`; the root and
example app are private. The first release is 0.1.0 for all nine packages.

## Contributor setup

Clone the repository, use Node 22 and the packageManager-pinned pnpm, then run:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm api:check
pnpm test
pnpm typecheck
pnpm lint
```

Android checks additionally need JDK 17, Android SDK/NDK and the generated example
project (which is gitignored):

```sh
cd apps/example
pnpm exec expo prebuild --platform android --no-install
cd ../..
pnpm test:android
```

Use an isolated example session for device tests, never a user's project. Open a PR
for changes; npm publishing access is not needed to contribute. Add a changeset for
package changes with `pnpm changeset`. Keep native work in the optional adapter.

## Release checklist

1. Verify a clean, reviewed release diff and choose versions using Changesets.
2. Run `pnpm verify` (build, API inventory, JS tests, Kotlin tests, typecheck, lint).
3. Run `pnpm release:pack`. It packs each package using pnpm (which resolves
   workspace version references), audits the contents and checks packed dependencies.
4. Test the packed artifacts outside the workspace. Verify native autolinking and
   TurboModule/codegen inputs for the Android adapter, not only JS imports.
5. Publish the audited tarballs with public access to https://registry.npmjs.org/.
   Use the dependency order recorded by the pack script. Authenticate locally or use
   a separately configured trusted publisher. Never commit npm tokens or OTP codes.
6. Verify every published version, dependency range and registry integrity hash.
7. Record release evidence and commit/tag the reviewed release when authorised.

The first release removes the stale initial changeset: packages were already at
0.1.0 and applying its minor bump would have incorrectly advanced only four of nine.

For pre-1.0 releases, review Changesets' peer-dependent version promotions: its
default peer policy can turn an additive `0.x` release into `1.0.0`. Do not treat
that as an intentional stable release. The prepared 0.2.0 release keeps affected
packages at 0.2.0 and records the reviewed correction in its release notes.
`changeset status` requires a local base-branch ref; on a branch-only checkout,
use `changeset status --since=HEAD` before versioning rather than inventing a main branch.

The pack audit includes **all** packages for compatibility checks. Do not publish
every manifest entry blindly: unchanged versions are already on npm. Publish only
the versioned packages listed in the release notes, in dependency order.

## Support boundaries

The reference build is Expo 54 / React Native 0.81 New Architecture / Skia 2.2.12 /
Reanimated 4.1 / Worklets 0.5.1 on Pixel 7. Image packages have no Pictor-native module.
Video playback/export is Android-only and requires API 29+. Do not present untested
peer-version combinations or iOS video as verified support.

V1 human acceptance explicitly includes the measured shared-clock startup/seam
imperfections. Strict transition timing and automated identity coverage remain
follow-ups, as do second-device encoder validation and replacement-retention work.
Preserve one long-lived editor session/store above navigation in consumer apps.
