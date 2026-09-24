# Lowering the video adapter's build floor to 24

`@pictor-sdk/video-android` declared `minSdk 29` from its first release. The
number was never a technical requirement — the module's own comment said so —
but it was load-bearing for every consumer, because installing the adapter
raises the *host's* floor. A host on 24 had to drop Android 7.0 through 9.0 for
its whole app to gain a video editor.

This records what was audited to move it to 24, and — more importantly — what
that number does and does not claim.

## What 24 claims

**That the module builds and links at 24.** Nothing more.

- Media3 1.9.4 declares `minSdkVersion="23"` in all four AARs used
  (`exoplayer`, `effect`, `transformer`, `common`). Read out of the artifacts,
  not from documentation.
- React Native 0.76+ requires 24, so 24 is the real floor either way.
- `:pictor-sdk_video-android:assembleRelease` succeeds at `minSdk 24`, Kotlin and
  the CMake target both. `CMakeLists.txt` sets no `ANDROID_PLATFORM` of its own,
  so the NDK platform follows the module's `minSdk`.
- `lintRelease` at `minSdk 24` reports **zero `NewApi` findings**. Before the
  change it reported three, all the same call: `ContentResolver#query` with the
  `Bundle` overload (API 26) in the pending-row sweep, now behind
  `@RequiresApi(Q)` because that sweep is meaningless below 29 anyway.

Lint is what makes this an audit rather than a source search. `NewApi` resolves
every call against the declared floor, including ones nobody would think to
grep for.

The pre-existing `WrongConstant` error in `AudioMixer.kt` is unrelated and is
present at `minSdk 29` too — verified by re-running lint on the unmodified tree.
The lint baseline was already 93 errors and 33 warnings; this change moved the
`NewApi` count and nothing else.

## What 24 does not claim

**That anything below 29 works.** No device or emulator available during this
work could run it:

- the only Android device is a Pixel 7 on API 36;
- emulators are not available in this environment.

So the API 24..28 paths are **experimental and device-unverified**. That
includes, specifically, the legacy gallery save — a different implementation
from the 29+ one, not a variation of it.

## The legacy save, and why it is a separate implementation

From API 29 a row inserted with `IS_PENDING = 1` is invisible to everything but
this app, so the bytes stream into it and only a verified result is published.
Below 29 there is no such column. The same *property* — nothing partial is ever
published — is built out of the filesystem instead: the bytes stream into a
dot-prefixed `.Pictor-….mp4.part`, the result is verified by decoding it, and
only then is it renamed to its published name and handed to the media scanner.

The dot prefix is a **staging convention, not an invisibility guarantee**.
`MediaScannerConnection` skips dot-prefixed files, so the file is not indexed;
a gallery application that walks the filesystem itself is under no obligation to
skip it. The guarantee this path actually offers is narrower and worth stating
plainly: *a file under its published name has been fully written and has
decoded*. Anything else is a temporary that a sweep will remove.

`WRITE_EXTERNAL_STORAGE` is declared with `android:maxSdkVersion="28"`, so it
disappears on every scoped-storage device. The save checks the grant first and
returns `needsPermission` rather than throwing from inside a copy loop; asking
the user is the host's business, because the host owns the moment to ask.

## The two numbers a consumer sees

| number | what it is | value |
| --- | --- | --- |
| adapter `minSdk` | what the library builds against | 24 |
| host's enabled floor | where the host chooses to turn the editor on | the host's |

These are not the same decision and should not be the same constant. Timxel, the
reference host, builds at 24 and enables its Pictor Reel editor at 29 — see
`src/reel-editor/support.ts` there. That keeps its Android support matrix intact
while refusing to ship an unverified video path.

Move the enabled floor when a device result moves it. Not when the code looks
right.
