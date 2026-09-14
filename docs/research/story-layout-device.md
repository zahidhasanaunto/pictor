# Story Layout device evidence — 2026-09-12

Device: Pixel 7, Android build CP2A.260705.006. Release APK of the example app.
Resolved stack: React Native 0.81.6, Skia 2.2.12, Reanimated 4.1.7, Worklets 0.5.1.
No dependency changes were made for this gate.

## Scope and reproduction

`LayoutCheck.tsx` is an example-only, generated-media gate. Two PNG fixtures have
landscape/portrait dimensions and four independently known color quadrants.
No camera, gallery, remote source, save/share or user project is involved.

Build/install the example release APK, then run `node scripts/check-layout-device.mjs`.
For package-only edits, force `:app:createBundleReleaseJsAndAssets --rerun-tasks`
before `:app:assembleRelease`: this generated example Gradle project does not
track workspace package sources as bundle inputs. An up-to-date bundle is not
proof that it contains the package changes. Confirm bundle generation in the log.
It starts a fresh Pictor process per preset, locates controls by accessibility label,
and refuses a missing process, lost foreground, timeout or incomplete result.
Do not run concurrently with another person/agent using the device.

Presets: `1`, `2v`, `2h`, `3v`, `4grid`, `6grid`. Each runs fit, 3x zoom,
pan-to-start and pan-to-end: 24 cases. The canvas is 360x640; each export is an
actual PNG decoded back to 1080x1920 pixels. Expected source windows are calculated
independently of the helper output and checked against the known color quadrants.
Samples within two source pixels of a fixture quadrant transition are excluded
from the flat-color oracle because filtering changes their color.

## Completed fresh-process matrix

| Check | Result |
| --- | --- |
| Cases completed | 24/24 across six fresh processes |
| Independent interior color samples | 312,475, zero errors (maximum channel error 0) |
| Interior small-preview/export samples | zero differences |
| Same-resolution preview vs decoded PNG | 199,065,600 RGBA channels compared, zero differences |
| Replacement crop/transform + Undo/Redo | 24 history batches restored exact before/after documents |
| Crashes in isolated matrix | zero |

The history check verifies the actual reducer state on device, not a simulated
host. It does not exercise physical pinch/pan gestures or Timxel's unfinished UI.
The displayed six-cell image was inspected on the device screenshot, but it is
the decoded export; canvas screenshot parity is not claimed.

## Open visual issue: fractional preview boundaries

The first, unrestricted cross-scale test failed eight cases: all four modes in
`3v` and `6grid`. All other cases passed. At 640 preview pixels, thirds are
fractional; at 1920 export pixels they are integral. The installed Skia group
clipping path uses antialiased clipRect. Separately clipped adjacent image edges
can blend/darken at these fractional boundaries.

The refined gate reports those boundary samples separately, NOT as exact parity:
689 sampled boundary differences, max channel difference 101/255. Example at
preview (2,426), six-cell fit: preview RGB 98/39/138, export 40/40/220. The same
position in three-row pan-start: preview 178/38/58, export 220/40/40.
All reported cross-scale failures lie within one preview pixel of a cell edge;
same-resolution comparisons include every edge and still match exactly.

Thus PASS in the gate means **interior and same-resolution pixel checks**, not
unqualified cross-scale parity. The visible boundary artifact remains open;
no renderer change or tolerance relaxation was made to conceal it.

## Open stability finding: batch readback crash

Adding full-resolution preview readback to the single-process 24-case loop
crashed after ten completed cases. Android exit-info reports APP CRASH(NATIVE);
the crash buffer reports SIGTRAP on the `hades` thread inside `librnskia.so`,
PC offset 0x6209f4. There was no final verdict, so that run is INVALID.

Isolating four cases per process completes the correctness matrix but does not
fix or exonerate this crash. Its root cause is not established. This is not
evidence that repeated exports or long-lived editor sessions are stable.

## Status at the initial measurement (superseded below)

Repository verification passed (JS, Kotlin, typechecks, lint; six existing lint
warnings). No publication or commit performed. Before calling Layout fully
accepted, address/review the fractional-edge artifact and investigate the native
batch-readback crash separately. Touch interaction, real-photo acquisition and
host persistence remain integration checks for Timxel.

## Fix verification — 2026-09-13

The generated gate now lives in `apps/example/device-tests/LayoutCheck.tsx`,
outside the ordinary host screens. It deliberately constructs fixture documents
and exercises history commands; it is not an example of host gesture handling.

### Shared physical cell edges

`fitImageToLayoutCell` returns `pixelSnap: true` along with crop and transform.
The image renderer rounds shared physical edges, not independent cell widths.
EditorCanvas supplies device pixel density; exports use pixel coordinates.
Legacy images and rotated/non-center-anchored images retain their prior behavior.

`node scripts/check-layout-device.mjs --all` completed all 24 cases in **one
process**, with 24 exact replacement/Undo/Redo batches. Boundary samples are now
included in acceptance rather than excluded: all 689 edge samples pass, zero
errors across 313,164 independent color samples, and zero differences across all
199,065,600 same-resolution RGBA channels. The only flat-color exclusions remain
the documented fixture quadrant transitions, not layout edges.

### Offscreen lifetime

A separate normal-export stress run (no readbacks or extra preview renders)
demonstrated growth on the original GPU helper: graphics memory rose from
300,956 KB at export 10 to 1,128,536 KB at export 60. Merely adding explicit
`dispose()` calls did not fix it. Installed Skia 2.2.12 implements native
`JsiSkHostObject::dispose()` as a no-op; that attempt is not cleanup evidence.

Offscreen exports, thumbnails and eyedropper samples now rasterize the same
recorded scene into `Skia.Surface.Make` CPU storage. On-screen drawing remains
GPU-backed. No scene interpreter, native module or dependency was added.
CPU storage does not require an EGL context for finalization. The historical
native crash's precise instruction-level cause was not proved; this removes
the GPU-temporary path implicated by the crash and growth measurements.

`node scripts/check-layout-device.mjs --stress` then completed 60 production
1080×1920 PNG exports: median 220 ms, p95 240 ms, maximum 254 ms. Graphics
readings stayed 50,428–52,476 KB; sampled native heap stayed roughly
139–169 MB, rather than growing with each export. The separate 24-case full
pixel-readback run also completed without a crash. These are bounded test
workloads, not a claim of universal crash freedom.

### Broader renderer compatibility

PipelineCheck now compares a GPU preview with the **encoded and decoded
production export**, not two calls to the old offscreen helper. Initially 15/17
cases passed: the two tilt-shift corner checks read 222 in preview and 232 in
CPU export, outside their existing 8/255 tolerance. A GPU export control read
227. Explicitly cropping/clamping the blur input to the logical image rectangle
(rather than its backend-dependent backing extent), then cropping the finished
filter back to the image bounds, resolves this: all 17 cases
pass, including radial/linear tilt shift, LUTs, effects, convolution, tinting and
perspective. No tolerance was increased. A unit regression pins the input crop.

Two intermediate builds reused stale bundles after package-only edits; neither
is evidence about its candidate change. The passing blur run forcibly regenerated
the bundle. The earlier CPU stress and Layout runs also regenerated their bundles.

No npm publication has been performed. Device gates cover generated fixtures on
this Pixel 7; Timxel touch interactions and real gallery acquisition remain host
checks, and iOS has not been tested in this pass.
