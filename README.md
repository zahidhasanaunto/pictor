# Pictor

**A composable photo and video editor for React Native, built on Skia. Headless core, swappable UI, and an optional Android-native video adapter.**

## Public packages — 0.1.0

The public npm scope is **`@pictor-sdk`**, not the original development scope `@pictor`.
All nine packages start at `0.1.0`. APIs remain experimental before 1.0.

```sh
pnpm add @pictor-sdk/core @pictor-sdk/skia @pictor-sdk/ui
# Optional image filters
pnpm add @pictor-sdk/luts-classic
# Optional Android video editing, text and export
pnpm add @pictor-sdk/video-core @pictor-sdk/video-android @pictor-sdk/video-skia @pictor-sdk/video-ui @pictor-sdk/video-text
```

Install the declared native peers once in the host. The reference host uses Expo 54,
React Native 0.81 / New Architecture, React 19.1, Skia 2.2.12, Reanimated 4.1 and
Worklets 0.5.1. The optional video adapter requires **Android API 29+**, an Expo
config plugin entry `"@pictor-sdk/video-android"`, and a rebuilt native app; it is
not an Expo Go module and does not implement iOS video.

Image editing, Android text/music video export and shared-clock preview have been
accepted on Pixel 7. The observed startup/seam preview imperfections were explicitly
accepted for v1; this is not a strict 60 ms transition-gate pass. Cross-device encoder
compatibility, automated identity coverage and store/project-replacement retention
remain follow-ups. Hosts must own one long-lived session/store above editor navigation.

See [release and contributor setup](docs/RELEASING.md). The milestone notes below
are historical implementation records, not the current release checklist.

Pictor is a library, not an app. Drop in the default editor and get a polished post/story-style editing experience, or throw the UI away and build your own on the same headless core — filters, adjustments, crop, text, stickers, and drawing all keep working.

> Status: pre-release. API is `@experimental` until 1.0. The 0.1 and 0.2 feature set is
> implemented, unit-tested, and hardened on a Pixel 7. Current work and what is verified
> are tracked in the [Milestone tracker](#milestone-tracker).

## Implementation status

Pre-release. Every phase of [`IMPLEMENTATION.md`](./IMPLEMENTATION.md) is code-complete,
with **1159 tests** across the workspace and `pnpm verify` green. Work
now proceeds as numbered milestones; the tracker below is the durable record of what
exists, how it is built, and what was actually verified.

## Milestone tracker

| # | Milestone | Status |
| --- | --- | --- |
| 1 | Foundation & Post editor | ✅ Complete |
| 2 | Android & photo hardening | ✅ Complete |
| 3 | Story overlay direct manipulation | ✅ Complete |
| 4 | Robust image ingestion & asset errors | ✅ Complete |
| 5 | Story base-media interaction | ✅ Complete |
| 6 | Full-screen Story text composer | ✅ Complete |
| 7 | Core editing-tool completeness | ✅ Complete |
| 8 | Public customization & library-boundary audit | ✅ Complete |
| 9 | Story multi-photo & extended zoom-out | ✅ Complete |
| 10 | Production hardening & package release | Planned |
| V1 | Video timeline core (`@pictor-sdk/video-core`) | ✅ Complete, hardened |
| V2 | Video playback foundation | Researched and spiked |
| V2B | Android native playback adapter | ✅ Complete. Media3 ExoPlayer into a persistent external-OES texture; encoded-pixel proof; custom backend retired |
| M3 | Multi-clip timeline editor | ✅ Complete. Playback hardening closed: orientation, surface lifecycle and the exception storm all fixed and measured |
| M4 | Reels-style editor UI v1 | In progress. Playback, surface lifecycle, gesture arena and reorder are device-verified with real media; the three-run endurance measurement shows a bounded memory plateau with non-frame-rate React rendering |
| M4.1 | Core editor stabilization | ✅ Complete. Everything automatable passed, and the human gates were confirmed at the device: both trim handles, left-edge frames tracking the trim, timeline pinch, overall feel, and 0.5×/2× audio quality |
| M4.2 | Instagram visual fidelity | ✅ Complete. Every element in the reference is built; six states audited on fixtures within 0.6 dp, with no clipping and no crash. One accessibility defect found and recorded: the timeline's clips expose no accessibility node |
| M4.3 | Video editor accessibility | Open. The timeline's clips expose no accessibility node, so a screen reader cannot select, trim, reorder or delete a clip. Kept separate from V3 deliberately |
| V3 | Video export | In progress. **V3.1 through V3.2d complete**, V3.3 gate started and not passed: `composeVideoFrame` extracted and profiled, `timeUs` authoritative via `activeAt`, clip transform and opacity applied, wrong-window frames refused at seams. overlay boundary built, and text overlays land as the opt-in `@pictor-sdk/video-text`. Transformer dependencies deliberately not added until V3.3 |

### 1. Foundation & Post editor — complete

**Capabilities.** Document model, filters, 13 adjustments, crop/rotate/straighten,
full-resolution export, headless hooks, and a slot-based default UI.

**Implementation.** `@pictor-sdk/core` owns the document model, the pure reducer for the closed
`Command` union, history with gesture batching and a 100-entry cap, serialization with
`schemaVersion` migrations, the plugin registry, and the `useSyncExternalStore` bindings —
all in plain TypeScript that runs in Node. `@pictor-sdk/skia` owns the single render path:
`<EditorCanvas/>` and offscreen export both call the same `renderDocument`, differing only
by `scale` and `isExport`. `@pictor-sdk/ui` composes the default editor from public hooks only,
and `@pictor-sdk/luts-classic` ships 12 original looks as generated strips.

**Key decisions.** One render path so preview is export; all geometry normalized 0..1 so no
pixel value reaches the document; plugins own an opaque layer `data` payload and never add
reducer branches.

**Verified.** ~95% line coverage on core; the example's Render Lab screen compares the same
document at 1× and 4× on device.

### 2. Android & photo hardening — complete

**Capabilities.** Preview and export agree pixel-for-pixel; the Post crop tool behaves like
a modern social photo editor.

**Implementation.** Spatial shader uniforms are expressed in **document pixels**: runtime
image filters evaluate in the layer's local space, which was established on-device with a
UV-visualising shader rather than assumed. Straighten zooms to cover so rotation cannot
expose background wedges, and the renderer's layer size is the same formula core uses for
hit-testing and selection chrome. The crop surface in `@pictor-sdk/ui` runs focal pinch and
bounded pan through Reanimated shared values on the UI thread, with contain/cover minimum
scale, rubber-band resistance, a bounded settle, focal double-tap zoom, rotation-aware pan
bounds, an active thirds grid, and transactional Cancel/Done.

**Verified.** Pixel 7, ARM64 release APK with an embedded bundle: 5 ms median UI frame,
14 ms p90, zero missed vsync, 7 ms p95 GPU. Treat as a smoke test, not a benchmark.

### 3. Story overlay direct manipulation — complete

**Capabilities.** Text and sticker layers are grabbed and transformed directly, with
alignment guides, right-angle snapping, and drag-to-delete.

**Implementation.** The gesture geometry is pure normalized maths in `@pictor-sdk/core`
(`composeLayerGesture`, snapping with hysteresis, delete-target hit testing). `@pictor-sdk/ui`
owns only the Gesture Handler wiring: grab the top-most layer under the finger with no
select-then-drag step, re-base the gesture frame whenever the pointer count changes so
lifting a finger cannot jump, and write the document exactly once per gesture — not at all
if nothing moved. Guides and the delete target are React Native overlays rather than Skia
nodes, so transient chrome has no path into an export.

**Verified.** Pure geometry tests in Node, plus a parity test holding the UI-thread worklet
to core across a grid of inputs. Pixel 7 release APK for drag, snapping, delete, and undo.

**Research.** [`story-editor-ux.md`](./docs/research/story-editor-ux.md) and
[`story-gap-analysis.md`](./docs/research/story-gap-analysis.md).

### Device gates must not run against the real session

A trim gate was run against the user's own project, using the diagnostic
`Fixtures` button to add throwaway clips and Undo to remove them afterwards.
Undo ran out first. The cleanup that followed deleted a clip on a guess, and
although the delete was immediately undone and nothing was lost, the project was
left in a state nobody could account for.

Two rules came out of it.

**Undo depth is not a backup.** The history is bounded, and a gate that adds
several clips and then edits them can exhaust it before it has finished. A
backup is a copy of the serialized session, taken before anything is touched and
verified by hash.

**Use an isolated project, or snapshot first.** A device gate should run against
a throwaway session; when it genuinely has to touch the real one, it takes and
verifies a restorable snapshot first. The read-only dumper that eventually
diagnosed this — print the persisted session in chunks, rebuild host-side,
compare SHA-256 across two independent reads — is the shape that should have
come first rather than last.

And when a repair *is* needed, prove the candidate arithmetically before removing
anything. In this case the arithmetic showed no single clip could reconcile the
difference, and the clip ids' embedded timestamps showed none of the clips came
from the gate at all — so the correct repair was to remove nothing.

### Duplicated boundary logic — a register

The UI runtime cannot call into `@pictor-sdk/core` or `@pictor-sdk/video-core`: those
packages have no Reanimated dependency and must not gain one. Where a gesture
genuinely needs a rule at display cadence, the rule is duplicated as a worklet —
and every such twin is listed here, because a duplicate that nobody is tracking
is a divergence waiting to happen.

**The rule for all of them: a twin is only acceptable with an exhaustive parity
test against the original, and changing either side means changing both.**

| Twin | Original | Parity test |
|---|---|---|
| `composeLayerGesture` worklet in `@pictor-sdk/ui` | `@pictor-sdk/core` | `worklet-parity.test.ts`, across a grid of inputs |
| `formatMicrosWorklet` in `@pictor-sdk/video-ui` | `formatMicros` in `@pictor-sdk/video-core` | `trimVisual.test.ts`, ~460 values plus every padding boundary |

`formatMicrosWorklet` exists because the trim badge updates on the UI runtime
while a drag is in flight. Calling the original from an animated prop crashes
the process with "Object is not a function" — found on the device, not
predicted.

Two things are deliberately **not** duplicated, and are worth contrasting.
`trimBounds` derives the trim clamps by asking `trimTo` itself for an
unreachable target in each direction, so the UI runtime clamps with two numbers
rather than a second copy of the rule. And `MIN_CLIP_MICROS` never crosses the
boundary at all. Prefer both of those shapes; reach for a twin only when the
thing being duplicated cannot be reduced to data.

**Limitations.** Focal pinch and rotation on overlays could not be driven by synthetic
pointers, so those specific behaviours rest on unit tests plus a real-finger pass. This
milestone is direct manipulation only — full-screen text composition and host haptics are
separate milestones, and the example is not a clone of any third-party editor.

### 4. Robust image ingestion & asset errors — complete

**Capabilities.** Photos picked from cloud providers load reliably, and an asset that
cannot be decoded reports an error instead of rendering a blank canvas.

**Implementation.** Normalization is **host-level** and lives in `apps/example`, because the
library ships zero native code and therefore has no transcoder. The Expo picker is asked for
`quality: 0.99`: at exactly `1` both Expo platforms take a raw pass-through, and on Android
the cache file is still named from the source MIME, so a HEIC arrives as HEIF bytes in a
file called `.jpeg` that Skia cannot decode. HEIF/HEIC support therefore remains
**decoder-dependent and must not be assumed** — see
[Image inputs and normalization](#image-inputs-and-normalization).

Failure *visibility* is library-level, in `@pictor-sdk/skia`. A failed source is recorded rather
than retried on every render, and is surfaced as an `AssetLoadError` — carrying the failing
URI, with data URIs summarised rather than inlined — through `<EditorCanvas onError>` and
`<Editor onError>`. Reporting is **once per cache lifetime**, so a remount or a re-run
effect cannot repeat it, while a failure raised before anything subscribed still reaches the
first subscriber. `invalidate()` is **generation-safe**: a load already in flight is
superseded rather than allowed to write its result back, and a retry starts fresh work.

**Verified.** 101 tests in `@pictor-sdk/skia`, including once-per-lifetime announcement,
remount, and invalidate-while-pending cases. Pixel 7 release APK: clean launch, picker with
no permission prompt, cloud photo renders, JPEG export, and a deliberately undecodable
source producing a reported `AssetLoadError`.

**Known limitation — silent asset failures when no bytes arrive.** `Skia.Data.fromURI`
does not reject when a fetch yields nothing, so those failures reach the canvas as a
placeholder rather than an `AssetLoadError`. Measured on device:

| Case | `onError` fires? |
| --- | --- |
| HTTP 200 with non-image bytes | **Yes** — `AssetLoadError: … failed to decode image` |
| HTTP 404 | No — silent placeholder |
| Missing `file://` URI | No — silent placeholder |

The dividing line is whether bytes arrive at all: once they do, the decode failure is
reported correctly. So this is not a gap in the error plumbing — that works — but in
delegating the fetch to Skia, which reports only decode outcomes.

**Direction when this is picked up:** a *scheme-aware* loading and error policy, not a
global timeout. A timeout cannot distinguish a slow network from a missing file, so it
would either fail slow-but-valid remote images or leave `file://` broken; and any value
chosen would be wrong on some device or connection. `file://` can be resolved
definitively and cheaply (the file either exists or it does not), and `http(s)://` has a
real status code worth honouring — a `fetch` pre-flight, or a host-supplied byte loader,
gives both without guessing. Not blocking: a host that needs this today can validate the
source before handing it to the editor.

### 5. Story base-media interaction — complete

**Capabilities.** The bottom Story photo is independently editable: it is placed
fitted to the canvas width, and one-finger reposition, focal pinch, rotation and
double-tap zoom move it inside rotation-aware bounds with rubber-band resistance
and a bounded settle. Where it does not cover the canvas, a background derived
from the photo itself fills the rest. The whole adjustment is one tool session.

**Implementation.** The geometry is pure normalized maths in `@pictor-sdk/core`
(`storyMedia.ts`), kept separate from the overlay gesture model because the two
want different behaviour — overlays snap to guides and roam freely, base media
has a composition baseline and bounds. Fit-to-width needed no new document
state: an image layer's natural width is one document width, so the fit is
simply `scale = 1` and everything is expressed in the transform the layer
already has. Intrinsic pixels stay inputs, so a 5000 px source never puts a
pixel value into the document.

`@pictor-sdk/skia` draws the background inside `renderImageLayer` — a blurred,
darkened, desaturated cover copy of the *same* decoded image, with no second
layer and no second asset. Because it is inside `renderDocument` it is in the
export by construction rather than being a preview-only effect, and its blur
sigma and geometry are document-space, which is what keeps preview and export
identical.

`@pictor-sdk/ui` owns only the wiring: a surface that re-bases the gesture frame on
every pointer-count change (so lifting a finger cannot jump), a UI-thread
worklet twin of core held to it by a parity grid, and a pure
`resolveGestureSurface` that states the precedence — media, draw and crop each
take the canvas, everything else falls through to overlay hit-testing, which
already excludes the base photo. The session needed no new machinery: the media
tool is an ordinary tool with a panel, so `ToolPanelHost`'s batch makes a whole
session one undo entry and Cancel rolls it back.

**Review fixes.** The first device pass exposed three correctness problems, all
now fixed and covered by orchestration tests. A composed gesture used to end
when *any* one recognizer finalized, so lifting one finger of a pinch cut the
interaction short while the other finger was still down; the surface now counts
live recognizers and settles only when the last one ends. The settle and
double-tap animations committed the transform immediately, which re-seeded the
live values and cancelled the animation still heading there; the commit now
happens in the controlling animation's completion callback, coordinated by a
`SettleCoordinator` whose ordering rules (one commit per settle, none on
interruption, newer supersedes older, cancel on unmount) are unit-testable
without Reanimated. And geometry trusted `ImageLayerData.intrinsic`, which is
`0 × 0` for a remote URL and pre-rotation for a host that read raw EXIF; it now
reads the decoded size from the asset cache the canvas already populated, via
`useResolvedImageSize`. Nothing writes back to the document — backfilling
`intrinsic` from the renderer would push an unexplained entry onto the undo
stack.

**Verified.** Pixel 7, ARM64 release APK, against generated fixtures rather than
personal photos, measured from colour landmarks in screen recordings.

Fit-to-width: the image spans the canvas width exactly, aspect preserved to
0.3%. The composed-gesture regression — pan, second finger joins and pinches,
*second finger lifts*, first finger keeps panning, first finger lifts — shows
the photo translating 137 px at a frozen scale after the pointer-up, so the
interaction survives the mid-gesture lift; one undo then restores the pristine
fit pixel-for-pixel and a second undo is a no-op, so the whole session is
exactly one history entry. Double-tap zoom animates across 11 consecutive frames
at 60 fps spanning the configured 180 ms and lands on exactly 2×, holding the
tapped point to within 0.6 px — before the fix it committed instantly and the
animation never ran. A second double-tap returns to a pixel-identical fit.
Cancel restores the transform exactly.

With the intrinsic size withheld entirely (a build where the host passes no
`intrinsic`, so the document stores `0 × 0`), the initial fit, the media-tool
baseline and the double-tap all land on pixel-identical coordinates to the
known-intrinsic run — gesture geometry and rendering agree on the aspect ratio
without the host having to know it.

Export parity, comparing landmark geometry normalized by canvas width: at the
initial fit **0.014° / 0.065%**, and after a two-finger rotation **0.029° /
0.016%**, background included. Repeated composed gestures: **p50 5 ms, p90 8 ms,
p95 10 ms, 0.43% janky, 1 missed vsync** over 232 frames, no fatal log lines.

**Research.** Audit, acceptance criteria and design note in
[`story-gap-analysis.md`](./docs/research/story-gap-analysis.md).

**Selection chrome — observation closed.** An outline seen around the base photo
during device testing was **selection chrome in the *Post* editor, behaving as
configured**: `POST_PROFILE` has no `interaction.layers` block, so
`selectionChrome` is undefined and defaults on. Story sets it to `false` and
draws none — verified on device with a sticker selected. No fix was needed, and
no unrelated chrome behaviour was changed.

The rule had been split across two files and stated whole in neither, so it is
now one chain with a test at each link: `selectionChromeEnabled(profile)` in
core answers "does this editor use chrome at all", and `selectionForChrome` in
the renderer adds "and never on export".

**Verification gates.** These were Milestone 2 acceptance cases. All three are
now closed; they are kept here as the record of what each one actually
established:

| Gate | Status |
| --- | --- |
| Deterministic remote image over the network | **Closed.** The example's Story picker now takes a URL, and a host loading one declares `0 × 0` because it cannot know the size. Fetched over HTTP on device, the fit, the media-tool baseline and the double-tap toggle all land on coordinates identical to the same image loaded from a file, and export matches preview to 0.063° / 0.060%. TLS itself was not exercised — that is Skia and platform code, not ours. See the `onError` caveat below. |
| Fixture with a real EXIF orientation tag | **Closed.** A generated orientation-6 JPEG (landscape 2000×1200 tagged rotate-90-CW) decodes orientation-corrected: the four corner landmarks land exactly one quarter-turn around and the drawn aspect is 1.66666 against a predicted 1.66667. Gestures agree — the double-tap holds the tapped point to 0.6 px on the free axis and clamps on the bounded one, and a second double-tap returns to a pixel-identical fit. Export matches preview to 0.035° and 0.010%. |
| Real-finger gain calibration for pinch and rotation | **Closed by a user-run pass**, which is the only way it could be: synthetic pointers systematically under-deliver cumulative rotation and scale — 56° injected reads as 21° applied — so injection can confirm a gesture is applied, settles, commits and survives into the export, but never its gain. The user confirmed pinch, zoom-out and zoom-in, rotation while scaling, and one-finger continuation after a pointer transition all behave correctly by hand. **This is a qualitative confirmation. No gain figure is recorded, because none was measured** — quoting one from injected input would be quoting a harness artifact. |

**Real-finger findings.** Two hands-on sessions reported the interaction was not
smooth. Tracing the recordings found four causes, none of which synthetic
pointers reproduced — a caution about how far injected input can be trusted, since
the frame statistics looked healthy throughout. A recognizer only activates once the finger passes the touch slop, and
its cumulative value already includes that travel; zeroing the origins at
touch-down applied all of it on the first update, so the photo **leapt 89 px in
one frame** whenever a drag began. Taking each origin at activation drops that
to 2 px. Separately, the derived backdrop was rendered inside the image layer,
which put it under the live preview transform — it was dragged around during a
gesture, exposing bare canvas at the edges, and its full-canvas blur was
re-composited under a changing transform every frame. It is a cover fill of the
canvas computed from the photo's pixels alone, so it is now drawn as a document
background beside `renderBackground`, with a cached paint. The second session reported the photo blinking on double-tap while the Post
editor stayed smooth, which pointed at the preview. The preview is a *delta* from
the committed transform, so it is only valid while an interaction owns that
transform; it was registered for as long as the tool was open, so across a commit
the canvas drew the layer at its new document transform with the old delta still
on top — a one-frame flash to 4× during a 2× double-tap. Underneath that, the
resync that reseeds the committed baseline was guarded on shared values read from
the JS thread, which lag the UI thread, so the guard could still read `true` after
an interaction ended and skip the resync entirely, leaving the baseline stale.
Ownership is now a plain ref written only from the JS thread, and the preview is
registered on activation and cleared in the same function that dispatches. Finally,
ownership keyed off `onBegin`, which fires on touch-down for *every* recognizer
including the taps of a double-tap that `Gesture.Exclusive` goes on to win — so a
plain tap opened and closed a whole interaction underneath the animation it was
racing. Each recognizer now takes ownership in `onStart`.

A third session reported two-finger positioning still unsmooth next to the Post
editor's crop tool — which composes the same three recognizers — and that turned
up four more defects. Rotation was writing the focal point as well as pinch, and
because Gesture Handler computes its rotation anchor and pinch focal separately
they disagree by a pixel or two, so the focal oscillated every frame. The frame
was re-based whenever a recognizer reported a changed pointer count, but the
three report inconsistently within one frame, re-anchoring the base mid-gesture;
the recognizers already keep their own values continuous, so that is gone. The
settle took its completion signal from the `liveScale` animation, and a gesture
clamped in position but *not* scale leaves scale already at its target —
`withTiming` from a value to itself finishes in one frame, so the settle
committed 6 ms into its 180 ms and the correction landed as a snap; a dedicated
0 → 1 progress value now keeps time. And the preview delta was measured against a
baseline that lagged the document by one render, flashing the transform applied
twice; the baseline is now snapshotted when the interaction begins, and ownership
runs until the document reports the committed value back rather than until
`dispatch` is called.

Measured after all eight fixes: the backdrop holds still to within compression
noise across a 40-frame drag; a gesture settle decelerates over 11 frames and
double-taps animate over ~12 frames at 60 fps, with **no single-frame outliers
anywhere in the sequence**; a drag starts within 4 px of the finger; **0% janky,
0 missed vsync** (high-input-latency frames down from 13.8% to ~2%); export
parity unchanged at 0.063° / 0.060%.

**Later review fixes.** A second review found two more defects, both fixed. A
settle kept its animations and coordinator entry alive to completion, so a touch
landing during the 180 ms could start a second writer on the same values while
the abandoned settle still committed its stale target; the first recognizer to
begin now cancels the animations and the coordinator and rebases on the live
values. And `useResolvedImageSize` stored a bare `Size`, so switching sources
reported the previous image's dimensions until the new one decoded; the size is
now keyed to its source and selected against the current one.

**Limitations.** The background is redrawn each frame rather than cached; the
frame numbers above say that is affordable here, but it is the first thing to
revisit if a slower device struggles.

### 6. Full-screen Story text composer — complete

**Capabilities.** Tapping Text opens a full-screen composer over the Story
canvas with the keyboard already up. Typing updates the real text layer live —
multiline, with the native caret and platform selection handles — and font,
size, colour, alignment and background all apply while typing without losing the
cursor. Done keeps the text as an ordinary movable overlay; Cancel restores the
document exactly; a draft left blank leaves nothing behind. Selecting an existing
text layer and tapping Text edits *that* layer, preserving its id and transform.
The whole session is one undo entry.

**Package ownership.** `@pictor-sdk/core` owns the decisions that can stay pure:
whether opening the tool edits or creates, what a draft looks like, whether a
value counts as blank, immutable span patching, the normalized size range and
the font-choice list. It gained no React Native or Skia import. `@pictor-sdk/skia`
owns rendering only — the composer uses the *normal* text renderer, so there is
no editing renderer. `@pictor-sdk/ui` owns the composer, the keyboard choreography,
the session controller and gesture routing. `apps/example` owns only the font
catalog; it has no keyboard listener, session controller, batching, layer rules,
routing or size maths.

**Transaction model.** The text tool has no bottom-sheet panel — the composer is
its UI — so `ToolPanelHost` opens no batch for it and the session opens its own.
That also fixes ordering: the batch is open before the draft is created, which a
parent's mount effect could not guarantee because effects run child-first. Done
is `endBatch`; Cancel and unmount are `cancelBatch`.

A blank draft is discarded by **cancelling** the batch, not by removing the layer
and committing. `endBatch` compares opening and closing documents by identity
rather than value, so add-then-remove still pushes an undo entry that appears to
do nothing. The transaction tests found this before any UI existed.

**Keyboard strategy.** React Native's `Keyboard` module only; no dependency. The
keyboard's height becomes an inset for the composer's *controls*, and nothing
else — **the canvas never resizes**, for the reason Milestone 2 established:
changing canvas metrics mid-interaction moves the ground under the interaction,
and a caret is no different. Sessions carry a monotonic token so a keyboard event
arriving after one closes cannot resize the next. The maths is a pure module
tested without a keyboard, covering hardware keyboards reporting height 0,
Android reporting duration 0, absurd durations and safe-area insets that must not
stack on top of the keyboard.

**Customization.** `TextComposer` is a slot on `<Editor>`, and `useTextSession()`
is the whole contract it consumes — so a replacement has everything the default
had, with no privileged access to reach for. `slots={{ TextComposer: null }}`
removes it entirely. Fonts come from the host through the plugin registry, with
an additive `label` for pills.

**Tests.** 500 across the workspace (207 core / 154 skia / 139 ui), including 43
transaction tests run against the real store and reducer, keyboard-layout maths,
canvas-fit maths, gesture-routing precedence, slot replacement, and text-metric
scaling from 1× preview to 4× export.

**Verified.** Pixel 7, ARM64 release APK, against a generated fixture. Text opens
with the keyboard and no canvas jump; typing is responsive; multiline works;
font, colour and background apply live and commit; Done keeps the text and Cancel
and blank-Done leave nothing; re-editing an existing layer edits the same layer
rather than duplicating it; undo removes and redo restores; dragging the
committed text works immediately; and the export contains the styled text with
**no editing chrome** — no dim overlay, no controls. No app-scoped fatal log
lines.

**Verification gates.** All closed; kept as the record of what each established:

| Gate | Status |
| --- | --- |
| Hardware back behaviour | **Closed.** On device: the first press dismisses the keyboard and leaves the composer open; the second cancels the session and leaves nothing behind. |
| Repeated-session soak | **Closed.** 50 sessions alternating Cancel and Done, plus 25 Cancel-only: every transaction correct, nothing left by a cancelled session, no fatal log lines and no listener errors. Memory is discussed below. |
| Stroke and shadow controls | **Closed.** Outline (off / hairline / bold) and shadow (off / soft / hard), both driven through the public session API so a replacement composer can offer the same. |
| Unicode entry — Bengali and emoji | **Closed.** See below. |

Nothing is outstanding for this milestone. The real-finger pinch and rotation
gate that once sat against **Milestone 5** is now closed too, by a user-run
pass — see that milestone.

**Unicode verification.** Pixel 7 (`35041FDH200554`), Android 16, bundled ARM64
release APK — not Metro — installed from
`apps/example/android/app/build/outputs/apk/release/app-release.apk`.

Typed with the system keyboard into the full-screen composer:

| Input | Method | Result |
| --- | --- | --- |
| `বাংলা` | Bengali IME | Renders with correct conjunct and vowel-sign shaping |
| `Hi😎` | Gboard emoji picker | Colour emoji renders inline with Latin text |

Both were entered in one layer across two lines, committed with Done, and then
exported. The exported image contains `বাংলা` and `Hi😎` laid out identically to
the preview, with **no editing chrome** — no dim overlay, no controls, no caret.
No app-scoped fatal log lines during the run.

This gate could not be automated: `adb shell input text` throws on non-ASCII, so
Bengali was entered by hand and the emoji through the keyboard's own picker.

**Memory during the soak.** GPU surface memory (`EGL mtrack`) grows toward roughly
82 MB over repeated tool sessions and stays there while the app is foregrounded,
dropping to ~41 MB when it is backgrounded. It is **not** composer-specific: 25
open/close cycles of the *media* tool reach the same ceiling, so this is bounded
platform surface caching rather than something this milestone introduced. The one
real accumulation found — a stale text measurement per cancelled draft — is fixed by
pruning each render.

**Limitations.** Android draws IME composing text itself and ignores the input's
transparent colour, so the word currently being composed can show a faint
underline over the rendered text. `keyboardType="visible-password"` removes it
completely but strips the emoji key and language switching, which this milestone
needs — so the underline is the deliberate trade.

The composer's invisible input is laid out to match the layer's font size,
alignment and position, but Skia and the platform measure text differently, so
the caret tracks the rendered glyphs closely rather than exactly. Text positioned
low on the canvas can sit behind the control bar while composing.

**Hit-test parity — resolved.** Selection and hit-testing previously used core's
character-count estimate rather than the renderer's measured paragraph, so a text
layer's touch box did not match its drawn box. The text renderer now publishes the
natural size it measured, and both the overlay hit geometry and the selection chrome
read it back, falling back to the estimate only for a layer that has not been drawn.

Deliberately *not* document state: a measurement is derived from the layer's data and
the document width, so writing it into the document would put a renderer-derived value
into history and serialization, make every re-measure an undoable change, and break
round-tripping for hosts with no renderer. The store is keyed by layer id, pruned each
render, skipped for export, and does not notify when a re-measure produces the same
numbers.

### 7. Core editing-tool completeness

Shipping as six individually reviewed slices. Plan and capability matrix in
[`editing-tool-gap-analysis.md`](./docs/research/editing-tool-gap-analysis.md);
Instagram measurements in
[`photo-editor-ux.md`](./docs/research/photo-editor-ux.md).

| # | Slice | Status |
| --- | --- | --- |
| 1 | Instagram photo-tool research and specification | ✅ Complete |
| 2 | Reset and flip UI | ✅ Complete |
| 3 | Lux | ✅ Complete |
| 4 | Shadow/highlight tinting | ✅ Complete |
| 5 | Tilt shift | ✅ Complete |
| 6 | Perspective | ✅ Complete |

**Slice 1 — research.** Measured Instagram's post editor on a Pixel 7 with two
generated probes, one a full-range step wedge and one deliberately dark and
low-contrast. Three design decisions are now backed by measurement rather than
assumption: **Lux is image-dependent** (the same slider pulls highlights *down*
on a well-exposed image and *up* on a flat one, so a fixed curve is ruled out and
analyzer-plus-scalar is right); **reset is per-adjustment**, shown inline with a
value readout; and **perspective auto-covers**, with no background exposed at
maximum correction. One finding was stronger than the plan assumed — straighten
and both perspective axes share a single control, so they are one geometric
family and want one cover calculation.

**Slice 2 — reset and flip.** Both closed gaps where the library already had the
capability but no default UI reached it.

*Ownership.* `@pictor-sdk/core` owns the semantics as pure helpers —
`adjustmentResetPatch`, `hasAdjustment`, `flipPatch`, `isFlipped`. `@pictor-sdk/ui`
owns the controls. No schema change: reset clears a key that was always optional,
and flip uses `Transform.flipX/flipY`, which have been in the contract since the
first release. Per the agreed policy, **no `SCHEMA_VERSION` bump** — the
serialized shape and its interpretation are unchanged.

*Behaviour.* Reset clears the active adjustment **only**, by setting its key to
`undefined` so the reducer's deep merge deletes it — a reset adjustment leaves
nothing in the serialized document rather than a `0`. Flip toggles one transform
flag and nothing else, so position, scale, rotation, the crop window and
straighten are all untouched. Neither opens a history batch: both join the open
tool session, so Cancel rolls them back and Done commits them as part of one
entry.

*Public API.* `adjustmentResetPatch(key)`, `hasAdjustment(adjustments, key)`,
`flipPatch(transform, axis)`, `isFlipped(transform, axis)`, `FlipAxis` — all
additive and `@experimental`.

*Tests.* 26 new (554 total). Reset scoping, deletion rather than zeroing,
rollback by Cancel, and that a whole session containing a reset is one undo entry.
Flip as its own inverse, leaving position/scale/rotation and crop/straighten
alone, and **hit-test parity** — `docPointToLayerLocal` mirrors with the render on
both axes, including on a rotated and scaled layer. Plus a boundary test asserting
the example screens contain none of this logic.

*Device verification.* Pixel 7, ARM64 release APK, generated fixture. Horizontal
flip mirrors the step wedge exactly, value-for-value
(`10,17,25…120` → `120,113,105…10`); vertical flip inverts the checkerboard phase;
Cancel rolls both back. Reset appears only once an adjustment is set, and clears
that adjustment alone — with brightness and contrast both applied, resetting
brightness left contrast in place. One undo after Done returned the wedge to its
exact baseline, confirming the session is a single entry. No app-scoped fatal log
lines.

*Limitation.* Flip is exposed on the base photo through the crop tool. Overlay
layers (text, stickers) have the same `flipX/flipY` capability and honour it in
both rendering and hit-testing, but no control reaches it yet; that belongs with
the overlay chrome rather than this slice.

**Slice 3 — Lux.** An analyzer that proposes a correction from the image, plus a
`0..1` scalar that blends toward it. Slice 1 measured that Instagram's Lux is
**image-dependent** — the same slider position moves a flat photograph's
highlights *up* and a well-exposed one's *down* — so a fixed curve cannot be
right, and Pictor reproduces that behaviour.

*Ownership.* `@pictor-sdk/core` owns the contract and the arithmetic:
`LuxAnalysis`, `LuxState`, `ImageStatistics`, `LuxAnalyzer`,
`defaultLuxAnalyzer`, `luxAdjustments`, `effectiveAdjustments`. It cannot
*gather* the statistics — that needs decoded pixels — so `@pictor-sdk/skia` supplies
them (`imageStatistics`, `analyzeLux`, `useLuxAnalysis`), and a host may inject
its own analyzer. Core stays free of React Native and Skia.

*No new render pass.* Lux emits ordinary adjustment deltas that the existing
matrix and effects stages consume, so preview and export agree by construction
and every existing at-rest no-op still holds. Intensity 0 emits nothing at all.

*The analysis is stored, never recomputed.* `ColorPipeline.lux` holds
`{ intensity, analysis }`. Rendering reads the stored analysis, so a different
decode, a resized preview or a future analyzer version cannot restyle an
existing document. **No `SCHEMA_VERSION` bump**: `lux` is additive and optional,
an existing document loads and renders exactly as before, and no migration is
needed.

*Control.* A one-directional `0..1` slider resting at zero — not the centred
adjustment slider — with an inline Reset that deletes the key rather than storing
a zero.

*Tests.* 42 new (610 total). The analyzer's purity and determinism; that it is
image-dependent; that both measured probe shapes come out of it — symmetric
compression for a full-range image, expansion with **zero** highlight recovery
for a dark flat one; that the stretch is anchored on the image's own black point
rather than mid-grey, checked against the renderer's own matrix constants; that
intensity 0 emits nothing at all; that Lux adds to the user's adjustments rather
than replacing them; that a document renders identically from its stored analysis
when a rival analyzer is injected; and that an existing document without `lux`
still loads and renders exactly as before. Plus the review follow-ups: the full
delayed-analysis sequence, proving a first interaction before the image is
analyzed writes nothing at all and the later one records the real proposal; that
a stored Lux is editable immediately and keeps its own analysis even once a
different proposal arrives; and per-key detection for every `LuxAnalysis` field.

*Verified on device* (Pixel 7, release build, generated probes; numbers in
[`photo-editor-ux.md`](./docs/research/photo-editor-ux.md)): Lux 0 is bit-exact
on both probes; the flat probe's top patch goes **up** (120 → 127) while the
full-range probe's is **anchored** (255 → 255) with its shadows lifting hard —
opposite behaviour from the same slider position; the response is monotonic and
deterministic; Cancel, Reset, undo and redo each return the exact baseline; and
the **export matches the preview patch for patch**.

*Magnitude is chosen, not fitted.* `LEVELS_STRENGTH` performs 15% of a full
levels stretch at intensity 1. Instagram's own magnitude on these synthetic
probes is ~4/255, too subtle to be a useful control; calibrating against real
photographs still needs a licensed or generated photographic fixture, and stays
on the open-questions list.

*Review follow-ups.* Two gaps in the asynchronous and equality paths, both now
closed and both regression-tested.

- **A slow analysis could be stored as neutral, permanently.** The panel
  substituted a neutral proposal while the image was still being analyzed, and
  the slider stayed live — so a drag during a remote or large decode wrote that
  neutral analysis into the document, where it rendered as nothing *and*
  suppressed the real proposal forever, because a stored analysis deliberately
  wins. `luxControlState` now reports `analysis: null` until something real
  exists, `luxIntensityPatch` drops an edit rather than inventing one, and the
  slider is inert and dimmed meanwhile. A document that already has Lux stays
  editable immediately and never waits to re-analyze.
- **Proposal equality omitted `brightnessLift`,** so a re-analysis differing only
  in brightness was discarded as unchanged. Equality is now
  `luxAnalysisEquals`, driven by `LUX_ANALYSIS_KEYS` — derived from an
  exhaustive `Record<keyof LuxAnalysis, true>`, so **adding a field to
  `LuxAnalysis` fails to compile until it is listed**, and a test asserts every
  key is detected individually.

**Renderer fix found while verifying slice 3.** Combining a colour-matrix
adjustment with a highlights/shadows/vignette/grain one rendered the image
**completely unfiltered** — a pre-existing bug, reproducible with the Adjust
panel alone and nothing to do with Lux (brightness +10 rendered; adding a shadow
lift made both vanish). The effects pass was the only stage chaining through
Skia's single-child `MakeRuntimeShader`; it now uses
`MakeRuntimeShaderWithChildren` like the LUT and convolution stages.

**Pipeline Check — a permanent device fixture.** The vitest suites are pure
maths in plain Node, so they cannot reach the one place where Skia image filters
are actually composed; every stage worked alone, which is why nothing looked
wrong. The example app now carries a self-verifying screen that closes that gap
before tinting and tilt shift add more stages.

It generates its fixture rather than shipping one — a 256×320 PNG built byte by
byte with stored-deflate blocks, so it needs no gallery, no permissions and no
network, and the bytes are provably the documented ones. The top 20% is a
black|white edge at x = 1/4 (the wedge's own boundaries are far too soft after
the ~4× upscale for a 1-document-pixel kernel to move measurably — measured at
one level); the rest is a 16-step wedge.

Nine cases run: every stage alone as a control, then matrix + effects, LUT +
matrix + effects, effects + convolution, and the entire chain. Each is rendered
at preview scale (0.25×, `isExport: false`) and export scale (1×,
`isExport: true`) through the same `renderDocument`, then sampled at documented
points — stripe centres 2, 5, 10 and 13 at y 0.6; a ±6 document-pixel span
across the edge at x 0.25, y 0.1; and the vignette corner at (0.97, 0.97). The
screen checks the expectations itself and reports PASS/FAIL with the numbers, so
a screenshot is the whole record.

The expectations are relational rather than golden values, which keeps them
meaningful across Skia versions: a stage that is dropped reads *identically to
the case without it*, which is exactly how the bug presented. Stages are
asserted where they can actually act — convolution only at the edge span (a
kernel summing to 1 leaves flat regions exactly alone), vignette only at the
corner, the effects shadow lift only below its `smoothstep(0, 0.55, luma)` mask.

*Verified both ways.* On the shipped code: **PASS 9/9**. With the
`MakeRuntimeShader` bug deliberately reintroduced: **FAIL 3/9**, reporting
`flat samples identical to "source" — a stage was dropped` with every sample
reading the raw source value. A check that cannot fail is worthless, so this
was measured, not assumed.

**Slice 4 — shadow/highlight tinting.** Split toning: an independent colour cast
on each end of the tonal range. `tint` already existed but is a green↔magenta
white-balance shift; a colour cast needs a colour *and* a strength, which one
`-1..1` number cannot carry, so this is not an `AdjustmentKey`.

*Specified from first principles, not measured* — which the plan allowed for
this slice. Instagram's `Color` tool was never opened, and a second measurement
pass would have meant navigating a personal feed again. Unlike Lux, where "is
the correction image-dependent?" was a genuine architectural fork that
measurement settled, tinting has no comparable unknown: a colour applied through
a luminance mask is ordinary colour grading, and the one thing measurement would
have added — the swatch palette — is exactly what the constraints forbid copying.
Pictor's eight swatches are its own, muted rather than pure, because a fully
saturated cast at any usable strength reads as a colour error.

*Ownership.* `@pictor-sdk/core` owns the contract and all the meaning —
`ColorTint`, `Tinting`, `parseHexColor`, `isInertTint`, `needsTinting`,
`tintUniform`, `tintingUniforms`, `tintPatch`. The renderer only hands the
resulting numbers to a shader.

*No new render pass.* Each cast rides the luminance mask the effects pass
already computes for the `shadows` and `highlights` adjustments, so tinting adds
uniforms rather than a stage. **No `SCHEMA_VERSION` bump**: `tinting` is additive
and optional, an existing document loads and renders exactly as before.

*Provable no-ops.* An absent, zero-strength or unparseable tint collapses to an
exact zero uniform, and the shader guards each cast on its own mix value — so
zero strength is skipped rather than mixed by zero. An unparseable colour returns
`null` rather than defaulting to black, which as a shadow tint would look like a
plausible edit instead of a mistake.

*The two ends cannot contaminate each other,* because `sMask` is exactly 0 above
luma 0.55 and `hMask` exactly 0 below 0.45. Measured on device at strength 1, per
channel, on the step wedge:

| | step 2 | step 5 | step 10 | step 13 |
| --- | --- | --- | --- | --- |
| shadows tinted teal | `33/78/78` | `76/94/94` | **`170/170/170`** | **`221/221/221`** |
| highlights tinted amber | **`34/34/34`** | **`85/85/85`** | `178/165/150` | `219/188/151` |

Each tint is *byte-identical to the source* outside its own range — not merely
close. The Pipeline Check asserts this as an exact-equality criterion.

*Also verified on device* through the real UI: the strength slider is disabled
until a colour is picked; each end keeps its own colour, strength and set-marker
independently; both tints active at once leave the crossover patch neutral
(`137/136/135`); Cancel and one undo after Done each return the wedge to its
exact baseline; and the **export matches the preview** — patches 11 and 14 read
exactly `187/187/187` and `238/238/238` in the exported image, one patch differing
by 1/255 elsewhere.

*Tests.* 22 new (632 total). Hex parsing including the null-on-typo rule; inert
detection; monotonicity and clamping of strength; that setting one end produces
byte-identical uniforms to setting it alone; serialization round-trip; that
clearing one end deletes its key and leaves the other intact. In `@pictor-sdk/skia`,
that the effects pass runs for a tint even when every adjustment is at rest, that
it still skips for an inert one, and that the shader declares every uniform the
pipeline sets and guards each cast separately.

*Pipeline Check* grew to 12 cases — `tint shadows`, `tint highlights` and
`matrix + both tints`. Its flat samples now compare **per channel** rather than
by mean: a tint is close to luminance-neutral by design, and averaging hid a
plainly teal sample behind a 3/255 change in the mean.

**Slice 5 — tilt shift.** Selective focus: sharp inside a region, blurred
outside it, in two shapes — a radial circle and a linear band.

*Resolution-independent by construction.* `ImageLayerData.tiltShift` stores
`{ mode, x, y, radius, feather, rotation, blur }`, all normalized — `x`/`y` as
fractions of the document, everything else as fractions of the document
**width**, so an aspect change cannot stretch a circle into an ellipse. Nothing
in the chain knows its own pixel size, which is why preview and export cannot
disagree. **No `SCHEMA_VERSION` bump**: additive and optional.

*One blur, crossfaded — which is what makes the guarantee exact.* A true
variable-radius blur needs a different kernel per pixel; this blurs once at the
maximum and mixes by the mask. The shader returns `image.eval(xy)` **unchanged**
where the mask is zero, rather than `mix(a, b, 0)`, so the focus region is
bit-identical to the unblurred render rather than merely arithmetically equal.
`blur: 0` skips the pass entirely.

*The mask exists twice* — in core for controls and hit-testing, in SkSL for
rendering — because core cannot import shader source. A parity test holds them
equal across a grid of points, for seven geometries, **and at two scales**,
which is the property that makes preview equal export.

*Gestures follow the media surface's rules.* `Simultaneous(pan, pinch, rotate)`,
never `Exclusive` against a tap — that gate is what made the story surface feel
laggy. The origin is captured once when the first recogniser activates, so a
second finger landing mid-gesture cannot re-base the interaction on a value it
is itself changing, and each recogniser reports its own running total so they
combine without accumulating.

*Why the blur does not follow the finger.* The geometry lives in the document
and the shader reads it from there, so a live blur would mean dispatching per
frame — the React-state-per-frame rule this codebase forbids. Instead the
gesture drives a transient indicator computed **entirely on the UI thread** (no
dispatch, no re-render, no JS hop per frame) and commits one value on release
inside the tool's batch. That also matches what the research pass measured: the
reference draws no persistent focus ring, only a transient one during
interaction. The indicator is a React Native view, never inside
`renderDocument()`, so no editing chrome can reach an export.

*Verified on device* (Pixel 7, release build, generated probe). Local contrast
in a central column, radial focus versus off — the same measurement the research
pass ran on the reference:

| rows from centre | off | radial | ratio |
| --- | --- | --- | --- |
| 900–1020 | 8.52 | 8.52 | **1.00** |
| 1030–1150 | 8.52 | 8.52 | **1.00** |
| 1160–1280 | 8.51 | 7.74 | 0.91 |
| 1290–1410 | 8.51 | 0.74 | 0.09 |
| 1400–1500 | 6.80 | 0.01 | 0.00 |

Centre exactly 1.00, monotonic outward, fully blurred at the frame. Linear mode
gives a full-width sharp band and **keeps the region where the user put it**
when the mode changes. Dragging 300 px down moved the band by 300 px — rows
1300–1400 went from `0.70` to `10.16` and rows 760–860 the reverse. Cancel and
one undo after Done each restored the uniform `10.01`.

*Tests.* 33 new (662 total). Clamping and idempotence; that the focus centre and
the whole sharp region are exactly 0; monotonic falloff; a hard edge at zero
feather; that a radial region stays a circle on a 4:5 document — stated in
document *pixels*, plus a companion test asserting the inverted aspect
convention would be detected, because the first version of that test was
self-fulfilling and passed under either convention. Then the gesture arithmetic:
that transforms apply from the captured origin, that the feather stays in
proportion under a pinch, that a nonsensical scale is ignored rather than
collapsing the region, and that only a band rotates.

*Pipeline Check* grew to 14 cases. Its tilt-shift cases record a property worth
knowing: **a blur cannot move a flat sample on that fixture at all.** The wedge
is a linear ramp, and convolving a linear ramp with a symmetric kernel returns
the same ramp — measured, with stripes fully outside the focus band still coming
back byte-identical. So the flat samples assert the half they can see (the focus
region is bit-identical) and the black|white edge span carries the rest, with a
new `edgeDiffersFrom` check proving the radial and linear geometries differ
rather than merely blurring.

*A measured limitation.* The tilt-shift mask is provably scale-invariant, but
Skia's Gaussian is approximated with box passes whose count depends on sigma, so
a blurred pixel at the extreme frame corner reads **5/255** apart between a
0.25× preview and a 1× export. The two tilt cases carry an explicit
`scaleTolerance` for that, with the measured number recorded rather than the
global tolerance quietly loosened. Absolute blur radius remains uncalibrated —
6% of document width is a chosen ceiling, not a fitted one.

**Slice 6 — perspective.** Keystone correction on two axes, as a homography
over the image quad, with straighten folded into the same geometric family.

*The spike earned its keep on the first run.* With the perspective divide as a
fixed pixel constant, the same correction came out **stronger at export scale
than at preview scale** — and at 4× it went degenerate outright. Making the
viewer distance relative to the document width fixed it; the two now agree to 12
decimal places, and a test pins it. That would have shipped as a broken export.

The spike also found there is **no degeneracy to guard against**: the
homography's minimum `w` never approaches zero even at 89°. The ±15° range is a
*quality* ceiling — past it the auto-cover eats more of the frame than the
correction is worth — not a numerical one. And the inverse round-trips the whole
document to **2.5 × 10⁻¹³ px**, so hit-testing can invert the render matrix
directly rather than approximating it.

*One cover for the whole family.* Straighten and both perspective axes are
corrected by a single calculation over the composed transform, as the research
pass supported after finding the reference drives all three from one control.
Two consequences worth stating: the composed cover is strictly less than the
product of the separate zooms, and it reproduces the existing
`straightenCoverScale` **exactly** for pure rotation — asserted across four
aspect ratios and seven angles — so replacing it in the render path changes no
already-straightened document.

*Zero is an exact no-op,* structurally: `geometryMatrix` returns the identity
*object* when nothing is set, the renderer then adds no transform group at all,
and the cover returns exactly `1` rather than the `1.0000000000000002` the
general path produces.

*Verified on device* (Pixel 7, release build). The Pipeline Check grew to 17
cases with three geometric ones — vertical, horizontal, and perspective +
straighten together. Each asserts **alpha at all four frame corners**, which is
how "no background exposed" is checked unambiguously: background is transparent,
whereas its colour would be indistinguishable from the fixture's own black. All
three report `frame α [255, 255, 255, 255]`, and preview equals export exactly.
Through the UI: the panel reads out in degrees with a per-mode inline ✕ that
clears only that mode, and Cancel rolls the session back.

*Tests.* 24 new (686 total). Identity-by-reference at rest; clamping; that the
cover is dimensionless across document sizes and that the same normalized point
maps to the same normalized place at any scale; inverse round-trip over a grid;
that no document-boundary point escapes the quad at any extreme with any
straighten; that the composed cover is less than the product of separate zooms
yet at least as large as either alone; and that the already-covered composite
needs no further zoom.

*Harness.* The example's post editor gained a **Use test fixture** entry point.
Device verification kept stalling on the system photo picker, which enters a
state where it silently refuses to open; the generated fixture is deterministic
and always available, for the same reason the Pipeline Check builds its own
image.

*Not built.* The reference drives the geometric family from a ruler dial; this
ships the same three modes on one centred slider with the same degree readout
and per-mode reset. A dial is a presentation refinement, not a capability gap.
Perspective has no canvas gesture — the panel is the only way to set it.

### 8. Public customization & library-boundary audit

**Slice 1 — enforcement.** The invariants in `CLAUDE.md` held by discipline.
Discipline does not survive a hurried afternoon, and three of them — zero native
code, `@pictor-sdk/core` importing nothing from React Native or Skia, shared
runtimes as peers rather than dependencies — are the reasons the library can be
installed at all. They are now tests.

The audit found all four hard invariants clean. What it also found is that the
**public surface is far larger than the supported surface**: 387 exported names,
61% with TSDoc, and a number of them internals that had leaked out of an index
file (`brightnessMatrix`, `needsEffectsPass`, `BUILTIN_PANELS`). At 1.0 every one
of those is a compatibility promise.

So the surface is now written down. [`docs/API-SURFACE.md`](./docs/API-SURFACE.md)
is generated by `pnpm api` and verified by `pnpm api:check`, which a test runs —
a diff in that file during review is the point, because an export added by
accident commits as much as one added on purpose.

*The closed command set is enforced properly.* The first version of that test
counted `switch (cmd.type)` statements and failed on `history.ts`, which
legitimately has one. Counting the wrong thing; the replacement compares the
`Command` union against every literal any source handles, so a command that goes
unhandled and a handler for a command that does not exist both fail — and
separately asserts no package outside core handles commands at all, since a
branch in the renderer would be a second reducer by another name.

*Validated by breaking it.* A check that cannot fail is worthless, so each was
confirmed against a deliberate violation: importing `react-native` into core, a
runtime dependency added to a package, a `cmd.type` branch in `@pictor-sdk/ui`, and
an undeclared export. All four were caught, and the tree restored clean.

**Slice 2 — shrinking the surface.** 387 exported names became **345**, by
removing 42 that describe *how* a stage computes rather than what the library
offers: the colour-matrix maths, the SkSL sources, the per-pass gates, the LUT
texel arithmetic, the text-layout internals, the histogram helpers, and in
`@pictor-sdk/ui` the worklet twins, the slider's detent maths, the built-in panel
registry and the composer's keyboard arithmetic. A consumer who wants the effect
has `buildColorPipelineFilter`; every removed name's tests import it by path, so
nothing was lost.

`@pictor-sdk/ui` was pruned far more conservatively than `@pictor-sdk/skia`, and
deliberately. Its panels, gesture surfaces and controls are exported **so they
can be picked apart** — that is the package's entire purpose — so a broad surface
there is a feature, not a leak. Only helpers that describe one component's
internal wiring were withdrawn.

*What the audit did not do.* "Unused outside the package" turned out to be a
poor proxy for "internal" — `serialize`, `Command`, `SCHEMA_VERSION` and
`EditorState` all look unused from inside this repo and are obviously public
contract. Nothing was removed on usage evidence alone; every removal is
justified by role.

**Slice 3 — the customization claim, enforced.** The library promises any part
of the UI can be replaced. Three tests now hold it to that: the example's
headless screen must build a working editor **without importing `@pictor-sdk/ui`**
(checked against its imports, since the file mentions the package in a comment
saying it does not import it); it must use public entry points only; and every
member of `EditorSlots` must accept `| null`, so a host can swap a slot or drop
it entirely.

**Slice 4 — documenting what remains.** Every one of the 345 public names now
carries TSDoc, up from 213. The point was not coverage for its own sake: a doc
that restates the name is worse than none, because it looks like an answer. Each
says the thing the signature cannot — why `Rect` is normalized but against
different references depending on the field; why `Layer`'s open arm means a
document survives a missing plugin; why `UnresolvedAssetsError` throws instead of
exporting a placeholder; why haptics are a callback rather than a behaviour.

One generator fix fell out of it. `POST_PROFILE` and `STORY_PROFILE` are
re-exported from `@pictor-sdk/core` by `@pictor-sdk/ui`, so they have no local
declaration to attach a comment to — an IDE resolves through to core and shows
the real doc, but the inventory called them undocumented. It now recognises a
pure re-export and records where the name is defined instead, which is more
useful than a comment duplicated in two packages.

| | before | after |
| --- | --- | --- |
| exported names | 387 | **345** |
| documented | 213 | **345** |

**Slice 5 — three audit-tooling gaps.** Review found the tooling itself
flattering the result, which is the worst way for an audit to fail.

*Stability labels contradicted the policy.* The inventory called 322 names
`stable` because they carried no `@experimental` tag, while the README says the
API is experimental until 1.0. Absence of a tag now means **`pre-1.0`** — public
and usable, no compatibility guarantee — and `stable` requires a deliberate
`@stable`. Nothing carries one yet, so the count is honestly **0 stable, 322
pre-1.0, 23 experimental**, and a fourth label `unknown` marks a re-export the
tool could not resolve.

*The drift check skipped silently on a fresh clone.* It reads the built `.d.ts`
and `turbo test` does not depend on `build`, so `pnpm test` alone never enforced
the surface despite the README implying it did. There is now **`pnpm verify`** —
`build → api:check → test → typecheck → lint`, in that order so the surface is
checked against types the same run produced. A test asserts the command exists
and that `build` precedes `api:check`, so the gap cannot go quiet again.

*Re-exports were credited without reading their source.* Every forwarded name
counted as documented and stable. They are now **resolved through to the source
declaration** — inheriting its documentation and its stability, following an
`X as Y` alias to the right name — and a lookup that fails reports `unknown`
rather than passing.

*The generator is now tested.* Its parsing had already been wrong twice, both
times over-reporting: a doc lookup that matched a comment from far earlier in the
file, and this re-export credit. Fixtures pin both, plus the alias case, an
undocumented source, an unresolvable package, a local declaration winning over a
same-named re-export, and a refusal to emit an empty surface when nothing is
built.

### 9. Story multi-photo & extended zoom-out

**Slice 1 — research and specification.** Full specification in
[`story-multiphoto.md`](./docs/research/story-multiphoto.md). Implementation has
not started; this slice is the plan, for review.

The finding that changes the shape of the work: **most of the milestone's
manipulation requirements are already satisfied.** The Story profile's
`movableTypes` already includes `'image'`, and the base photo is excluded from
overlay manipulation by *index 0 + type*, not by type — so an image layer above
the base is already a first-class direct-manipulation layer, with pan, pinch,
rotate, snapping and selection working today. Hit-testing already resolves
top-down, reorder/duplicate/delete are already commands, and the derived
backdrop is already a canvas-cover fill drawn outside the layer transform, so it
already covers in preview, animation and export.

That leaves four real gaps: the base photo's floor is its fitted scale
(`minScaleFactor: 1`); there is no insertion API; the colour panels always target
the *first* image layer rather than the selected one; and there is no host
callback for requesting images.

**One of those is a behaviour change, not an addition.** Today, selecting an
overlay and opening Adjust edits the base photo. Per-photo colour state requires
the panels to follow the selection — almost certainly what a user expects, but it
alters a shipped path, so it is isolated in its own slice to be rejected on its
own if wanted.

*A measurement pass was attempted and abandoned.* Two routes into the
reference's Story composer both landed on the personal feed, showing contacts'
photos. Rather than keep navigating a private account for marginal gain, the pass
was stopped and both captures deleted — the same call made in milestone 7 slice
4, for the same reason. Two figures are therefore first-principles rather than
measured, and are flagged in the spec: the zoom-out floor and the added photo's
presentation.

Masks are deferred to a follow-up; multiple rectangular photos are the required
capability.

**Slice 2 — the zoom floor.** One number: the Story profile's `minScaleFactor`
is now `0.3`, so the base photo may shrink to 30% of its fitted size. The knob
and its profile plumbing already existed, and the gesture machinery — focal
pinch, resistance, settling, pointer-count rebasing — was device-verified in
milestone 5 and is untouched. The general default stays `1`, so the Post profile
and any host that says nothing are unchanged.

*The tests corrected the specification.* It flagged a risk that the floor would
move as the photo rotates. It does not: `mediaFitScale` returns exactly `1` for
a width fit whatever the aspect or rotation, because the renderer normalizes a
layer's natural width to one document-width unit. The Story floor is a constant,
not a computation. The risk is real for `cover` and `contain` fits, where
`composeMediaGesture` already recomputes the limits from the live rotation each
frame — asserted, so a profile that switches fit is covered before one exists.

Also covered: the floor on portrait, landscape and square sources; resistance
below it and settling exactly onto it; the focal point staying under the fingers
while zooming out, stated as the property a user perceives rather than as a
formula; free repositioning at the floor; and double-tap still cycling as a
two-state toggle.

**Slice 3 — insertion.** `createImageLayer`, `createImageLayers` and
`insertImageCommands` in `@pictor-sdk/core`: pure, store-free, and building ordinary
image layers, because an image layer above the base is already a first-class
direct-manipulation layer.

Presentation is library configuration rather than a constant inside a panel —
`DEFAULT_INSERT_IMAGE` gives `width: 0.62` and a cascade, both overridable, and
an optional `transform` replaces the placement wholesale for a host with its own
presentation. Aspect needs no arithmetic: a layer's natural width is one
document-width unit and its height comes from the intrinsic size, so setting the
width fraction preserves the source proportions by construction — a portrait and
a landscape photo inserted together read as the same size.

`sanitizeIntrinsic` clamps pathological metadata: zero, negative, `NaN` and
infinite dimensions fall back to a square, and a ratio beyond 100:1 is bounded.
The cascade wraps rather than marching off-canvas, so a thirty-photo selection
does not pile the last ones into a corner.

A picker result is one undo entry by default and configurable to one per photo.
Cancel adds *nothing* — the document never holds the layers and no history entry
is left behind, asserted rather than assumed. Selection is deliberately not part
of it: it is ephemeral store state, outside history so undo never surprises you
by re-selecting, so the caller selects from the ids it already holds.

The API-surface gate did its job here — the eight new exports failed
`pnpm api:check` until they were reviewed, documented and tagged
`@experimental`.

**Slice 4 — which image a panel edits.** With one photo the answer was always
"the only one", and the panels asked for *the first image layer*. With several,
that silently keeps editing the base while the user has a different photo
selected.

*The target is pinned to the session.* It resolves once, from the selection at
the moment the panel mounts, and is then held by id — `ToolPanelHost` mounts a
fresh panel per activation, so a mount **is** a session and reopening resolves
again. Re-resolving per render would let a selection change mid-drag redirect
the next slider movement to a different photo, and an edit landing silently on
the wrong image is worse than one that does nothing. So a target deleted, locked
or hidden mid-session returns nothing and the panel disables; it never quietly
falls back to the base.

Resolution: a selected editable image wins; text, a sticker, a locked or hidden
image, a deleted id or an empty selection all fall back to the base. Several
images selected picks the **topmost** — one explicit target, because bulk
editing is not designed and applying one slider to several photos by accident is
the surprise this exists to prevent.

*Surfaces follow their panels.* The tilt-shift and crop gesture surfaces used the
base helper too; left alone, the focus ring would have moved one photo while its
sliders edited another.

*Base-only capabilities now say so.* Story media placement and the derived
backdrop are computed from the base photo, where following the selection would
be wrong rather than merely different. They use an explicitly base-scoped helper
and are tested for it, instead of inheriting the behaviour from whichever helper
was nearest. `useBaseImageLayer` stays exported and unchanged.

**Slice 5 — the host contract.** `<Editor requestImages>` is an optional
`() => Promise<readonly InsertableImage[] | null>`. The library never touches
the gallery: permissions, the picker and any HEIC/HEIF transcoding stay with the
host, which is what keeps it free of Expo and of native code.

*The asynchronous behaviour is not render logic,* so it lives in
`createAddPhotoController` — testable without mounting anything, and callable by
a host that wants neither the controller nor the default panel, since
acquisition is kept separate from insertion.

What it guarantees: nothing opens on mount, only on an explicit press. A second
press while the picker is open is ignored, so one intent asks the host once. A
result arriving after the panel unmounts is discarded — the picker can resolve
long after the user moved on, and mutating the document then is a surprise from
nowhere. `null`, `undefined` and `[]` are cancellation: no command, no selection
change, no history entry, and nothing reported. A rejection or a malformed
result adds nothing and reaches `<Editor onError>`. A failure does not wedge the
controller; the next press tries again. With no callback the control renders
disabled rather than throwing.

The whole picker result inserts through the existing batched helper as one undo
entry, and **only the last photo is selected** — the topmost, and the one the
user ends up looking at. Selecting all of them would invite a bulk edit that is
not designed.

*Callbacks are held in a ref, not state.* A callback prop is usually an inline
arrow recreated every render; in state that would notify on every render and
re-render forever.

*Two lifecycle gaps found in review.* The disposal check sat *after* validation,
so a rejected or malformed result arriving once the panel was gone still reached
`onError` — an alert raised at a user who had already moved on. Disposal is now
checked immediately after the `await`, and the catch stays silent once disposed.

And a sparse array passed validation: `new Array(3).every(fn)` is `true` because
`every` **skips holes**, so a host returning one produced sparse layers and a
command list containing `undefined`. Every index is now checked with `in` and
copied into a dense array, and the whole command list is validated before the
*first* dispatch — so a problem found late cannot leave a `beginBatch` open with
no matching end.

Both fixes were confirmed by reverting them: the four disposal tests and the four
sparse tests each fail against the old code. Reverting only *part* of the sparse
fix left the tests passing, because the command-list check caught it — defence in
depth working, and worth knowing rather than assuming.

Availability is **session-scoped** and documented as such: whether a picker
exists is decided at mount, matching the panel's image target, and reopening
picks up a callback added since.

*The example stays a host.* It maps picker results into `InsertableImage` and
nothing else — the boundary test now fails if example code mentions
`createImageLayer`, `insertImageCommands`, `history/beginBatch`, `layer/add`, a
transform or a gesture. Multi-select reuses the same `PHOTO_PICKER_OPTIONS` as
the single picker, because duplicating the `quality: 0.99` normalization is how
one of the two copies eventually stops transcoding HEIC.

**Slice 6 — release-device verification.** Pixel 7 (`panther`), Android 16,
ARM64 **release** APK — `apps/example/android/app/build/outputs/apk/release/app-release.apk`,
35.7 MB, `versionName 0.1.0`. Driven over adb; no Metro. Fixtures are the
generated probes already in the gallery, so no personal media was opened.

*Extended zoom-out.* Fitted base measured **944 px** wide; pinched to the floor
it measured **283 px** against **283.2 px** predicted by `0.3 × fit` — the floor
holds exactly. At the floor the photo sits partly off-canvas (free
repositioning) and **the derived background covers the entire canvas**. Double-
tap from the floor returned it to **944 px exactly**; a second zoomed past
cover. Cancel restored the pre-session fit (1064 px at full canvas width), and
after Done a single undo restored it too — one entry for the whole session.

*Multi-photo insertion.* Three photos selected in one picker session inserted as
three overlays, cascaded so none hid another, each at the same width fraction
with its own aspect preserved. **One undo removed all three; redo restored
them.** The topmost is the last selected. No selection chrome anywhere.

*Per-photo targeting, pinned.* With one overlay selected, raising brightness
moved only that overlay — base `17→17`, overlay 1 `52→52`, overlay 2
`136→185`, overlay 3 `255→255`. Then, **with the panel still open**, selecting a
different overlay and moving the slider again changed the *original* target
(`185→157`) and left the newly selected one at `52`. The session does not
redirect.

*Direct manipulation.* An overlay dragged and moved on the first touch, with no
select-first tap.

*Export.* The exported composition carries the base, the derived background, all
three transformed overlays in the right z-order, and the per-photo brightness
edit — with **no selection chrome, guides or interaction UI**.

*Hardening.* Composed gestures over the four-image composition: 273 frames,
**2.56% janky**, p50 **5 ms**, p90 **7 ms**, p95 **13 ms**, p99 **25 ms**. Across
three add-then-undo cycles GPU memory rose 78.7 → 91.6 MB and PSS 660 → 767 MB;
backgrounding returned **91.6 → 37.2 MB** GPU and **749 → 657 MB** PSS, so the
growth is platform surface caching rather than a leak — the same conclusion
milestone 5 reached, now confirmed with multi-photo compositions. No app-scoped
fatal lines or asset errors for the whole session. A deliberately invalid remote
source rendered the documented placeholder and left the editor usable.

#### Real-finger pass — user-run, qualitative

Everything above is **adb-measured**: numbers read out of screenshots and
`dumpsys`. The things injection cannot judge were confirmed by the user on the
device, by hand. Recorded as confirmations rather than measurements, and kept
visibly separate, because that is exactly what they are:

| Confirmed by hand | |
| --- | --- |
| Base photo pinch — zoom-out and zoom-in | ✅ |
| Rotation while scaling | ✅ |
| One-finger continuation after a pointer transition | ✅ |
| Gestures on inserted photos | ✅ |
| Reorder, duplicate, delete | ✅ |
| Per-photo editing | ✅ |

**No gain figures are recorded**, and none should be inferred. Injected
multitouch under-delivers cumulative scale and rotation — 56° injected reads as
21° applied — so the only honest quantitative statement about gain is that it
was not measured. What the user establishes here is that the gestures behave
correctly in the hand, which is the thing injection provably cannot tell us and
the reason the milestone-5 gate existed at all. That gate is now **closed**.

#### What this pass did **not** establish

- **HEIF and EXIF-rotated media were not exercised in this pass.** Only generated
  probes were used, deliberately, to avoid opening personal photos. That
  coverage remains the milestone-2 EXIF gate, which is closed on a generated
  orientation-6 fixture.
- **Preview↔export parity for this specific composition** was measured only to
  ~2% by landmark ratios between screenshots, which is the precision of that
  method rather than of the renderer. The rigorous instrument is the Pipeline
  Check — 17/17, exact pixels, preview scale against export scale.
- **Panel targeting was verified over adb through Adjust,** with the pinning
  measured numerically. Filter, Lux, Color, Tilt Shift, Perspective and Crop
  share the same pinned-target hook, asserted by test; the user's pass confirms
  per-photo editing works by hand across the tools.

Reorder, duplicate and delete were not exercised over adb, but are confirmed in
the user's real-finger pass above and covered by unit tests.

*Ownership boundary.* The host owns acquisition — permissions, the picker, and
HEIC/HEIF normalization. The library owns layer construction, placement,
history, gestures and rendering. Enforced: the boundary test fails if any
example file mentions `createImageLayer`, `insertImageCommands`,
`history/beginBatch`, `layer/add`, a transform or a gesture.

### 10. Planned

Production hardening and package release.

### V2. Video playback foundation — research complete

**Findings.** See [`docs/research/video-playback.md`](./docs/research/video-playback.md),
established by reading the installed source of the pinned versions.

The good news first: `@shopify/react-native-skia@2.2.12` already ships a native
video decoder that yields `SkImage` frames. Skia is already a peer dependency,
so decoding needs **no Pictor-owned native module, no podspec, no Gradle and no
config plugin**, and frames enter the same composition path as every other
layer. That removes the largest risk the milestone appeared to carry.

The constraint: on Android, Skia's video object runs two independent pipelines —
`MediaCodec` for frames and a *separate* `MediaPlayer` for audio — and exposes
no way to read the audio position. iOS uses one `AVPlayer` and is inherently
synchronised. So "audio is the authoritative clock" is not expressible on
Android with the pinned API, and video time is derived from wall-clock deltas
instead. The research documents three options, their costs, and what still needs
a device spike to settle.

**Decision: a Pictor-owned native decoder**, in a separately installed adapter
package, with a device spike first. It is the only option that meets the brief
on both platforms, and the only one giving random-access `frameAt(sourceTime)`
rather than a stream pull — which every other M2 requirement (frame-stepping,
seam handover, no stale frame after a seek) is easier against.

It needs no Skia fork: `Skia.Image.MakeImageFromNativeBuffer` takes a raw
pointer as a JS `BigInt`, so a native decoder can hand across an
`AHardwareBuffer*` and get an `SkImage` that draws through the ordinary
composition path. **Verified on the Pixel 7**, in a release build.

**The spike also made that decision compulsory rather than preferred.**
`Skia.Video` aborts the process on Android in the pinned version:
`~RNSkAndroidVideo` calls JNI from a destructor, Hermes' concurrent GC thread
finalizes it while unattached, and a throwing destructor terminates the process.
The fallback of building on Skia's own decoder is therefore not available at
all. Two constraints fall out of the same run: **`minSdk` must be ≥ 26** (Expo
SDK 54 defaults to 24, and Skia compiles its `AHardwareBuffer` path out below
26), and the adapter must never touch JNI in a destructor reachable from the GC
thread.

### V2B. Android native playback adapter — complete

**Scope.** Android only, single clip, by decision: iOS is deferred until this
architecture is measured, and no second native implementation is started until
the first one is proven.

**The production architecture, and the only one.** Media3 ExoPlayer 1.9.4
decodes into a persistent external-OES `SurfaceTexture`; the UI runtime holds
**one** `GL_TEXTURE_EXTERNAL_OES` and **one** `SkImage`, rebound in place every
frame rather than recreated; Skia composes it with the rest of the document down
the ordinary path. No frame crosses the JS thread and no frame causes a React
render. ExoPlayer owns decoding, buffering, audio focus, A/V synchronisation,
seeking, speed and lifecycle; Pictor owns the document, the timeline and the
composition. No Media3 type appears in a Pictor signature.

**The custom backend is retired.** `MediaCodec`, `AudioTrack`, `ImageReader` and
the `AHardwareBuffer` presentation pool are deleted, along with their diagnostic
screens. That path reached one-frame synchronisation and cost several slices on
codec pacing, buffer ownership, async-flush races and a driver-level GL leak —
none of which is Pictor's problem to solve, and none of which accumulates the
per-device workarounds ExoPlayer already carries. Everything below the
"Superseded" heading is the record of how it was built and measured; the pure
clock and convergence tests that outlived it are still in the suite.

**What was proven.** Encoded pixels are the arbiter — every fixture burns its
frame number and timestamp into visible pixels, so a screenshot can be read
against the reported time:

| Gate | Result |
| --- | --- |
| Portrait 1080×1920 | Pixels `L 00898` → 29.933 s, paired PTS **29.933 s** |
| Landscape 1920×1080 | Pixels `W 00183` → 6.100 s, paired PTS **6.100 s** |
| Remote over a controlled endpoint | Pixels `W 00236` → 7.867 s, paired PTS 7.833 s |
| Endpoint failure | No crash, last frame held, error reported with Media3's own recoverable/fatal classification |
| Reconnect after failure | `retry()` resumes on the same player, texture and `SkImage` |
| Scheduling latency, 90 s | p50 28.4 ms, p95 36.9 ms, max 42.0 ms |
| Display offset stability | Flat across checkpoints (62.6 → 62.4 ms) where the pre-fix path grew to 616 ms |
| Lifecycle | Pause/resume, seek, rate change, source change, release, unmount-while-playing and re-entry, all clean |

**One metric left acceptance.** The consumption-offset percentile is
**unobservable through stable Media3 APIs**: `Player.currentPosition` steps by
51 ms on average and 83 ms at worst, so an offset computed against it measures
that granularity rather than the picture. It is diagnostic-only, and it is not
an acceptance criterion. What is accepted instead: encoded-pixel agreement,
scheduling latency, pairing counters, lifecycle and memory.

**`@pictor-sdk/video-android`** is the first — and only — Pictor package containing
native code, which is what CLAUDE.md permits for separately installed video
adapters and nowhere else. Installing it raises a host's `minSdkVersion`; not
installing it leaves image-only consumers exactly where they were, and the
workspace invariant suite now enforces both halves of that: no default-installed
package contains native code, and none may depend on an adapter.

**Requires Android API 29**, which is now conservative rather than forced. Those
steps were the retired backend's: 26 for `HardwareBuffer`, 28 for
`Image.getHardwareBuffer()`, 29 for the `ImageReader` overload taking
`USAGE_GPU_SAMPLED_IMAGE`. The surviving path needs 24 — `SurfaceTexture` and
`GL_TEXTURE_EXTERNAL_OES` long predate it and Media3 1.9.4's own floor is 23 —
but 29 stands until something older than the one device here has actually run
it. Declaring 24 from a table of API levels would be a support claim with no
test behind it.

#### Superseded — the retired custom backend, kept as record

**Design.** `MediaCodec` decodes into an `ImageReader`; frames are handed to JS
as `AHardwareBuffer` addresses and become `SkImage`s through
`MakeImageFromNativeBuffer`, so they draw down the ordinary composition path.
`AudioTrack.getTimestamp()` is the authoritative clock — the arithmetic that
turns its `(framePosition, nanoTime)` pair into a playhead lives in
`src/clock.ts` and is tested in plain Node. Frame ownership and source-keyed
generations live in `src/frames.ts`, likewise pure and likewise tested there:
every borrowed buffer has one owner and one release point, and a seek bumps a
generation so frames still in flight are released rather than drawn.

Nothing native is reachable from a finalizer. That is a direct response to the
`Skia.Video` crash: `~RNSkAndroidVideo` calls JNI from Hermes' GC thread and
aborts the process, so here every handle is an integer into a map the module
owns and `release` is explicit.

**Measured on the Pixel 7, release APK.** Decode **p50 1.0 ms, p90 1.9 ms,
p95 2.2 ms, p99 2.7 ms** for 1080×1920 H.264 — comfortably inside a 16.7 ms
vsync. All 300 frames of the fixture decode. The audio clock advances and
frames now carry true presentation times.

**It draws, and it synchronises.** Measured on the Pixel 7 in a release APK,
six seconds into playback: **A/V drift −32.9 ms, max |149 ms|** — inside one
frame at 30fps — with the displayed frame's burned-in timestamp matching the
reported presentation time exactly. Decode **p50 0.6 ms, p90 1.3 ms, p95 1.6 ms,
p99 2.5 ms**. Outstanding buffers **2, max 3**, and the ownership ledger
balances: `retired + dropped + outstanding = acquired`.

Four defects stood between the previous state and this one, and each looked like
something else:

| Symptom | Cause |
| --- | --- |
| Black canvas | The `SkImage` was built on the **JS thread**. A GPU-backed image belongs to the context of the thread that created it; built there it draws **nothing at all** — no error, no warning. It is now built in a UI-thread worklet, which is why Skia's own `useVideo` does the same |
| Video 1.2 s behind audio | `setState` on every tick re-rendered the whole screen 30–60×/s, starving the JS thread and throttling the rate frames could be drained. The frame path no longer touches React |
| Video jumping to the end of the clip | Decoding was unpaced: MediaCodec ran the whole file in a fraction of a second and the `ImageReader`'s eight buffers meant all but the last few frames were overwritten before they could be taken. The decoder now paces against the authoritative clock with a bounded 200 ms lead |
| Reported drift of −3 s while the picture looked right | Presentation times came from a FIFO that gained an entry per rendered frame but lost nothing when the reader discarded one, so old timestamps were paired with new images. They now come from the image's own timestamp |

**Diagnosis note.** Two image probes failed in a row and the obvious reading was
"`MakeImageFromNativeBuffer` cannot draw on this device" — a native limitation,
and grounds to stop. A control that drew a plain `<Rect>` and a CPU raster image
through the identical Canvas showed both working, which killed that conclusion
and pointed at the thread instead. Without the control the milestone would have
been abandoned on a false finding.

**Gate results, Pixel 7, release APK.** Measured, not inferred. Fixture is a
generated five-minute 1080×1920 30fps H.264/AAC clip with burned-in frame
counters, so the picture on screen can be read against the reported time.

| Gate | Result |
| --- | --- |
| First frame renders | **Pass.** Predecoded and painted before anything plays |
| Continuous playback renders motion | **Pass.** 30.4 decoded/s, 25.3 distinct frames presented/s, 0 dropped |
| **Seek to zero** | **Pass.** `A 0000 @ 00:00:00.000`, position 0.000 s, pts 0.000 s, drift 0.0 ms |
| Forward seek | **Pass.** 8 s → position 8.000 s, pts 8.000 s, drift 0.0 ms |
| Backward seek, no stale frame | **Pass.** 8 s → 5 s → `A 0150 @ 05.000`, drift 0.0 ms |
| Pause holds one frame | **Pass.** Unchanged over 3 s; position frozen |
| Resume without jump | **Pass** |
| No per-frame React render | **Pass** by construction |
| Outstanding buffers bounded | **Pass.** 4–5, max 5, over 2 517 leases |
| Ownership ledger | **Pass.** `retired + dropped + outstanding = acquired`, 2 517 vs 2 517 |
| Fatal/native logs | **Pass.** None in the 90 s run |
| **Steady-state A/V offset** | **p50 21.2 ms, p95 46.1 ms, p99 62.1 ms, max 199.0 ms.** n = 5 999 over 90 s. p95 exceeds one frame — see the decomposition below |
| Transients | Bounded: max 14.1 ms, worst recovery 7.3 ms, n = 10 |
| Decode latency | p50 0.8 ms, p90 1.5 ms, p95 1.9 ms, p99 3.2 ms |
| **Native memory** | **Plateaus.** Climbs to ~65 MB over ~110 s then oscillates 60–67 MB for the rest of a 230 s run. Bounded churn, not a leak |
| Twenty create/release cycles | **Not run** to completion |
| Background/resume | **Not run** |
| Seek matrix (non-keyframe, near-end, end, repeated) | **Not run** |

**On "within one frame".** The earlier claim of −32.9 ms was a single sample and
should not have been offered as evidence; a max of 149 ms was reported alongside
it without saying which it was. Steady state and transients are now separated by
construction — a transient closes only after ten consecutive in-frame samples,
so a lucky sample cannot end one — and post-EOS samples are excluded, because a
held last frame drifts against a running clock and means nothing. On that basis
p50 is inside a frame and p95 is not, and the table says so.

**Four causes found and fixed while measuring**, none of which was visible in
the readout that preceded it:

| Symptom | Cause |
| --- | --- |
| Seek to zero showed the previous frame | `if (stamped > 0)` treated a presentation time of zero as "unavailable" — and zero is exactly the frame a seek-to-start must show. Availability is now decided once, explicitly, and zero is a value |
| Native heap 1.5 GB in 60 s, process killed | `makeNonTextureImage()` copied every frame to the CPU, ~8 MB at 1080×1920. It existed to cross GPU contexts; once the image is built in the UI worklet there is no context to cross, and no copy |
| Half of all frames dropped, ~12 fps on screen, offset excursions of seconds | The decode lead (400 ms) exceeded what the ring could hold (8 frames ≈ 267 ms), so the ring evicted frames before they were shown. The lead is now bounded by the ring |
| A second buffer leaked per frame | A fast path took two slots for one image and returned one. One slot, one insert, one release point |

### Synchronisation, decomposed

A single offset number cannot say *why* video is late, and optimising against it
invites the wrong fixes. Every tick is now decomposed, and the categories are
measured separately:

| Component | p50 | p95 | Reading |
| --- | --- | --- | --- |
| Presented offset | 21.2 ms | 46.1 ms | The headline number |
| Frame quantisation | — | 31.6 ms | Bounded by one frame by construction. Not a defect |
| Decoder lateness | 32.9 ms | **33.3 ms** | Exactly one frame, on 11.8% of ticks |
| Scheduler lateness | 0.0 ms | **0.0 ms** | Never fires. The right frame is always selected when present |
| Clock correction | — | 0.6 ms | The audio clock is stable; not a timestamp-freshness problem |

#### The decoder was rewritten in async callback mode, and it did not help

The polling loop gated output delivery together with input pacing, which was a
real defect. It was replaced with `MediaCodec.setCallback` on the decode thread:
input is fed only inside the bounded lead and otherwise **retained**, while
output is released to the ImageReader **unconditionally**. Seek, flush and
release are posted to that same thread, so nothing else touches the codec.

The decoupling is proven, not asserted:

| Instrumentation | Result |
| --- | --- |
| Output delivered while the input gate was shut | **2 704 of 2 745 (98.5%)** — zero by construction under the old loop |
| Input buffers retained by pacing | 2, steady |
| Handler CPU | decode thread **4.0%**, audio thread **2.0%** — no spin |
| Lead vs ring capacity | 320 ms against a ring of 12 at 30fps (400 ms) — consistent, checked at runtime |

**And p95 did not improve: 56.0 ms, against 46.1 ms for the polling version.**
Deepening the ImageReader from 16 to 24 slots — after the counters showed 2 775
decoded against 2 436 acquired — changed nothing either.

So input/output coupling is **ruled out by measurement** as the explanation for
the one-frame miss. What remains is tick-to-frame aliasing: the presentation
tick runs at ~70 Hz against 30fps frames, so a frame becomes due up to one tick
(~14 ms) before the tick that first acquires it. That is acquisition latency,
not decode latency, and it is not addressable by pacing at all.

**p95 does not meet the one-frame bar, and the decomposition says why.** The
offset is quantisation (≤ 1 frame, inherent) plus one frame of *delivery*
latency on the ticks where the current frame has been decoded but has not yet
travelled codec → ImageReader → acquire. Scheduler lateness is exactly zero
across 6 009 ticks, so it is not a missed tick or contention; clock correction
is 0.6 ms, so it is not extrapolation error.

Two levers were tried and measured rather than assumed:

- **More lookahead.** Ring 8 → 12 and lead 200 → 320 ms changed decoder lateness
  not at all (still 33.0 ms p50 on ~20% of ticks). The decoder is not short of
  runway.
- **Draining decoded output while input is paced.** Measured *worse*: p95 46 →
  56 ms and max 125 → 306 ms, because the loop then spins at full rate against
  the render thread. Reverted.

The remaining lever is to present frames early — selecting against
`position + one frame`, or choosing the frame *nearest* the audio instant rather
than the newest at or before it. Both halve the number. Both show the viewer a
frame before its moment, and an earlier revision that did this also corrupted
the diagnosis: "expected frame" was computed against the same shifted reference,
so the trace reported a constant one-frame decoder lateness that was entirely an
artefact. It has been removed and is not coming back for a metric.

**So p95 within one frame is not reachable in this architecture without
presenting future video.** That is the precise blocker, and the endurance gates
remain gated behind it.

### M2C step 0 — the UI-runtime binding is installable

Before moving any of the frame path off the JS thread, the question was whether
a third-party `jsi::HostObject` can be reached from the pinned
Reanimated 4.1.7 / Worklets 0.5.1 UI runtime at all. It can, by a supported
route, and the route is not the obvious one.

`WorkletRuntimeRegistry` exposes only `isRuntimeAlive` — the UI runtime pointer
cannot be enumerated. But it does not need to be. From
`worklets/SharedItems/Serializable.cpp`:

```cpp
} else if (object.isHostObject(rt)) {
  if (object.isHostObject<SerializableJSRef>(rt)) return object;
  serializable = std::make_shared<SerializableHostObject>(rt, object.getHostObject(rt));
}
```

Any host object captured in a worklet closure is wrapped in a
`SerializableHostObject` holding the **same `shared_ptr`**, so the identical C++
instance materialises in the target runtime. This is how Skia's own objects work
inside worklets.

Measured on the Pixel 7, calling one installed object from both runtimes:

```
JS  mqt_v_js|rt=12970367415952619504  n=1
UI  .pictor.example|rt=12970367418099877576  n=2
```

Different runtime pointers, different threads, and a shared counter advancing
1 → 2 across them — the same C++ object, reached from the UI runtime, with no
crash and no fatal log lines. Linking required `prefab true` and
`-DANDROID_STL=c++_shared`; React Native's prefab libraries are built against
the shared STL and configuration fails outright against a static one.

**Not yet built:** native `OnImageAvailableListener` acquisition into a bounded
ready queue, and the UI-runtime scheduling that would draw a clip from it. The
installation gate is passed; the one-clip proof is not.

### Leak isolation

The leak was found by bisecting the pipeline, not by guessing. A debug stage
selector runs the same session with progressively more of it enabled — audio
only; decode without rendering; acquire and close the Image natively; import to
Skia and dispose without displaying; present through the ring — and the same
counters are read at each stage.

The decisive measurement was a **control**: the lab open with no session at all
grew 32 kB in 30 s, and the menu 72 kB. The app baseline does not leak, so the
growth belonged to the session. Then, once the fixes below were in, **every
stage grew identically** — audio-only the same as full presentation — which
ruled out the video path, the ImageReader and Skia's import together, and
pointed at what all stages share.

| Cause | Evidence |
| --- | --- |
| `Image.getHardwareBuffer()` returns an **owned** `HardwareBuffer` that must be closed. Only the Image was closed | Found by audit. Every frame leaked one AHardwareBuffer reference, reclaimed by the finalizer — which is why the heap climbed steadily rather than exploding |
| `makeNonTextureImage()` copied every frame to the CPU | ~8 MB per frame, 240 MB/s at 30fps: 1.5 GB in sixty seconds and the process killed |
| A fast path took two slots for one image and returned one | A second buffer leaked per frame |
| Both decode loops re-posted a **fresh lambda and Message** per pass, and audio allocated a `ByteArray` per output buffer | Growth tracked loop rate, not decode work: audio-only leaked *fastest* because its loop spun hardest. Fixing it cut growth 5×, from 37 MB to 7.3 MB per 30 s |
| The loops spun rather than scheduling | Replaced with `postDelayed`; the residual then became uniform across stages and plateaus |

**A debug memory cutoff** (`memoryGuard.ts`) stops playback and releases the
session if the native heap passes a ceiling or climbs across every sample of a
window. It exists because the 1.5 GB run let Android's low-memory killer reclaim
from other applications before it gave up on this one, and no diagnostic run
should be able to do that again. It is **debug-only and must be removed before
release**, along with the stage selector.

**Why `RETIRE_LAG_TICKS` is 2, and what it does not prove.** Skia offers **no
render-completion signal** — nothing reports "this image has finished being
drawn". The lag is therefore a conservative delay, not a guarantee: a frame stays
leased for two further ticks after it leaves the screen, by which time the
renderer has been handed its replacement at least twice. The evidence that it is
sufficient is negative and bounded — over 2 517 leases in a 90 s run the ledger
balanced exactly, outstanding never exceeded 5, and no fatal or native log line
appeared — which is consistent with safety but does not establish it. If a
render-completion signal becomes available it should replace this. Until then
the lag is the smallest value for which that evidence holds.

### M3. Multi-clip timeline editor — in progress

**API ownership.** The boundary is the deliverable as much as the editor is:

| Package | Owns | Never contains |
| --- | --- | --- |
| `@pictor-sdk/video-core` | Project, commands, history, store, timeline geometry, playlist mapping, thumbnail policy | React Native, Skia, native code, decoding |
| `@pictor-sdk/video-android` | Media3 playback, playlist binding, thumbnail decoding | Timeline geometry, UI, gesture handling |
| `@pictor-sdk/video-skia` | Composing the external texture | Playback, decoding, timeline logic |
| `@pictor-sdk/video-ui` | React Native timeline components and gestures | Skia, any adapter, any player |
| `apps/example` | Acquisition, normalisation, composition | Geometry, Media3, gestures, history, thumbnails |

The last row is enforced by reading the screen: `TimelineEditor.tsx` contains no
pixel arithmetic, no `Media3` import beyond the published playback hook, no
gesture handler and no thumbnail call. Anything it had needed to write itself
would have been a hole in the public API.

**Usage.**

```tsx
import { VideoProvider, createVideoProject } from '@pictor-sdk/video-core'
import { createAndroidThumbnailProvider, useMedia3Playback } from '@pictor-sdk/video-android'
import { VideoTimeline, VideoTransport } from '@pictor-sdk/video-ui'

const provider = createAndroidThumbnailProvider()

<VideoProvider initialProject={createVideoProject()}>
  <VideoTimeline
    provider={provider}
    theme={{ clipSelected: '#2f6f4f', playhead: '#ffcc66' }}
    snapThresholdUs={120_000}
    onSeek={playback.seek}
    renderClip={({ placement, selected, x, width }) => <MyClip … />}
  />
  <VideoTransport onPlay={playback.play} onPause={playback.pause} onRate={playback.setRate} />
</VideoProvider>
```

Every component takes a theme, a `style` and a render prop. The transport calls
back rather than driving a player, which is what lets the timeline work with any
backend — and what keeps `@pictor-sdk/video-ui` free of native code.

**Tests.** 375 in `@pictor-sdk/video-core` (playlist round trips, geometry, thumbnail
policy, store transactions), 22 in `@pictor-sdk/video-ui` (what each gesture means),
45 JVM tests for the Kotlin clock. The workspace-invariant suite gained a rule
that `@pictor-sdk/video-ui` can never take a Skia or adapter dependency.

**Device gates — Pixel 7, release APK, 2026-08-30.** Three clips of different
durations and aspect ratios: 10 s portrait 1080×1920, 10 s landscape 1920×1080,
300 s portrait. Every reading is against pixels burned into the fixtures.

| Gate | Result |
| --- | --- |
| Three clips, mixed aspect | **Pass.** 3 clips → 3 windows, 5:20.000 total |
| Seam playback | **Pass.** Playhead 14.188 s → window 1/3, pixels `W 00129` = 4.300 s, letterboxed for the aspect change on the same texture |
| Frame-accurate seek, playing | **Pass.** Pixels `A 0134` = 4.467 s at playhead 4.360 s |
| Frame-accurate seek, paused | **Pass.** Pixels `A 0248` = 8.267 s at playhead 8.266 s — 1 ms |
| Rapid scrub across seams | **Pass.** 24 seam crossings, no stale frame: window 3/4, pixels `L 00010` = 0.333 s at playhead 20.219 s |
| Split / duplicate / delete | **Pass.** 3 → 4 → 5 → 4 clips, windows following exactly |
| Undo / redo | **Pass.** Three undos walk back delete, duplicate and split — one entry each — and redo returns |
| Playhead outside history | **Pass.** 0:05.100 unchanged across every edit and undo above |
| Autoscroll | **Pass.** A drag held at the edge carries the view across a seam into window 1/3 |
| Background / resume | **Pass.** Home and relaunch, playback resumes, no fatal logs |
| One texture, one `SkImage` | **Pass.** Never recreated across playlist changes, seeks, reorders or aspect changes |
| Native memory | **Bounded.** 90 MB after the full gate run |
| Fatal logs | **None** across every gate |

**A hypothesis the instrumentation refuted.** Steady playback logs
`LegacySurfaceTexture is not attached` at about 15/s. The obvious reading is that
`updateTexImage` sometimes fails — and because the availability flag was consumed
*before* the call, a failure would lose the frame outright. `update` now measures
success by whether the texture's timestamp advanced and puts the signal back if
it did not, so a failure becomes a one-tick retry instead of a dropped frame, and
the retries are counted. **The counter reads zero.** Every latch succeeds; the
log line is platform noise, not frame loss. The retry stays as a safety net that
has never fired, and the counter stays so the claim remains checkable.

### Verification tiers

Three different claims, kept apart on purpose. "It compiles" is not "it ran",
and "adb tapped it" is not "a person used it".

| | Meaning |
| --- | --- |
| **Implemented** | Code exists and is unit-tested |
| **Device-verified** | Ran on the Pixel 7 release APK, checked against encoded pixels or live counters |
| **Human-pending** | Correct by test, but needs a real finger — `adb` cannot deliver the gesture faithfully |

| Capability | Implemented | Device-verified | Human-pending |
| --- | :---: | :---: | :---: |
| Multi-clip playlist, seams | ✅ | ✅ | — |
| Frame-accurate seek (playing and paused) | ✅ | ✅ | — |
| Rapid scrub across seams | ✅ | ✅ | — |
| Split / delete / duplicate / undo / redo | ✅ | ✅ | — |
| Autoscroll at the viewport edge | ✅ | ✅ | — |
| Background / resume | ✅ | ✅ | — |
| Thumbnails, incl. remote sources | ✅ | ✅ | — |
| Remote clip in the timeline | ✅ | ✅ | — |
| Photo clips | policy only | ✅ (refusal) | — |
| Two-finger timeline zoom | ✅ | — | **yes** |
| Trim handles (drag) | ✅ | — | **yes** |
| Long-press reorder | ✅ | — | **yes** |
| Autoscroll *while* trimming/reordering | ✅ | — | **yes** |
| Second-finger interruption / cancel | ✅ | — | **yes** |

Human-pending is not "untested": `trimAtX`, `reorderTargetIndex`, `zoomAbout`
and the transaction rules are unit-tested, and cancellation is tested in the
store. What no test covers is *feel*, and what `adb` cannot produce is a genuine
two-pointer pinch or a sustained press-then-drag. **Gesture gain has deliberately
not been tuned from injected input** — injected multitouch under-reports, and
calibrating against it would be calibrating against the instrument.

### Photo clips — explicit policy, not a silent skip

Media3 1.9.4 *can* put a still in the playlist on one authoritative clock
(`MediaItem.Builder.setImageDurationMs`), but `ImageRenderer` has no `Surface`:
its output is `ImageOutput.onImageAvailable(long, Bitmap)`, reached through
`MSG_SET_IMAGE_OUTPUT` rather than `MSG_SET_VIDEO_OUTPUT`. A photo therefore
cannot reach the persistent external-OES texture the compositor draws. Full
evidence, read from the shipped `.aar` with `javap`, is in
`docs/research/media3-photo-clips.md`.

So, until that is solved:

- `playlistOf` returns `{ items, unsupported }` and reports a photo as
  `photo-unsupported` with a message naming the cause.
- `Media3.setPlaylist` **throws** rather than loading a playlist that would
  diverge, unless the caller passes `allowDivergence: true`.
- The editor keeps drawing the timeline and simply does not load playback —
  device-verified: adding a photo to two videos gives `clips 3, windows 2,
  player window 0/0`, Media3 idle, no crash.
- `playableDuration` sums **window spans**, not the last window's end, because
  those differ exactly when the unsupported clip is in the middle — an
  end-based measure reports zero divergence while seconds never play.

The reason for refusing rather than skipping: a skipped clip keeps its span on
the timeline while contributing nothing to playback, so the two clocks disagree
by its length and every later seam lands wrong. That does not present as an
error; it presents as an editor that works and is slightly out of sync.

### Cross-window freeze — 100 cycles, not reproduced

The freeze observed once during M3 was soaked: 100 × (seek into window 2 → play
→ pause → **backward cross-window seek** → resume), on three clips.

| | Result |
| --- | --- |
| Cycles | 100 |
| Window transitions | 203 |
| Freezes | **0** |
| Missed latches | 0 |
| Fatal logs | 0 |
| Final state | window 2/3, playhead 0:25.939, pixels `L 00180` = 6.000 s |

Low-cost counters were added and kept: `seeksRequested` / `seeksAccepted` /
`pendingSeek`, Media3's `playbackState`, and the last paired PTS. If it recurs,
it is diagnosable instead of anecdotal.

**A measurement trap worth recording.** The first reading of this soak appeared
to show a stall — "seams crossed" stuck at 153 across the last three
checkpoints. It was the instrument: `uiautomator dump` fails with `could not get
idle state` while the screen animates, and because every sample wrote to the
same device path, the `pull` returned the *previous* dump. A screenshot taken at
the same instant showed 203 and a correctly advancing playhead. Screenshots are
always live; dumps are not. The same shape as an earlier lesson in this project —
a fixed metric and work that never ran look identical.

**One diagnostic caused one crash, and it is worth stating.** Adding
`player.playbackState` to `state()` crashed with `Player is accessed on the wrong
thread`: `state()` is called from JS and must read nothing but volatiles. It is
now cached on the player's own thread by the anchor pump, where `ready` and
`ended` already were.

### The exception storm was RNSkia's canvas, not our texture

Steady playback logged `LegacySurfaceTexture is not attached` about twenty times
a second, paired one-to-one with `updateAndRelease() failed`. It looked like a
contended texture. Tracing every caller showed two different SurfaceTextures:

| caller | texture | when | result |
| --- | --- | --- | --- |
| `VideoSurface.update` ← our worklet, UI runtime | the video OES texture | once per consumed availability event | always succeeds |
| `RNSkOpenGLCanvasProvider::renderToCanvas` | the **Canvas TextureView's own** SurfaceTexture | every rendered frame | throws, caught, logged |

RNSkia takes that texture only when the canvas is **not opaque**, then calls
`updateTexImage` on it from a thread where it is not attached. So the fix is not
to catch anything: an opaque canvas takes the `ANativeWindow` directly and the
invalid call never happens. Measured on the Pixel 7, 15 s of continuous playback,
no screen recording (which adds its own overhead):

| | transparent (before) | opaque (after) |
| --- | ---: | ---: |
| `not attached` exceptions | **289** (19.3/s) | **0** |
| `updateAndRelease() failed` | 289 | **0** |
| HWUI frames composited | 468 (31/s) | **138** (9.2/s) |
| Janky frames | 2 (0.43%) | **0 (0.00%)** |
| Slow UI thread | 2 | **0** |
| p50 / p90 / p95 / p99 | 6 / 9 / 10 / 13 ms | **5 / 8 / 9 / 10 ms** |

The frame count is the second finding: a transparent TextureView makes HWUI
composite once per video frame, so removing the transparency cut compositing work
by 70% as well.

**Whether React renders per frame is measured directly, not inferred from that.**
An earlier version of this note read the HWUI count as proof; it is not, because
that number also moves with what else is on screen. The screen counts its own
renders in the component body and reports them per second. During 30 fps playback
it reads **13 renders/s** — the 10/s position poll, the 4/s diagnostics poll and
the 1/s sampler — against `frames pulled` advancing at 30/s. A frame reaching the
texture costs no render, and the counter stays to keep it that way.

**The video canvas is opaque by default, and overlays go inside it.** A
transparent Skia canvas is a TextureView, which is what invites RNSkia's
per-frame `updateTexImage`; it also makes HWUI composite once per video frame.
So the preview canvas is opaque, and anything drawn over the video — text,
stickers, controls, the timeline's own overlays — belongs in the **same Skia
composition** rather than as React Native views layered on top. Putting them
above a transparent canvas would reintroduce both costs, and keeping them inside
is what preserves the single render path that makes preview equal export.

**One owner latches each frame.** `VideoSurface.update` is gated on the surface
generation, so a worklet that ticks after its surface was retired or replaced is
refused rather than allowed to consume an availability event for a texture nobody
draws. Counters are reported and a failure stays visible: over a run,
`attempted / succeeded / skipped / failed` read **359 / 359 / 0 / 0**.

**Honest limitations.**

- **The position readout during playback is throttled, not frame-accurate.** It
  polls at 100 ms and `Player.currentPosition` steps by ~51 ms, so the label can
  trail the picture by ~150 ms. That is the readout, not the picture — this is
  the same stable-API limit M2 recorded, and the pixels remain the arbiter.
- **The once-observed cross-window freeze did not reproduce** over 100 dedicated
  cycles (above). Counters were kept so a recurrence is diagnosable.
- **Photo clips do not play** — by explicit policy, with the blocker documented
  and the refusal device-verified. This is the one capability M3 does not
  deliver, and it is reported rather than hidden.
- **Per-clip speed is applied on window transition**, because ExoPlayer's speed
  belongs to the player rather than the item. It composes with the user's
  preview rate instead of overwriting it.
- Photos are not yet drawn — `playlistOf` skips them while preserving their
  timeline span, so the arithmetic is ready and the compositing is not.

### V1. Video timeline core — complete

**Capabilities.** A headless video project: clips in sequence with trim, split,
reorder and speed; timed overlays; audio items with gain and fades; undo/redo;
validation; and JSON serialization with a migration path. Nothing plays or draws
yet — that is V2.

**Implementation.** `@pictor-sdk/video-core` is pure TypeScript with **no dependencies
and no peer dependencies at all** — not even `@pictor-sdk/core`. Two document models
stay separate so a video project does not drag in the image editor and neither
package's schema sits on the other's release schedule. It runs and is fully
tested in plain Node.

**Key decisions.**

- **Time is integer microseconds.** Frame boundaries are exact at 24, 25, 30, 50
  and 60 fps, a 12-hour timeline stays well inside `Number.MAX_SAFE_INTEGER`, and
  no accumulated float error can drift a clip off a seam. Spatial values stay
  normalized `0..1`, as everywhere else in Pictor.
- **The same closed-command discipline as the image editor.** One `VideoCommand`
  union, one total pure `reduceVideo`, and history over whole projects. A command
  that changes nothing returns the *same project reference*, which is how history
  distinguishes a real edit from a no-op — the identity comparison the image
  editor's batching also relies on.
- **Runtime contracts are declared, never implemented.** `VideoDecoder`,
  `PlaybackClock` and `VideoExporter` are interfaces in `contracts.ts`. Decoding
  and encoding need native code, so they belong to separately installed adapter
  packages; `video-core`, and the planned `video-skia` and `video-ui`, stay
  zero-native. This is what keeps the "one time-aware composition path" decision
  in the core rather than in whichever adapter a host happens to install.
- **Half-open clip boundaries** (`[start, end)`), with the timeline's final
  instant as the single exception so seeking to the end shows the last frame
  rather than nothing. Without the exception, two adjacent clips would both
  answer — or neither would — at their seam.

**Hardening.** Review found five contract gaps, each of which came down to the
same thing: a property the code *happened* to have on the paths that had been
tried, described in a doc comment as though it were guaranteed. Each is now
enforced and pinned by a regression test written before the fix.

| Gap | Fix |
| --- | --- |
| The reducer could build invalid projects — `overlay/patch` merged whatever it was handed, `project/patch` accepted `fps: 0`, adds accepted duplicate ids, and replacing a trimmed clip with a shorter source produced a zero-duration clip | Branches clamp or reject what they can name, and a `guard` post-condition rejects any result that turns a valid project invalid. Enforced at one place rather than remembered at eighteen |
| "Plain JSON by construction" was only a comment; `MediaSource`, overlay `data` and `meta` were `unknown`, so `JSON.stringify` could throw on a `BigInt` or silently drop a function-valued key | Those fields are `JsonValue`. A native handle is not a source: the contract is a serializable **descriptor**, and a host keeps its handles in a side table keyed by it. `serializeVideo` refuses rather than losing data |
| Seeking to the final instant returned exactly `sourceOut`, an exclusive bound — asking a decoder for a frame the trim excludes | Resolves to `sourceOut - 1`, the last instant genuinely inside the window. `VideoDecoder` promises the nearest decodable frame *at or before* the request, so this lands on the true final frame with no frame rate involved |
| Same-value patches allocated, so history recorded edits that changed nothing | Sameness is compared **structurally**. A composer rebuilding an equal `{ text, style }` payload each keystroke is not an edit |
| `projectDuration` let music outlast the clips, so attaching a three-minute song to a ten-second cut added two minutes fifty of black | Duration is an explicit `DurationPolicy`. The default `'sequence'` makes the picture authoritative, as a Reels composer does; `'extend'` is opt-in for outlasting voice-over |

Validation was widened at the same time: normalized-coordinate bounds, metadata
duration/fps/size, audio trimmed past its source, fades longer together than
their sound, schema version, background shape, and a timeline that overflows
**in aggregate** — which no per-item check can see.

A second review pass found three more, fixed in the same way:

| Gap | Fix |
| --- | --- |
| `checkJson` allowed `undefined` because it also served optional fields, so a clip with no `source` and an overlay with no `data` passed validation | Split into required and optional. `undefined` is not "no value" — it is a key `JSON.stringify` deletes, so a required field holding it round-trips into a field that is gone. `null` remains valid, because it round-trips and a host may mean it |
| Stepping back a *nominal* frame skipped a real one whenever the trim did not fall on a frame boundary, and had nothing to step by on a variable-frame-rate source | `sourceOut - 1`, per the decoder contract. Pinned by an unaligned-trim case: frames at 0/33.3/66.6 ms trimmed at 80 ms previously asked for 46.7 ms and landed on 33.3 ms, skipping the valid 66.6 ms frame |
| The duration-policy change altered how an existing document reads, which CLAUDE.md says requires a schema bump | `VIDEO_SCHEMA_VERSION` is 2, and a shipped `VIDEO_MIGRATIONS` writes `durationPolicy: 'extend'` into v1 documents — the behaviour they were authored under. New projects still default to `'sequence'`. `deserializeVideo` runs the built-ins ahead of any a host supplies |

A third pass found the one that mattered most, because it defeated the boundary
itself: **`validateProject` could throw.** A document with `clips: [null]` — an
ordinary result of hand-editing or a truncated write — reached a validator typed
`(clip: VideoClip)` that read `clip.id` immediately, so a `TypeError` escaped
through the function whose whole job is turning bad documents into findings.
`deserializeVideo` leaked it, and because the reducer's post-condition calls
`isValidProject`, a malformed `clip/add` took the reducer down too.

Every nested validator now takes `unknown` and passes through one structural
gate before reading a field. Types describe what *should* arrive; they are not a
check on what does. Two totality holes were found alongside it: the aggregate
duration check read fields off items already known to be nonsense, and
`isJsonValue` recursed without bound, so a legal-but-deep JSON payload overflowed
the stack — now capped at `MAX_JSON_DEPTH`.

Covered by a hostile-input matrix — fourteen malformed shapes against clips,
overlays, audio, metadata, transforms, backgrounds and the project envelope — plus
a seeded generator over 400 documents, asserting only that validation never
throws and that every one is refused.

**Verified.** 301 tests in plain Node, and the workspace invariant suite now
enforces for `video-core` what it already enforced for `core`: no React Native or
Skia import, no `@pictor-sdk/*` import at all, no runtime or peer dependencies, and a
command set that is closed in both directions — every declared command handled,
and no command handled that is not declared. Each of those was confirmed by
deliberately breaking it and watching the suite fail.

The example app's **Headless Video** screen builds two sequential clips, a timed
text overlay and an audio item from public APIs alone, then scrubs the playhead
and reads back the layout, the active items and the serialized size. It imports
`@pictor-sdk/video-core` and nothing else — asserted in the invariant suite, because
the day that screen needs a renderer to say where a clip lands is the day the
model has stopped being headless.

**Not done, deliberately.** No playback, no decoding, no export, no timeline UI,
no Skia composition. `MediaSource` is opaque to the timeline, which never opens
it. The demo screen's clips are synthetic descriptors for that reason.

**A judgement call worth knowing about.** Normalized coordinates are bounded at
±3 rather than a strict `0..1`, because an item dragged half off the edge is a
normal composition and the bound exists to catch the mistake that actually
happens — storing pixels where normalized units belong.

### M4. Reels-style editor UI v1 — in progress

**Capabilities.** `@pictor-sdk/video-ui` now carries a whole editor rather than a
strip of clips: a full-screen shell whose every region is a slot, a preview stage,
a centred timeline that scrolls under a stationary playhead, scrub and trim
gestures, a reorder modal and a speed band. The example app's **Reels Editor**
screen composes them into the product, and the **Timeline Editor (dev)** screen
stays as diagnostic scaffolding with its counters and fixtures.

**What the example is allowed to do.** Pick media, choose a theme, and fill slots.
It contains no timeline arithmetic, no gesture state, no history batching and no
speed mapping — if any of those had to live in a host, the library would be
incomplete. The one native line it writes publishes the presentation surface.

**Key decisions.**

- **The playhead advances on the UI thread.** A player's position can only be
  read, and reading it is a JSI call from the JS thread, so it arrives about ten
  times a second. Feeding that into React re-rendered the whole editor at 10 Hz
  to move a line; feeding it straight into a shared value made the line advance
  in visible steps. `useAnimatedPlayhead` takes each sample as an *anchor* — a
  position, when it was read, and the rate in force — and the UI thread advances
  from it every frame, re-anchoring on the next sample. It refuses to advance
  more than 150 ms past its anchor, so a stalled JS thread freezes the playhead
  rather than inventing playback that did not happen.
- **`useMedia3Playback` renders only on a change of meaning.** It used to replace
  its state object on every poll, which guaranteed a render ten times a second.
  Now `playing`, `ready`, dimensions, window index and the error fields decide
  whether React hears about it; the position is read separately through
  `positionUs()`, which renders nothing.
- **Effective speed is composed in one place.** Clip speed and preview rate
  multiply, and the player's range is finite — a 5× clip previewed at 2× is 10×.
  `composeRate` in `@pictor-sdk/video-core` clamps the product and *reports* that it
  clamped; the Kotlin adapter clamps to the same constants and counts each time
  it has to. The rail offers only the rates that compose within range, because a
  button that is accepted and quietly does something else is how a playback clock
  and a timeline end up disagreeing. `rateConstrained` should stay zero.
- **Accessibility without moving anything.** Labels, roles and selected state on
  every control, and 44 dp minimum targets built from padding and `hitSlop` — the
  target grew, the measured geometry did not.

**Not done.** Text, stickers, audio tools, Crop and publishing are out of scope
for this milestone. Two reference states remain unmeasured (Crop, and the
keyboard reflow), as does the rail-swap animation timing.

**Build settings come from config plugins, not from hand edits.** Installing
`@pictor-sdk/video-android` raises a host's `minSdkVersion` to 29, and the package
now says so itself through an `app.plugin.js` that a prebuild applies. It had
been a hand edit to `android/gradle.properties` — a generated, git-ignored file —
which worked until the next `expo prebuild --clean` removed it, and the build
then failed in the Android Gradle Plugin rather than anywhere that named this
package. The plugin **raises and never lowers**: a host already targeting 31 has
a reason for it, and resetting that to 29 would widen its support matrix without
asking.

The adapter's plugin touches no manifest. It needs no permission — it opens
whatever URI the host hands it — and adding one would give every consumer a
grant most of them do not want. `<profileable android:shell="true"/>`, which
lets Perfetto attach to a *release* build, is not required at runtime and lets
any shell user profile the process, so it lives in the example's own plugin and
cannot arrive with the adapter.

Both are pinned by tests over the pure transform, and by a gate that reads the
generated project when there is one. That split matters: the plugin unit tests
pass for a plugin that is correct but unresolvable, which is exactly what
happened — `require('expo/config-plugins')` does not resolve from inside a pnpm
workspace package, so `@expo/config-plugins` is required directly and declared
as an optional peer.

**The host boundary owns acquisition.** No `@pictor-sdk/*` package may depend on a
picker, so `apps/example/src/media/pickVideos.ts` is where a platform asset
becomes `{ kind: 'uri', uri }` plus metadata, for both editor screens. Every way
a pick can end is a value — picked, cancelled, busy, unavailable, failed, stale —
rather than an exception, because the previous `void pick()` discarded the
promise: a rejection there is an unhandled rejection with no clip, no message
and no log, which would present as a button that does nothing. A press awaits
and routes,
one picker runs at a time, and a result that lands after the screen unmounts is
dropped instead of dispatched. Fifteen tests pin those orderings, and they run
in `pnpm verify`.

**A class of failure was closed, not a specific one diagnosed.** The discarded
promise is a real defect, visible by reading the code, and it is fixed. But no
original rejection was ever captured — the picker was not observed failing
before the rewrite, and has not been observed failing since — so whether that
path was ever taken is unknown, and it is equally possible nothing rejected and
the reported fault lay elsewhere. What is now certain is that a failure would be
visible, which is the part that was missing and the reason no diagnosis was
possible.

The example requests **no media permissions at all**: `expo-image-picker` uses
Android's system photo picker, which needs none, so `READ_MEDIA_IMAGES`,
`READ_MEDIA_VIDEO` and both `*_EXTERNAL_STORAGE` grants are blocked in
`app.json`. Verified on a clean install — the requested-permission list contains
no media entry, and both picker buttons still open
`com.google.android.photopicker`.

**Verified on the device with two picker-selected videos:** visible playback,
`surf hook1 live1 att1`, `win 0/2`, one backing state across both runtimes,
matching controller and pending identities, latch attempts equal to successes and
frames advancing. Seam mapping is pinned to the measured case — global 7619 ms
against a 6998 ms first span resolves to window 1 at 621 ms.

**Five defects were found by instrumenting rather than by reasoning**, and each
is worth recording because the same shape recurs:

| Symptom | Cause |
| --- | --- |
| Two clips on the timeline, player holding nothing | `runOnUI` schedules; the host reported readiness beside the call rather than inside the worklet |
| Editor stuck at generation 0 | `create` needs Skia's GL context current, which is untrue until a canvas has drawn; a one-shot create has no second chance |
| Hook and adapter two generations apart | `installVideoSurface` built a new host object per call, and the hook called it twice |
| Preview black with every producer counter healthy | `onFrameAvailable` is an edge, and the consumer was disarmed when it fired |
| Every handle touch classified as a scrub | `Gesture.Race` finalises losers, and pinch's finalize cleared the arena between pan's `onBegin` and `onStart` |

The last is the one to remember: every counter stayed self-consistent throughout,
and `try + idle == disp` held perfectly while nothing worked. A tally cannot
detect two parties that disagree — only identity can, which is why the diagnostics
carry object addresses and publication sequences rather than only coordinates.

### M4.1 Core editor stabilization — complete

The first real-finger gate failed, and the failure is recorded here because the
first diagnosis of it was wrong.

**Corrected finding: pinch did not modify the playback rate.** The recording
shows `rate 1.0` in every frame up to the moment the app left the foreground.
What actually happened is that a two-finger gesture near the bottom of the screen
was taken by Android as a system navigation gesture, the app was backgrounded to
the launcher, and the editor's document did not survive coming back. `rate 10.0`
appears only *after* that, with an empty playlist.

The initial report attributed the rate change to the pinch on the strength of two
observations taken a minute apart, without checking what lay between them. The
static trace says otherwise — `applyZoom → onZoom → setPxPerSecond(clampZoom)`
touches nothing but the timeline scale — and so does the recording. A plausible
story assembled from endpoints is not a diagnosis.

Two genuine defects remain from that run:

- **The document is lost on process or activity recreation.** `VideoProvider`
  lived inside the editor screen, so anything that unmounted it discarded the
  project. Hoisting above navigation fixes a remount; it does not fix Android
  recreating the process, which needs explicit persistence.
- **A cleared playlist leaves the effective rate at the clamp ceiling.** Rate
  should return to 1.0 when there are no windows; selecting `MAX_RATE` from a
  stale window-speed array is the failure mode to close.

`inv BROKEN: ticks unaccounted` also appeared, and is most likely the diagnostic
rather than the code: three counters read as three separate values, with a tick
landing between them. It is being replaced with one atomic snapshot — and a test
that a genuinely missing accounting branch still reports broken, so the fix
cannot silence the check it was meant to sharpen.

**The endurance measurement passed.** Three consecutive replays of the same
32.000s A/B/A/B timeline, without recreating the player, surface, texture,
playlist or process between them — the point being to isolate *reuse* from
reallocation. Reloading between runs would have measured setup cost three times
and said nothing about whether anything accumulates.

Memory, absolute, in KB, sampled at the same lifecycle point before each run and
after a fixed settle at ENDED:

| Sample | Native | Graphics | EGL | GL | Total PSS |
| --- | --- | --- | --- | --- | --- |
| before run 1 | 60 228 | 83 236 | — | — | 257 669 |
| after run 1 | 73 728 | 117 036 | 94 584 | 22 452 | 316 468 |
| before run 2 | 72 612 | 117 036 | 94 584 | 22 452 | 313 051 |
| after run 2 | 73 736 | 117 036 | 94 584 | 22 452 | 307 848 |
| before run 3 | 73 720 | 117 036 | 94 584 | 22 452 | 304 279 |
| after run 3 | 71 088 | 117 036 | 94 584 | 22 452 | 297 774 |

The EGL and GL columns for the first sample are absent rather than zero: the
sampler's column offset was wrong for that one reading and was corrected
afterwards. Back-filling a plausible number there would make the series look
tidier than it was measured.

**First-use allocation, then a bounded plateau with reclaim.** Graphics, EGL and
GL are byte-identical across every sample from the first run onward — one
surface, one external texture, reused, which is the claim the persistent-texture
design makes. The +33.8 MB between the first two samples is allocation on first
use, not accumulation; it never recurs. Native oscillates in a 71–74 MB band and
ends *below* where run 1 left it, and total PSS declines monotonically after run
1. That is a sawtooth around a ceiling, which is what acceptance asked for — not
zero change.

Per run: 2717 / 2681 / 2704 frames at 0.63% / 0.22% / 0.18% jank, p50 5 ms and
p99 13 / 11 / 12 ms; `latch == used == avail` exactly, with `offer − avail` equal
to the frames in flight at sample time; zero orphan, skip, fail and miss; zero
source and fatal errors; `ctrl` and `pend` addresses, `backing MATCH`, `hook1
live1 att1` and `fac1 seq1` unchanged throughout. Jank *improved* across the
three runs.

Each replay crosses **four window transitions: three content seams (A|B, B|A,
A|B) plus one replay-from-end transition** when the playhead wraps from the end
of the timeline back to the start. The seam counter therefore advances by four
per replay — 5 → 9 → 13 — and the wrap is not a content seam. Reading the
counter as three-per-run and calling the remainder a seam would have hidden the
one transition that is structurally different from the others.

**React renders were measured directly, not inferred.** A counter incremented in
the component body, sampled once a second: **4.9 renders/s** over 962 renders,
against 16 098 UI-thread display ticks in the same window. The playhead is
animated entirely on the UI thread; React re-renders only on semantic state,
plus the 4 Hz diagnostics timer that this build adds. With diagnostics off it is
about one per second. Deriving this from display ticks would have proven nothing
— that number is high precisely because the UI thread is doing the work.

**Reorder dragged the wrong way, and it was never an input artefact.** On the
release build, dragging the unique 17.949 s card four slot-pitches *left* moved
it one slot *right*. The cause was in the source, not the injection:

```js
session.moveTo(slotFor(event.nativeEvent.locationX - cardWidth / 2, index))
```

Both operands move while being used as references. `locationX` is measured
inside the card the drag is reordering, so the origin travels with the thing
being measured; `index` is that card's live index, which the same reorder
changes, so each move's result becomes the next move's input. A real finger
meets identical logic.

This is the timeline's `canonicalViewportX` bug in another costume — there
`event.x` read 0 for every touch, here the origin drifted — and the fix is the
same shape: a row origin measured once, a canonical x derived from `pageX`, and
an anchor (clip id, start index, grab offset) captured once at pick-up. The
first device attempt also proved a bad test: it dragged a 10.000 s card between
two other 10.000 s cards, where landing on slot 1 and slot 2 look identical, so
every assertion afterwards is decorative. Distinct durations and exact indices
are now the rule.

**Fixing the direction exposed a second defect the unit tests could not see.**
With the geometry correct, every drag still advanced exactly *one* slot — two
pitches and three pitches both produced one. Direction right, distance ignored,
which reads like a sensitivity problem and is not one. `Pressable` ends a press
as soon as the finger leaves its press rect, so `onPressOut` fired mid-drag, the
drag committed, and every later move arrived with no anchor to belong to. A
press lifecycle is the wrong shape for a drag.

The row owns the whole gesture now — start, move, end and cancel — and works out
which card was picked up from the same geometry (`cardUnderRowX`). The cards are
plain views. Only the device could find this: a controller that never receives
the moves is indistinguishable, from inside, from one that handles them
perfectly, and all 43 unit tests passed through both device rounds. It is the
same lesson as `try + idle == disp` — self-consistency proves nothing about
whether the other party is still talking to you.

The paint flag was a third, quieter defect: `dragging.current` was a ref, so
the dragged card's border never repainted at all. It is state now, changed
exactly twice per drag — a count the tests assert, because "does not re-render
per move" is otherwise a claim nobody checks.

Verified on device with the unique 17.949 s card: two slots left, then three
slots right, exact orders both times; Done committed; one Undo reversed a whole
three-slot drag; one Redo reapplied it. Zero crashes, zero source errors.

**Three gates remain open, and they are open because nobody has run them.**
Not "probably fine" — unrun. They are recorded here rather than waved through
because a milestone closed on unrun gates is a milestone that lies.

| Gate | Why it cannot be automated here | What is known without it |
| --- | --- | --- |
| Pinch direction | Multitouch needs `sendevent` on `/dev/input/event4`; SELinux denies `u:r:shell:s0` and `adbd cannot run as root in production builds`. `input swipe` is single-pointer. There is no synthetic two-finger gesture on this device | Playhead-stays-centred and no-path-to-playback-rate are both unit-tested. Direction is correct only *by construction* — Gesture Handler's pinch `scale` > 1 on spread, and `pinchBase * event.scale` raises px/s. Nothing asserts it |
| Audio pitch quality | Requires ears | `PlaybackParameters(effective)` sets pitch to 1.0 while changing speed, so Media3's Sonic stretcher preserves pitch by construction. Construction cannot promise the absence of artefacts, which is the actual question |
| Subjective smoothness | Requires a person | Playback across a seam 0.08% jank p99 10 ms; scrub 0.00% p99 8 ms; trim 0.00% p99 10 ms, against a 16.7 ms budget. A percentile is not an impression |

Pinch direction is the weakest of the three: it is the one failure mode with no
test behind it at all.


### M4.2 Instagram visual fidelity — complete

**Reorder cards carry their own frame now.** Six flat rectangles with correct
geometry are six interchangeable objects; the duration was the only thing
telling them apart, and two clips of the same length were indistinguishable.
Each card shows the clip's *trimmed in-point*, so a clip trimmed past a black
leader shows what it will play.

Two details the device settled rather than the design. `overflow: hidden` is
required or the thumbnail paints square corners over the 8 dp radius — and
adding it clipped the remove badge into a quarter-circle, which revealed the
badge offset had been wrong all along: the reference places the card at 144,632
and the badge at 148,637, so it sits *inside* by 4 × 5 dp rather than hanging
off the corner. A wrong number that nothing was clipping against looked fine.

**The shell geometry already matched, and the match was not the interesting
part.** Every measured value, computed by `editorLayout` on the reference
viewport:

| Element | measured dp | Pictor dp | diff |
| --- | --- | --- | --- |
| Preview x / y / w / h | 67 / 52 / 277 / 492 | 67.1 / 52 / 276.8 / 492 | +0.1 / 0 / −0.2 / 0 |
| Preview centre x | 205.5 | 205.5 | 0 |
| Transport y, h | 544, 56 | 544, 56 | 0 |
| Ruler y, h, w | 600, 32, 411 | 600, 32, 411 | 0 |
| Track y, h | 642, 54 | 642, 54 | 0 |
| Utility rows y | 699, 739 | 699, 739 | 0 |
| Rail y | 820 | 820 | 0 |
| Top bar y, h | 52, 44 | 52, 44 | 0 |
| Playhead centre | 205.3 | 205.5 | +0.2 |
| Card w / h / gap / badge | 56 / 99 / 14 / 24 | 56 / 99 / 14 / 24 | 0 |

The three sub-dp deltas are the *measurement* being coarser than the code:
492 × 9/16 = 276.75 against a document that rounded to 277, and a playhead
centre found by locating the brightest pixel column, which quantises to ±0.2 dp.

**What the numbers could not see.** A geometry-only comparison scores this as a
perfect match. The screenshot does not, because several elements are *absent*
rather than misplaced — `VideoEditorShell` has the slots and `editorLayout`
reserves their space at exactly the right offsets, and the example screen passes
nothing into them:

| Reference element | Measured | State when found | State now |
| --- | --- | --- | --- |
| Timebar ruler with tick labels | 0,600 · 411 × 32 | Space reserved, nothing rendered | Built, scrolling with the track |
| `Add audio` row | 153,699 · 36 tall | Space reserved, nothing rendered | Built, disabled with a reason |
| `Add text` row | 153,739 · 36 tall | Space reserved, nothing rendered | Built, disabled with a reason |
| Add media `+` | 363,645 · 48 × 48 | Absent | Built, at 363.4 dp |
| Tool rail icons | 58 × 28, 70 dp pitch | Rail present, squares empty | Sixteen Pictor glyphs; three distinct rate dials |
| Time readout | `0:02 / 0:07` | Duration only, no position | Position / duration, centred on the row |
| Top bar | Close 16,60 · Next 351,60 | Three controls, different arrangement | Close and Next, Next disabled with a reason |

That table was the work-list, and it is kept in both states because "all
measurements match" was true of the left-hand column and would have been a
misleading way to close it. Every row is now built; the audit below records what
remains.

#### The six-state audit

Six states, compared against the measurement document on a Pixel 7. Every
populated state used **two synthetic fixture clips** (10 s and 6 s, flat colour)
inside a throwaway session that mounts its own `VideoProvider`, so nothing in the
comparison touches a real project or a real photo.

| State | What it showed |
| --- | --- |
| Empty | `0:00.000 / 0:00.000`, no ticks, both utility rows disabled, Next disabled |
| Global | Two clips, ruler at `0s / 2s / 4s`, `0:16.000`, global rail |
| Selected | 2 dp surround, duration badge, trim handles outside the time-domain rect, clip rail |
| Trim | Readout collapses to a single accented live duration; commits as one Undo entry |
| Speed | Detented slider, `1.0×`, cancel and confirm; rail covered rather than rearranged |
| Reorder | Cards carrying their own poster frame, remove badges, durations, `Done` |

The trim state is the one worth writing down. Dragging the in-point from 10.000
to 8.662 moved the clip's badge, the readout and the project duration
(`0:16.000` → `0:14.662`) together, produced exactly one Undo entry, and **left
the playhead where it was** — the failure mode here is a playhead that jumps
because the seek and the edit disagree about whose coordinate system is
authoritative, and it does not.

**Remaining differences, classified.** None of these is a defect:

*Intentional Pictor identity.* The ruler draws labelled major ticks with minor
ticks between rather than the reference's continuous hairline scale — same
transform, different mark. The three rate dials are Pictor-drawn at −52° / 0° /
+52°; the reference's artwork is deliberately not traced. The reorder sheet's
chrome (centred prompt, white `Done` pill) is ours.

*Unsupported functionality, shown as disabled with a reason rather than hidden.*
Add audio, Add text, the Audio and Text rail entries, and Next. They are drawn
because their absence changes the shape of the rail and the stack, and an editor
that grows two rows later looks like a different product. Crop, stickers and
publishing are absent entirely — out of scope, not deferred UI.

**Gates.**

| Gate | Result |
| --- | --- |
| Screen-space geometry, empty and populated | Every element within **0.6 dp** of measured; the 23.6 dp displacement is gone |
| Clipping | 0 violations — no off-screen, zero-size, or button-overflowing text in either state |
| Scrub | p50 6 / p90 7 / p95 8 / **p99 11 ms**, 0 janky frames, 0 missed vsync |
| Playback | 1087 frames, 2 janky (0.18%), p50 8 / p95 11 / **p99 13 ms**, 0 missed vsync |
| Crash / source error | No `FATAL`, no `AndroidRuntime`, no JS error across the whole session |
| Tree clean | `pnpm verify` green; `git diff --check` clean |

The scrub p99 of 11 ms against a pre-ruler baseline of 8 ms is the **ruler cost**,
still inside the ±4 ms recorded when the windowing fix landed.

**The human gates are closed.** Confirmed at the device by the user, after the
trim work below:

- both trim handles work
- left-edge frames visibly track the trim
- trim feels smooth enough
- timeline pinch works
- overall editor feel is smooth enough
- 0.5× and 2× audio retain acceptable pitch and quality

Two things are **not** claimed, because they were not reported: seam pops were
not judged, and whole-file A/V synchronisation was not watched end to end. The
objective results for both stand as recorded in the V3.5 sections — a de-click
ramp measured to bound the seam step, and a marker burst aligned to 0 ms against
a −5 ms source control — but neither has a listener's verdict behind it.

M4.3, the timeline's missing accessibility nodes, is unaffected by this and
stays open as its own milestone.

**Trim: passed, mechanically and by hand.** A drag no longer
edits the project on every movement — 103 store commands and 672 React renders
for one 1.2 s drag became **one command**, with the clip body, handles and live
length painting from a draft on the UI runtime. Measured on the device: endpoint
arithmetic exact through `translation / pxPerSecond × speed` in all four
edge-and-direction cases, the classified edge stable through five reversals
inside one gesture, the minimum clamp holding at 1 ms with **zero** dispatches
when a drag pushes past it, one Undo restoring `0:34.958` exactly, and an
isolated drag at **p99 13 ms with no janky frames and no missed vsync**.

**Tactile smoothness is now confirmed**, along with the left edge showing which
frames a drag is removing — the defect that made the first finger test
inconclusive. Device Redo was subsequently exercised in the isolated session
(`0:15.253` ↔ `0:14.596`, reproduced exactly).

The populated gates ran read-only against the real six-clip project, because the
fixture button is compiled out of non-diagnostic builds. Nothing was mutated:
duration stayed `0:58.395`, Undo stayed disabled throughout, and only the
playhead moved. Playback liveness was confirmed by the playhead advancing 11.8 s
over a 12 s window rather than by the frame counter alone — a healthy percentile
and a pipeline that never ran look identical.

**One gate did not pass, and it is not a fidelity defect.** The accessibility
tree exposes every button correctly — name, `Button` role, and accurate
`enabled` state on all fourteen controls — but **the clips themselves have no
accessibility node at all.** In the track band there are three unlabelled
full-width `ViewGroup`s, the playhead, and `Add media`; a screen reader can reach
Play, Undo, Redo, the utility rows and the rail, and cannot select, trim, reorder
or delete a clip. The timeline is drawn, not composed from labelled views, so
this was never going to show up in a screenshot comparison or in a geometry
assertion — both of which pass.

That is a real defect and it is recorded here unfixed. It belongs to
accessibility rather than to M4.2's visual-fidelity scope, so it does not reopen
this milestone, and it is not being closed quietly either — it is **M4.3**, its
own milestone, kept out of V3 so that export work cannot quietly absorb an
unrelated UI defect. M4.3 covers accessible clip nodes carrying index, duration
and selected state; select, delete, reorder and trim reachable without a touch
gesture; focus order matching timeline order; focus preserved across trim,
reorder and delete; 44 dp targets with meaningful hints; and verification with a
screen reader on a device.

Two smaller things the gates could not see. `uiautomator dump` returns `ERROR:
could not get idle state` on a diagnostics build, because the 4 Hz overlay timer
means the app is never idle — every structural gate above had to run on the
diagnostics-off APK, hash-verified byte-for-byte against the artifact on the host
before any of it was read. And the 32 dp Undo and Redo controls report 32 dp
bounds to the accessibility tree; their `hitSlop` brings the real target to
44 dp, but nothing in the dump can see that, so it is asserted in unit tests
instead.

#### A diagnosis that did not survive its own experiment

`:app:assembleRelease` stalled three times, always inside a
`lintVitalAnalyzeRelease` task, with the daemon at **0.5% CPU**. That was called
garbage-collection thrash — a JVM collecting rather than working — and the heap
was raised from 2 GB to 4 GB, after which the build completed. The reasoning
looked sound and the fix appeared to work.

It was wrong. Controlled: same arm64 inputs, same parallelism, all ten
`lintVitalAnalyzeRelease` tasks, `--rerun-tasks --no-build-cache --no-daemon`,
heap the only variable.

| | 2 GB | 4 GB |
| --- | --- | --- |
| Outcome | BUILD SUCCESSFUL | BUILD SUCCESSFUL |
| Elapsed | 148 s | 128 s |
| **Full GCs** | **0** | **0** |
| Young GCs | 180 (2.9 s) | 142 (3.2 s) |
| Old-gen peak | 85% | 77% |
| CPU | 97–541% | 13–384% |

**Zero full collections in either arm.** 2 GB is not short of memory, it is
about 16% slower.

So the stall is **unreproduced**, and its cause is **unknown**. 0.5% CPU is
consistent with garbage collection, with blocking on a lock, with blocking on
I/O, and with waiting on a child process that is gone; the experiment rules out
the first and distinguishes none of the rest. A separate stall in
`configureCMakeRelWithDebInfo[x86]` showed the same low-CPU signature with no
`cmake` or `ninja` process alive — **a second unresolved observation, not
corroboration.** Whether the two share a cause is not established. "A lost child
or a lock" is a hypothesis nobody has tested, and it is written down here as a
starting point for whoever looks next, not as a finding.

The heap change that came out of the wrong diagnosis has been **reverted**:
nothing enforces a heap size. Contributors with memory to spare may find
`org.gradle.jvmargs=-Xmx4096m -XX:MaxMetaspaceSize=1024m` in a local
`android/gradle.properties` worth about 16% on a release build — optional local
tuning, measured once, on one machine, and not a project requirement.

Two things to keep from this:

- **One metric picked the explanation that matched the fix already applied.**
  The 4 GB build succeeding was treated as confirmation; it was a warm cache and
  a different task graph.
- **The probe sampled the wrong process.** `pgrep -f pictor.lintprobe=g2`
  matched the Gradle *launcher* (`-Xmx64m`), because the marker appears verbatim
  in its command line as an argument to `-Dorg.gradle.jvmargs`. For half a minute
  the readings came from a 64 MB process whose `YGC` sat at 2 while the build
  visibly progressed. Only that standing-still counter gave it away — and the
  same mistake made the experiment's own five-minute watchdog target the
  launcher, so it would never have stopped the build it was guarding.

### V3 Video export — specification, and V3.1 complete

The architecture is in `docs/research/video-export.md`. The finding that shapes
it: **video had no time-aware composition function at all.** Preview drew
whatever texture ExoPlayer's playlist was producing and never read the project,
so invariant 1 held only because there was one consumer. Media3's playlist owned
the sequence, the trims, the speeds and the seams; Skia only presented the
result. An exporter written against that would have had nothing to share, and
would have become a second renderer agreeing with the first on the easy cases.

So V3.1 is not an encoder. It extracts the composition and routes preview
through it, and it ships before any Transformer code exists.

#### The signature is the deliverable

```ts
function composeVideoFrame(canvas: SkCanvas, request: VideoFrameRequest): void
```

The first draft of this took an Android `Surface` and a
`mode: 'preview' | 'export'`. Both were wrong. A `Surface` makes a
cross-platform composition Android-only and pushes a platform detail through
every caller. A `mode` is worse: it is a branch that changes pixels, inside the
one function whose entire purpose is that there is nothing to diverge. **The
target differs; the drawing does not.** Output scale is a width and a height — a
value, not a branch. Preview records into a picture's canvas via
`useComposedVideoFrame`; an exporter will draw into an encoder-backed one.

The module imports no runtime value from Skia — only types — so the composition
rules are under `vitest` in plain Node rather than only under a device, and it
carries no cross-package worklet import.

#### Parity, measured rather than asserted

Same project, same restored playhead (`0:46.417 / 0:58.395`), preview region
727 × 1291 px, before and after, on hash-verified release APKs:

| | value |
| --- | --- |
| RGB channel samples compared | 2,815,671 |
| channels differing | 1,128 (**0.0401%**) |
| **max channel delta** | **1** |
| mean absolute delta | 0.000401 |

Every difference is one least-significant bit, and 800 of the 893 differing
pixels sit on a local gradient, scattered across 328 rows and 394 columns. That
is interpolation rounding, not geometry: a half-pixel shift would put large
deltas along high-contrast edges, and there are none. The cause is that
`applyTransformList` accumulates the matrix through successive canvas calls
where RNSkia's `processTransform` builds the product in JS doubles and concats
once — the same matrix, rounded once differently.

**Timing is not quite parity, and the tail is where it shows.** Four matched
scrub runs per build, same gesture, same device:

| percentile | before | after |
| --- | --- | --- |
| p50 | 6, 7, 7, 7 | 6, 7, 7, 7 |
| p90 | 8, 8, 8, 8 | 7, 8, 8, 8 |
| p95 | 9, 9, 9, 9 | 8, 9, 9, 9 |
| **p99** | **11, 12, 12, 12** | **13, 13, 15, 12** |
| missed vsync | 0, 0, 0, 0 | 0, 0, 0, 0 |

Median, p90 and p95 are unchanged and p99 looked about 2 ms worse. Playback:
1080 frames against a baseline 1087 over a comparable window, no missed vsync,
no crash and no worklet-link failure.

**That 2 ms was a measurement artefact, and the correction is the interesting
part.** The two builds above were measured in sequence — four runs of one, then
four of the other — so every difference between them is confounded with
whatever drifted in between. Re-measured **interleaved**, alternating builds run
by run, the declarative build and V3.1 are the same to within noise. The table
is kept because it is what a plausible, carefully-repeated, still-wrong
measurement looks like: repeating a run four times controls for variance within
a build and does nothing at all about drift between them.

#### Profiling the recording path

The suspected cost was still worth removing, so it was profiled rather than
argued about.

`<Picture>` is the only way to put an imperative composition on screen —
RNSkia 2.2.12 has no per-frame draw callback — so the question was not whether
to record but how often. Two facts from the pinned source decided it:

- **`SkPictureRecorder` is reusable.** One is now created for the lifetime of
  the preview instead of one per frame.
- **The picture cannot be held across a latch.**
  `MakeImageFromNativeTextureUnstable` returns the same JS wrapper but installs a
  *new* inner `sk_sp<SkImage>` on every call, and a picture captures the inner
  image. Held across a latch it would draw the previous image; held across a
  surface generation it would reference a destroyed texture.

Between those, a picture is valid for exactly one latched frame — so it is
recorded once per latch and replayed for the display ticks in between. Measured
on device with counters rather than inferred:

| | value |
| --- | --- |
| display ticks | 4388 |
| **recordings** | **480** (= 478 latched frames + 2 at startup) |
| reuses | 3913 |
| recorders constructed | **1**, for the whole session |

**9.1× fewer recordings**, each one a `JsiSkCanvas` and a `JsiSkPicture` not
allocated. An idle empty preview went from ~830 recordings in 830 ticks to **2**.
Pipeline invariants held throughout: `latch 478/478`, `skip 0 fail 0 miss 0`,
`inv ok`, `backing MATCH`, two seams crossed.

**The first attempt at this was slower than what it replaced.** Reanimated's
`valueSetter` short-circuits on `mutable._value === value`, so reassigning the
same picture notifies nobody and the canvas would never redraw. `modify(undefined,
true)` forces the notification without allocating, and that is what was tried —
scrub p99 went from 11–13 ms to **21–26 ms** and missed vsync from **0 to 4–10**,
reproducibly, interleaved. `modify` writes through `mutable._value`, whose
UI-runtime setter calls `setDirty` → `dirtyFlag.setBlocking(...)`, a blocking
cross-runtime write; once per display frame that costs far more than the
allocation it saves.

The fix was to stop asking the question. On a tick where nothing has changed,
**do nothing** — the picture is the same and so is the texture it samples, so a
redraw would repaint identical pixels. The redraw rate now follows the video's
frame rate rather than the panel's.

Three builds, interleaved, four scrub runs each:

| | declarative | V3.1 | cached |
| --- | --- | --- | --- |
| p50 | 6, 6, 6, 7 | 6, 6, 7, 6 | 6, 7, 7, 6 |
| p90 | 8, 8, 8, 8 | 8, 8, 8, 8 | 8, 8, 8, 8 |
| p95 | 10, 9, 8, 9 | 10, 8, 9, 8 | 8, 9, 8, 8 |
| **p99** | 12, 12, 12, 12 | 13, 11, 12, 12 | **11, 11, 11, 10** |
| missed vsync | 0, 0, 0, 0 | 0, 0, 0, 0 | 0, 0, 0, 0 |

Playback is level too: p99 13 ms on both, 3590–3597 frames per 40 s window.

Pixels are unchanged: against V3.1 at the same restored playhead, 70 of
2,815,671 channel samples differ (0.0025%) and **max delta is 1**, with the
differences on local gradients — at the floor, not above it. Liveness was
checked separately rather than assumed, because "do not redraw" fails exactly by
looking like a still frame: two captures 2 s apart during playback differ in
96% of channels with a max delta of 183.

**Heap did not move, and that is a real finding rather than a null result.**
Matched 40 s playback windows from a cold start: native heap +11.6 MB on V3.1
against +11.5 MB cached, total PSS within noise. Per-frame native allocation
during playback is dominated by the decode path's *new `SkImage` per latched
frame*, which this change does not touch — so removing 89% of the picture
recordings is visible in object counts and invisible in resident memory. The
counters are the direct measurement here; PSS is too coarse to see it.

### V3.2a The playhead decides the scene

`timeUs` was carried but not read: V3.1 composed whatever frame it was handed.
Now `composeVideoFrame` calls **`activeAt(project, timeUs)`** and takes the
transform from the clip that returns. The caller cannot pre-select — a caller
that resolved the clip itself and passed the answer in would make preview and
export agree only as long as their two resolutions did, which is the divergence
this path exists to prevent.

#### Transform order, stated once

```
canvas  ←  user VideoTransform  ←  source orientation (OES)  ←  image
           (outer)                 (inner)
```

The source orientation is **innermost**, because it is a property of how the
decoder stored the pixels and must be undone before anything else looks at the
picture. The user transform is **outermost**: it places an already-upright clip.
Swapping them rotates the placement by the source's storage orientation, which is
invisible on an unrotated source and wrong on every rotated one. Within the user
transform: `translate(centre) · rotate · scale · translate(-half)`, so a point is
flipped and scaled, then rotated, then placed — flip-then-rotate and
rotate-then-flip differ at every angle that is not a multiple of 180°.

**The identity transform emits no matrix ops at all.** Not "close to identity" —
`T(c)·R(0)·S(1)·T(-c)` is the identity reached through four float
concatenations, and the floor for this path is a max channel delta of 1. Skipping
it makes an untransformed frame bit-exact rather than merely close, and the
device agrees: against the previous build at the same restored playhead,
**0 of 2,815,671 channel samples differ**.

#### The seam check

A decoded frame carries the **playlist window** it came from — a plain integer,
so the identity stays platform-neutral. `clipIdForWindow` resolves it through the
same rule `playlistOf` uses to decide which clips become windows, which matters
because a window index is a position among the *playable* clips: a photo between
two videos makes `project.clips[i]` and window `i` different clips, silently.

If the window's clip is not the clip `activeAt` selected, the composition draws
**nothing** and returns `mismatch`; the hook then declines to swap the picture,
so the canvas holds the last good frame rather than flashing black. The failure
this prevents is specific: clip B's transform applied to clip A's pixels, at a
seam, which is a wrong picture that looks like a right one. A decoder that cannot
report a window returns `unverified` rather than being refused — unverified is
not verified, and the outcome says which.

On device, playing two fixture clips across two seams: **`miss 2`** — two stale
frames refused — with `miss 0` for the whole time only one clip was on screen.

#### Worklets, and a lesson that was half right

`activeAt` runs on the UI runtime once per latched frame, so its whole call path
had to become worklet-callable. The repo's recorded lesson said a worklet
imported across a package boundary is not linked at all. **That is not quite
right**, and the distinction cost two device builds to find: `@pictor-sdk/video-core`
resolves from source in the app bundle, so its worklets link fine —
`activeAt` → `clipAt` appeared in the crash stack, having been called
successfully across the package boundary.

What does *not* link is subtler: a callback passed to a native array method
(`forEach`) is not workletized unless nested worklets are enabled, and
`clipAt`'s calls to `layout` and `timelineToSource` resolved to `undefined` on
the UI runtime while working everywhere else. The symptom is
`TypeError: undefined is not a function` **raised inside the caller**, with the
callee absent from the stack — because the reference, not the call, is what
failed.

So `clipAt` now states the placement walk and the source mapping inline. That is
a second expression of rules `layout` and `timelineToSource` also state, and a
second expression drifts — so `workletResolution.test.ts` holds them together
across a grid of trims, speeds and awkward numbers, checking every seam, one
microsecond either side of it, the final instant, and past the end.

#### Gates

| | base | V3.2a |
| --- | --- | --- |
| pixels, identity transform | — | **0 / 2,815,671 differ, max delta 0** |
| scrub p99 (4 interleaved runs each) | 12, 14, 12, 11 | 12, 12, 12, 10 |
| scrub missed vsync | 0, 0, 0, 0 | 0, 0, 0, 0 |
| playback p99 | 14, 13 | 13, 13 |
| playback frames / 40 s | 3583, 3587 | 3580, 3598 |

Allocation and frame delivery held: 2186 display ticks cost 385 recordings
(383 latched frames plus two at startup), `latch 383/383`, `avail 383 offer 383`,
`skip 0 fail 0 miss 0`, `inv ok`, `backing MATCH`. Paused: 944 ticks, 3
recordings.

Opacity stays at 1 and no overlay is drawn — tests assert the composition reads
neither. Clip opacity is V3.2b. No Transformer dependency.

**One thing was verified with a change that is not committed.** Seeing the
transform work needs two adjacent clips with different transforms, and a
workspace invariant forbids the example app from placing media — correctly, since
clip mutation belongs to the library, as `speedSession` does it. So the
transformed fixture was a temporary diagnostics-only patch: clip B at
`{ x: 0.35, y: 0.6, scale: 0.55, rotation: π/9, flipX: true }` via a `clip/patch`
command. It rendered scaled, rotated, mirrored and off-centre while clip A beside
it stayed full-bleed and upright. The committed tree has no such fixture, and a
library-side transform control is not part of this slice.

### V3.2b Clip opacity

Opacity comes from the **same `activeAt` result** as the transform and the frame
identity — one lookup, one clip, no chance of the three describing different
clips. It **multiplies into** any caller alpha rather than replacing it, so a
caller fading the whole composition and a clip at half opacity compound; and the
caller's paint is **copied, never mutated**, because a caller may reuse one paint
for every frame and for other drawing besides.

At an effective alpha of 1 the paint passes through untouched — `null` when the
caller gave none — so full opacity is the same draw call it was before opacity
existed. The device agrees, and this time with a **control**:

| | differing channels | max delta |
| --- | --- | --- |
| base vs base (same protocol) | **0** / 2,815,671 | 0 |
| base vs V3.2b | **0** / 2,815,671 | 0 |

The control is the point. An earlier reading of this pair said 70 channels at
delta 1, which would have been "at the floor but not bit-exact" — and it was an
artefact of the two builds reaching the playhead by *different routes*, one
scrubbing and one restoring the session. Measured through an identical arrival
path, and with the same-build control proving the protocol can return a true
zero, the answer is zero. A pixel gate without a null control cannot tell a
small real difference from its own noise.

**Zero opacity reveals the stage, not the last frame.** This is the failure mode
worth naming: the canvas keeps what it last drew, so a clip fading to nothing
would dissolve into a stale still unless something paints over it. The
composition takes a `background` and paints it whenever the source might not
cover — a fade, or a transform that leaves canvas showing — and skips it when a
fully opaque identity clip fills the output exactly, which is the same algebraic
guard the identity transform uses. On device with a clip at opacity 0:
**100% of the sampled preview region is `rgb(0,0,0)`**, the defined stage, with no
trace of that clip's magenta or of the blue clip beside it.

The **mismatch policy is documented rather than branched on**. Preview keeps the
last picture it verified — a held frame for a tick is invisible, going black at
every seam would not be. An exporter must not do that: writing the previous
clip's picture at this timestamp encodes a wrong frame permanently, so it waits
for a matching window or fails. That difference lives in the callers precisely so
it is not a `mode` parameter, which would make the composition produce different
pixels for preview and export — the one thing it exists to prevent.

One case is refused rather than guessed: partial opacity with no paint and no
paint factory returns `unpaintable` instead of drawing the clip opaque, because
silently ignoring an edit is worse than declining it.

Gates, interleaved, two rounds each: scrub p99 base 12/12/13/13 against V3.2b
13/12/13/13; playback p99 13 on both, 3572–3591 frames per 40 s window; missed
vsync 0 throughout. Allocation and delivery held with opacity in the path —
2108 display ticks cost 356 recordings, `latch 353/353`, `skip 0 fail 0 miss 0`,
`inv ok`, `backing MATCH`, and `miss 1` at a seam. No fatal, no worklet failure.

Verified with a temporary diagnostics-only patch — clip B at opacity 0.25, then
at 0 — which is **fully reverted**: the committed tree contains no `clip/patch`,
no opacity literal, and diagnostics off. A workspace invariant forbids the
example app from placing media, and that invariant is right.

**A second worklet lesson.** The paint factory was first hoisted into a shared
value, and a function created on the JS runtime is not callable from a worklet:
it failed as `undefined is not a function` raised inside `composeVideoFrame`,
which is a confusing place to look for a factory built somewhere else entirely.
It is now created inline inside the frame callback.

Overlays are **not** in this commit. Their boundary is specified first, in
`docs/research/video-export.md`: `composeVideoFrame` resolves *which* overlays are
on screen and never interprets *what* they are, because `VideoOverlay.type` is an
open string and its `data` is an opaque `JsonValue` that `@pictor-sdk/video-skia`
cannot safely read. Interpretation goes to an injected `OverlayRenderer`, with
placement staying in the composition and unknown types reported rather than
dropped.

### V3.2c The overlay boundary

`VideoOverlay.type` is an open string and its `data` is an opaque `JsonValue`, so
`@pictor-sdk/video-skia` cannot know what any host put in one. The composition
therefore **resolves which overlays are on screen and never interprets what they
are** — the same `activeAt` lookup that already gives the clip, its transform and
its opacity, now returning `scene.overlays` from that one call rather than a
second one.

**Measurement is mandatory, synchronous, and in project units.** A renderer is
asked how big its overlay is *before* anything is placed, because an overlay that
sizes to its content cannot be positioned by a composition that does not know its
extent — and a renderer that positioned itself would be a second placement rule
for preview and export to drift apart on. The measurement is in **project
coordinates**: the same overlay wraps identically at 390 px and at 4096 px because
layout never sees the target resolution. Tested by measuring the same overlay at
270×480 and 2160×3840 and requiring the same answer.

Distinct outcomes, because these need different responses: `overlay-unknown`,
`overlay-duplicate`, `overlay-pending`, `overlay-invalid`, `overlay-failed`.
Severity is ordered so `pending` outranks `unknown` — a pending overlay will
arrive and a caller should wait, an unknown one never will and waiting would
freeze. Preview holds its last verified picture on `pending`; an exporter must
wait or fail, which stays a caller policy rather than a mode branch.

Type ownership is exclusive and `createOverlayRegistry` **throws** on a
collision rather than picking a winner, because "first wins" makes the drawn
result depend on the order renderers happen to be listed in. Measurements are
cached by overlay id, project size, renderer and the renderer's resource
revision, with the overlay *object* held in the entry and compared on read —
object identity is what says "unchanged", so nothing has to read `data` to
notice an edit. `pending` is deliberately never cached, so a font that finishes
loading is asked again. Measured once across thirty frames in test; drawn thirty
times. (The first version keyed on the object itself and could not prune; see
the V3.2d correction below.)

#### The constraint the device found

The contract was specified before it was built, and building it still changed it
twice — both times because **host code has to run on the UI runtime**.

A registry with a `rendererFor` method, and a cache with `get`/`set` methods,
are objects whose methods are JS-runtime closures. Calling one from a worklet
fails as `TypeError: Object is not a function`, raised inside the composition
rather than at the closure that was never compiled for it. So the registry and
the cache are now **plain data**, with `rendererForType`, `cachedMeasurement` and
`rememberMeasurement` as exported worklet functions beside them.

And `measure` and `draw` **must carry the `'worklet'` directive**. That is a real
constraint on every host renderer, and it is now stated in the contract rather
than discovered on a device.

A third instance of the older lesson turned up on the way: module-private helpers
called from a worklet resolve to `undefined`, exactly as `clipAt`'s did, so the
overlay pass is written inline inside `composeVideoFrame`. Three separate shapes
now — a nested arrow, a cross-module import, and a module-private function — all
failing the same way and all raising in the caller.

#### Gates

| | value |
| --- | --- |
| pixels, control (base vs base) | **0** / 2,815,671, max delta 0 |
| pixels, base vs V3.2c | **0** / 2,815,671, max delta 0 |
| scrub p99, interleaved | base 11, 12, 12, 11 · V3.2c 12, 11, 12, 11 |
| playback p99 | 13 on both, 3578–3598 frames |
| missed vsync | 0 throughout |
| crash / worklet errors | 0 |

On device with a synthetic renderer: 2192 display ticks cost 383 recordings for
381 latched frames, `latch 381/381`, `skip 0 fail 0 miss 0`, `inv ok`,
`backing MATCH`, and `hold 3` where the last verified picture was kept. The
overlay drew rotated, translucent and correctly placed during its span.

The synthetic renderer and its overlay were a **temporary diagnostics patch and
are fully reverted**. What is *not* claimed: a screenshot showing the overlay
absent outside its span. The colour heuristic used to check that was
inconclusive, and the ±1 µs seam behaviour is asserted in unit tests instead.

Text is **not** implemented. It is the first real renderer and the one most
likely to need the measurement path this slice exists to establish, so it lands
separately and proves preview/export-independent wrapping on its own.

### V3.2d Text overlays

An **opt-in** renderer in its own package, `@pictor-sdk/video-text`. Nothing in
`@pictor-sdk/video-skia` knows it exists — a host constructs it and supplies it to
the overlay registry, and a host that wants no text never pays for it.

**One text-layout formula, two adapters.** `buildTextParagraph`,
`textFillBoxes` and `layoutTextParagraph` are extracted from the image editor's
`TextLayer` into `@pictor-sdk/skia`, and `TextLayer` is now a React adapter over
them. The video renderer is the other adapter. A second formula is how a caption
wraps one way in a photo and another way in a video of the same document, with
neither looking wrong on its own.

Layout happens at **project width**, so line breaks are decided once per
document and are identical in a 390 px preview and a 4096 px export. The
renderer never learns the output size.

#### Laid out on JS, painted on the UI runtime

`Skia.ParagraphBuilder`, the font provider and the layout helpers are all
JS-runtime code a worklet cannot call. So `prepare()` runs on the JS thread and
lays every overlay out; `measure` answers from what was prepared; `draw` only
paints an already-laid-out paragraph, which `SkParagraph.paint` does natively.
That split is why the contract has `pending` and `revision` at all.

#### Three device findings

**A worklet does not reference what it closes over — it gets a copy.** The
renderer first held its prepared paragraphs in an ordinary `Map`, so it laid
everything out on the JS thread and handed the UI thread an empty one. `measure`
answered `pending` forever, the composition dutifully held its last verified
frame, and nothing errored: on device it read as **`hold 113`** climbing with no
text on screen. The prepared state is now a `makeMutable` shared value, which is
the one thing both runtimes see the same instance of. After the fix, `hold 1` —
the seam.

**`ParagraphBuilder.Make(style, undefined)` is not `Make(style)`.** The native
binding reads the second argument as an object and throws `Value is undefined,
expected an Object`. The image editor never hit it because it always has a font
store; a host using system fonts hits it immediately. Fixed in the extracted
primitive, so both adapters benefit.

**The validator was not strict enough, and that is the whole point of having
one.** Spans missing `fontFamily` or `fontSize` passed validation and failed
inside `pushStyle` as `Value is undefined, expected a String` — a stack naming
Skia rather than the payload that was wrong. Validation at the renderer boundary
exists precisely to turn a malformed payload into an `invalid` measurement with
a reason, and it now checks every field that reaches native.

#### Gates

| | value |
| --- | --- |
| pixels with no overlays, control | **0** / 2,815,671, max delta 0 |
| pixels with no overlays, base vs V3.2d | **0** / 2,815,671, max delta 0 |
| scrub p99, interleaved | base 12, 12, 12, 11 · V3.2d 11, 10, 11, 12 |
| playback p99 | 12–13 both, 3581–3588 frames |
| missed vsync / crashes | 0 |

Device: a timed text overlay **entered and left its span** — wrapped across two
lines, rotated, centred, at 0.85 opacity while inside 10–14 s, and gone at
16 s — with `latch 479/479`, `skip 0 fail 0 miss 0`, `rec 482 reuse 2128`.

Tests cover multiline wrapping, alignment, mixed spans, custom and system fonts,
fill, stroke, shadow, empty and invalid data, font-pending behaviour, and that
**measurement runs once while draw runs across sixty frames**. The layout fake is
built so a paragraph laid out at the wrong width would change its answer, which
is what makes the resolution-independence assertions mean something.

The diagnostics fixture is fully reverted; the example app is untouched.

### V3.2d corrections

Four defects, found by reading the slice back rather than by a failing test —
which is its own lesson, since every one of them is invisible until the exact
sequence that triggers it.

**An edit kept its id and kept the old layout.** The text renderer reused a
prepared paragraph when the id and the project width matched, so changing the
words, the size, the alignment, the fill, the stroke or the shadow under a
stable id served the previous layout: the same box, the same line breaks, the
wrong text. Reuse now requires the **exact immutable overlay object**, the
project width and the resource revision to all match. Nine same-id edits are
tested individually.

**The measurement cache could not be pruned.** It was keyed by the overlay
object, so an edit *added* an entry beside the old one and nothing could
enumerate the dead one to remove it — the note claiming the old object "becomes
unreachable" was simply wrong, and is corrected. The cache is now keyed by
**overlay id** with the object held in the entry and compared on read: an edit
replaces, and entries for overlays the project no longer has are pruned. Pruning
walks the map only when the project reference moves, so a frame between edits
costs one comparison.

**The revision never crossed runtimes.** It was a getter over a JS-local `let`,
and a worklet does not reference what it closes over — it gets a copy. So the
composition's cache on the UI side kept whatever number was serialized when its
worklet was built, and a font arriving after the first frame invalidated nothing
there. `OverlayRenderer.revision` now accepts a `SharedRevision` — structurally a
shared value, described rather than imported so the package stays free of
Reanimated — and the text renderer publishes one.

**A font change while paused would never have reached the screen.** The picture
cache key had no overlay revision in it, so with the same project, the same
latched frame, the same window and the same size, nothing forced a re-record.
Paused is most of an editor's life. The key now includes the summed renderer
revisions.

The renderer also needed **two counters, not one**: a public `revision` that
bumps on any successful prepare, and an internal resource counter that bumps only
when fonts change. Using one for both is a loop — prepare bumps it, so every
entry looks stale, so everything relayouts, so it bumps again.

#### The device gate

Unit tests cannot prove the cross-runtime case; a Node test has one runtime and a
plain `{ value }` box passes either way. On device, paused, with the text already
rendered: tapping a control that swapped the font provider and re-prepared —
**no remount, no new registry, no new project object, no new latched frame** —
took the recording counter from **`rec 4` to `rec 5`** with `hold 0`, and reuse
continued climbing afterwards. Exactly one re-record, from the revision alone.
With the old JS-local getter it would have stayed at 4 and the text would have
been stale for as long as the editor stayed paused.

Baselines with no overlays active are untouched: pixels **0 of 2,815,671**
against a null control, scrub p99 base 12/12/12/12 against 11/11/13/11, playback
p99 13 both, missed vsync 0, no crash.

### V3.3 Transformer GL gate — floor established, architecture C rejected

The gate answered both of its questions. One with a number, one with a no.

#### The re-encode floor, frozen

The transmuxed vanilla run was never a baseline — Media3 transmuxes when the
output codec matches, and a byte copy has no codec noise. The **GL-blit effect is
the forced-transcode control**: adding a video effect is the documented route
through decode → GL → encode.

Display space first, because stored dimensions cannot answer the question. The
input stores 1080×1920 with **rotation 0**; the GL-blit output stores 1920×1080
with **rotation 90**. Both **display 1080×1920**. The apparent orientation change
was a rotation flag, not a rotated picture.

| comparison | max delta | mean | pixels differing |
| --- | --- | --- | --- |
| input → GL-blit | **55** | 2.0–2.4 | ~98% |
| GL-blit → GL-blit (pair 1) | **0** | 0 | **0%** |
| GL-blit → GL-blit (pair 2) | **0** | 0 | **0%** |

Six timestamps each — first frame, last frame, and four through the middle.

The codec floor against the input is real and large: max 55, ~98% of pixels
touched. But **the same path run twice is bit-identical**, over two independent
pairs. So the threshold for a future Skia treatment is not a tolerance:

> **Frozen, before any Skia code exists: a Skia treatment must differ from the
> GL-blit control by a max channel delta of 0.** The path is deterministic, so
> any difference at all is the treatment's, not the codec's.

Colour metadata: the input carries none; the re-encode writes BT709 / limited
range / SDR SMPTE 170M explicitly. Media3 normalises rather than preserves
absence, and the two blit runs agree exactly, so this is a metadata addition and
not a pixel difference.

#### Lifecycle, failure and stability

Six runs in one process, including two deliberate failures:

| | result |
| --- | --- |
| runs vs releases | **6 / 6**, always equal |
| native heap after each run | 56.5, 56.7, 55.8, 54.2, 54.2, 56.4 MB — **plateau** |
| elapsed, successful runs | 1546, 1426, 1423, 1413 ms — settles |
| bad source | fails in 20–25 ms with `2005: Asset loader error` |
| after a failure | the next real run succeeds normally |
| temporary files left behind | **0** |

A failed run leaves no partial file and no live encoder: the effect never
reached a frame (`ctx=0 thread=0`), so there was nothing to release, and the
path it would have written was deleted. `Transformer.start` is always called
from one application thread — `mqt_v_js` — and never touched from the GL thread.

#### The invocation boundary: architecture C is rejected

The question was whether Transformer's frame-processor thread can **call** the
existing `composeVideoFrame` — not reimplement it. Measured:

```
thread  = Effect:DefaultVideoFrameProcessor:GlThread   (ids 2453, 2460, 2467, 2482)
context = four distinct EGL contexts, one per export
within a run: ctxChanges=0 threadChanges=0
```

Media3 creates **a fresh GL thread and a fresh EGL context for every export**,
and destroys them with it. Against that:

- **Can the existing composition be called?** No. `composeVideoFrame` runs on
  the Reanimated UI runtime. Reanimated offers `runOnUI` — asynchronous
  scheduling — and no synchronous entry from an arbitrary native thread. Calling
  it means blocking Media3's GL thread on a UI-runtime round trip.
- **Can Transformer's texture be represented to that runtime safely?** No. An
  EGL share group must be established when a context is created, and Transformer
  creates its context internally, per export. RNSkia's `GrDirectContext` belongs
  to RNSkia's own context and thread.
- **Can completion be synchronised without blocking or moving ownership?** No.
  The only mechanism available is blocking the frame processor while the UI
  runtime holds its borrowed texture — which both stalls Media3 and inverts the
  borrowing rule the effect is otherwise careful about.
- **Frame budget?** Currently ~4.7 ms per frame (300 frames in 1.4 s). A
  cross-thread round trip into a runtime already driving a 90 Hz preview does not
  fit and would contend with it.
- **Release without crossing ownership?** No. A Skia context made for
  Transformer's EGL context must be released on that GL thread — a thread Media3
  creates and destroys per export, and which does not own the composition.

**Architecture C, as written, is rejected.** Not on binary size — that was the
wrong objection. A second native Skia could not call the TypeScript composition
at all, so "Skia composes inside a `GlEffect`" would have meant writing the
composition again in C++: the second renderer invariant 1 exists to prevent,
wearing the name of the thing that prevents it.

The gate stops here rather than proceeding to V3.4, and the three remaining
options are open: move the compositor to a genuinely common native
representation, accept a documented second renderer, or redesign export around a
shared scene or display-list contract that both runtimes can execute.

### V3.3b The shared scene — preview now interprets it

`resolveVideoScene(project, timeUs)` is the only interpreter of a project, and
`composeVideoFrame` is now an **interpreter of scenes**. It never sees a
`VideoProject`, never calls `activeAt`, `clipAt`, `layout`, `timelineToSource`,
`playlistOf` or `clipIdForWindow`, and a source-boundary test enforces every one
of those by name.

What is left in the backend is the one thing the resolver genuinely cannot
know: how to map project space onto the surface being drawn into, how to undo
the way a decoder stored its pixels, and how big a measured overlay came out.

#### Two tables, two rules

The **scene** is symbolic and JSON-portable — ids, indices, numbers. The
**resource table** is the opposite: the decoded frame and whatever a host
prepared per overlay, native objects that exist only in the runtime that made
them. Keeping them apart is what will let the same scene drive a backend that
shares no handle with this one.

`OverlayRenderer` is now addressed by **id plus opaque resource**.
`@pictor-sdk/video-skia` neither inspects a resource nor reconstructs a
`VideoOverlay` from one; it looks the id up in the table and hands the value
straight to whichever renderer claimed the command's kind.

#### Both video identities are checked

A `video` command names a clip *and* a playlist window, and a frame satisfying
one but not the other is refused. Two ways to be stale, and checking only one
lets the other through — a window index reused across a seam is exactly that
case. `missing-video`, `mismatch`, `unverified`, `overlay-missing`,
`overlay-pending`, `overlay-unknown`, `overlay-duplicate`, `overlay-invalid`,
`overlay-failed`, `unpaintable` and `unknown-command` are all distinct, because
callers respond to them differently.

#### The mutation gate

Tests that pass whatever the scene says are not testing that the scene is
obeyed. So the scene is deliberately corrupted and both levels must notice:

| mutation | unit tests | pixels |
| --- | --- | --- |
| `clear` moved to last | **1 core + 3 interpreter fail** | **96.6% differ, max delta 248** |

Reordering, transform, opacity, window identity and an unknown command each have
their own interpreter test.

#### Gates

| | value |
| --- | --- |
| pixels, control (base vs base) | **0** / 2,815,671, max delta 0 |
| pixels, base vs scene interpreter | **0** / 2,815,671, max delta 0 |
| scrub p99, interleaved | base 13, 12, 12, 11 · scene 10, 11, 11, 11 |
| playback p99 | 13 both, 3565–3586 frames |
| native heap after playback | 65.7, 67.1 MB base · 64.8, 67.3 MB scene |
| missed vsync / crashes | unchanged, 0 |

#### Six times now

Making the resolver worklet-callable cost two more instances of the same
lesson: a **module-private helper called from a worklet resolves to
`undefined`**, and it always presents as `undefined is not a function` raised in
the *caller*, with the callee absent from the stack. First `zeroed` inside
`sceneMatrixFor`, then the identity-matrix check inside `drawSceneVideo` — the
latter exported *and* worklet-marked, but declared after its caller. Both are
now written out inline. Six occurrences, three distinct shapes: nested arrows,
cross-module imports, and module-private or later-declared functions.

Not done: the native GL interpreter spike. Preview consumes only the scene now,
which was the precondition for starting it.

### V3.3c The native scene interpreter — gate passed

A scene resolved in TypeScript now drives Media3's GL thread, and produces the
same pixels the frozen control does. **No Skia was linked.**

The adapter method takes an input URI, a **serialized, versioned** `VideoScene`,
and a temporary path the gate owns. Native never receives a `VideoProject` and
has no timeline arithmetic, no window mapping and no placement decision — those
exist once, in the resolver, and a copy here is the thing the revised invariant
forbids.

#### The gate

| comparison, six timestamps each | max delta |
| --- | --- |
| **scene interpreter vs frozen GL-blit control** | **0** |
| scene vs scene, two runs | **0** |

Bit-identical at every sample, including first and last frames. Everything else
carried through unchanged: display 1080×1920 both sides (stored 1920×1080 with
rotation 90), colour standard/range/transfer `1/2/3`, audio present, duration
10008 ms, 300 frames, and the effect's own timestamps `0 … 9966666` on the
source's 30 fps grid.

#### Refuse, never skip

Nine malformed or unsupported scenes, each rejected **before Transformer
starts**, each with a reason:

| scene | refusal |
| --- | --- |
| `{not json` | `malformed JSON: Expected ':' after not at character 6` |
| `version: 99` | `unsupported scene version 99, expected 1` |
| clear only | `no video command` |
| video before clear | `video command before any clear` |
| an `overlay` command | `command 1 has unsupported op 'overlay'` |
| `matrix: [2,0,0,2,0,0]` | `only the identity matrix is supported in this spike` |
| `matrix[5] = "x"` | `matrix[5] is not finite` |
| `windowIndex: 5` | `windowIndex 5 has no window in a single-source run` |
| unopenable source | `2005: Asset loader error` |

A skipped command would be a frame quietly missing something the timeline said
was there, encoded permanently — and unlike preview, nothing downstream ever
notices. So an unsupported command fails the run.

#### Balance, plateau and cost

Thirteen runs in one process — five successes, eight refusals:

| | value |
| --- | --- |
| runs vs releases | **equal at every point**, 1/1 … 13/13 |
| native heap | 54.0–56.3 MB, no drift |
| elapsed, successes | 1775, 1466, 1403, 1394, 1418 ms — settles |
| GL errors | **none** |
| temporary files left | **0**, and `released 5` matches exactly the five successes |
| APK growth | **+1.09 MB** for `media3-transformer`, `-effect`, `-common` |
| `libpictor_video.so` | 28–71 KB per ABI, **unchanged — no Skia** |

#### The limitation this spike does not solve

**It transports one resolved static scene per export.** That is fine for a gate
and wrong for a product: a real timeline resolves to a different scene at every
instant, and sending one scene per frame across the boundary would be tens of
thousands of JSON documents per export. Reimplementing project timing natively
to avoid that is the second interpreter again, by another route.

Before V3.4, the transport becomes a **scene program**: the resolver compiles a
project into a short list of timestamped **segments**, each a scene valid over a
half-open interval `[fromUs, toUs)`. Clip boundaries and overlay spans are
static — they move only when the project is edited — so the segment list is
computed once per export and is as long as the number of distinct scenes, not
the number of frames. Selecting a segment for a presentation timestamp is a
binary search over sorted intervals, which is a lookup and not an
interpretation: native learns nothing about trims, speeds or seams, only which
interval a timestamp falls in. Within a segment only the source frame changes.

That design is the next thing to write down, and it is deliberately not being
guessed at here.

### V3.3d Allocated-failure cleanup, and the scene program

#### Failures that had allocated something

Two injection points, chosen for the windows a naive teardown misses:

| injected | frames drawn | Transformer | GL program | next export |
| --- | --- | --- | --- | --- |
| after GL init, before frame 0 | **0** | one `5001` failure | created 1, **deleted 1, same thread** | succeeded |
| after frame 37 of 300 | **37** | one `5001` failure | created 1, **deleted 1, same thread** | succeeded |

Both left **no partial file** — `released 5` matched exactly the five successful
exports across nine operations — and native heap held between 56.1 and 56.8 MB
throughout.

#### Refusals are counted apart from started exports

`runs == releases` was ambiguous: a scene refused before Transformer started
allocated nothing, so counting it beside a real export made a balanced tally
that proved nothing. The accounting is now `refusals`, `started`, `releases`,
`completed`, `failures`, and what has to hold is **`started == releases`** with
`completed + failures == started`. Measured across the run: started and releases
tracked each other 1/1 through 8/8 while refusals climbed independently to 5.

#### The scene program

`compileVideoSceneProgram(project)` compiles a project into sorted, contiguous,
half-open `[fromUs, toUs)` segments. Boundaries come **only** from clip
placements and overlay start/end times, deduplicated and clamped to the
duration; adjacent segments merge only when their command payloads are
structurally identical.

The point is that its length depends on how many distinct scenes a project has,
never on frame rate. A 16 second timeline with one overlay compiles to **four
segments**, against 480 frames — asserted directly, because a boundary list that
quietly used 30 fps would still pass every coverage check.

58 tests over ten project shapes — trims, speeds, photos, empty trims,
simultaneous boundaries, overlays entering and leaving, an overlay spanning the
whole timeline — assert complete coverage with no gaps, overlaps or zero-length
segments, and check every boundary at **±1 µs** against the resolver directly.
Selection is `segmentIndexAt`, a binary search, and a boundary instant always
belongs to the segment that starts there.

Native validates the program before starting: version, first segment at zero,
last segment at the duration, and every ordering property. All five malformed
programs were refused as refusals rather than started exports:

| program | refusal |
| --- | --- |
| gap between segments | `gap between segments 0 and 1` |
| overlapping segments | `segment 1 overlaps 0` |
| unsorted | `first segment starts at 10000000, not 0` |
| short of the duration | `last segment ends at 10000000, not 16000000` |
| a transform or opacity | refused as unsupported |

**Two sources, one program.** A program of two segments — window 0 over
`[0, 10s)`, window 1 over `[10s, 16s)` — drove a two-item Transformer sequence to
completion: **480 frames, 16008 ms**, 1920×1080 stored, audio through, colour
BT709 / limited / SDR. The effect throws when no segment covers a timestamp, so
every one of the 480 found its interval and both segments were necessarily used.

#### A check that could not exist, and the false failure it produced

The first version of the seam test compared each frame's segment against
`FrameClock.windowIndex` and **failed confidently at the seam** — after 300
frames, exactly where clip A ends. The signal was wrong: `FrameClock.windowIndex`
belongs to the **preview** player, and a Transformer effect receives a
presentation timestamp and nothing else. It was reading a counter another
pipeline had left behind.

There is no per-frame window signal in the export path. Deriving one from the
timestamp would be timeline arithmetic in native, which is the thing this
architecture exists to remove. So the check is gone, and what the effect records
instead is which segment each timestamp selected — the part that is actually
observable. **Exact per-frame window identity at export remains unverified**,
and it is a real gap rather than a solved one.

Transforms, opacity, native overlays and the public `VideoExporter` stay out.

## Why

Every "Instagram-like editor" for React Native is either a paid native SDK or an abandoned bridge around 2019-era native libraries. Pictor is pure TypeScript over `@shopify/react-native-skia` — no pods, no gradle edits, no config plugins, New Architecture native, works in Expo.

- **Preview = export.** One render path. What you see at 390px is byte-equivalent to the 4096px export.
- **Headless first.** Every capability is reachable through hooks. The bundled UI is optional and built on the same public API you get.
- **Plugin layer types.** Need a poll sticker, a price tag, a watermark layer? Register a layer type with its own renderer and panel — no fork.
- **Profiles, not flags.** "Post", "Story", or your own surface is a config object: canvas size, aspect ratios, ordered tool list, LUT set, export spec.
- **Bring your own look.** Zero filters bundled. Load LUT packs (or `@pictor-sdk/luts-classic`) and name them whatever you like.

## Install

```sh
npm i @pictor-sdk/core @pictor-sdk/skia @pictor-sdk/ui
# peers
npm i @shopify/react-native-skia react-native-reanimated react-native-gesture-handler
```

Requires React Native 0.76+ (New Architecture).

## Quick start — batteries included

```tsx
import { Editor, POST_PROFILE } from '@pictor-sdk/ui'
import { lutsClassic } from '@pictor-sdk/luts-classic'

export function EditScreen({ photoUri, onDone }) {
  return (
    <Editor
      profile={POST_PROFILE}
      plugins={[lutsClassic]}
      source={{ uri: photoUri }}
      onExport={async (bytes) => onDone(bytes)}
    />
  )
}
```

The Story profile includes text, drawing, stickers, layouts, direct-manipulation gestures,
and the protected overlay Layers panel. Applications only provide their content catalogs
and decide where exported bytes go:

```tsx
import { Editor, STORY_PROFILE } from '@pictor-sdk/ui'

export function StoryScreen({ photoUri, stickers, onDone }) {
  return (
    <Editor
      profile={STORY_PROFILE}
      source={{ uri: photoUri }}
      stickers={stickers}
      onExport={async (bytes) => onDone(bytes)}
    />
  )
}
```

## Quick start — headless (your UI)

```tsx
import { EditorProvider, useEditor, useLuts } from '@pictor-sdk/core'
import { EditorCanvas } from '@pictor-sdk/skia'

function MyFilterStrip() {
  const { document, dispatch } = useEditor()
  const luts = useLuts()
  const imageId = document.layers[0].id
  return luts.map((lut) => (
    <Thumb key={lut.id} lut={lut}
      onPress={() => dispatch({
        type: 'layer/patchData', id: imageId,
        patch: { color: { lut: { id: lut.id, intensity: 1 } } },
      })} />
  ))
}

function MyEditor() {
  return (
    <EditorProvider profile={POST_PROFILE} plugins={[lutsClassic]}>
      <EditorCanvas style={{ flex: 1 }} />
      <MyFilterStrip />
    </EditorProvider>
  )
}
```

## Custom layer type (plugin)

```tsx
import type { EditorPlugin } from '@pictor-sdk/core'

export const priceTag: EditorPlugin = {
  id: 'acme.price-tag',
  layerTypes: [{
    type: 'acme.priceTag',
    defaultData: { amount: '$0', currency: 'USD' },
    render: ({ layer, scale }) => <PriceTagSkia data={layer.data} scale={scale} />,
    measure: () => ({ width: 0.3, height: 0.1 }),
  }],
  tools: [{ id: 'acme.priceTag', label: 'Price', surfaces: ['story'], Panel: PricePanel }],
}
```

## Profiles

```ts
const STORY: EditorProfile = {
  id: 'story',
  canvas: { width: 1080, height: 1920 },
  aspects: [9 / 16],
  tools: ['sticker', 'text', 'draw', 'filter', 'adjust'],
  export: { format: 'jpeg', quality: 0.9 },
}
```

## Image inputs and normalization

Pictor decodes whatever the **platform Skia build** can decode. In practice that
means:

| Input | Support |
| --- | --- |
| JPEG, PNG, WebP file/remote URIs | Expected everywhere, and what the library is tested against |
| `data:` URIs (base64) | Supported — decoded inline, no fetch |
| HEIF/HEIC | **Decoder-dependent. Do not assume it works.** |
| Anything else | Whatever the platform decoder happens to accept |

Pictor ships zero native code, so it has no transcoder: **acquisition and
normalization are the host app's job**. That matters because photo pickers and
cloud providers (Google Photos in particular) hand back HEIF — sometimes in a
cache file whose extension claims otherwise. Normalize anything questionable to
a real JPEG or PNG *file* before building the document, and prefer a file URI
over base64 so a full-resolution photo does not sit in memory twice.

With Expo Image Picker, one option does it:

```ts
import * as ImagePicker from 'expo-image-picker'

const result = await ImagePicker.launchImageLibraryAsync({
  mediaTypes: 'images',
  // Must be < 1. At exactly 1 the picker returns the original bytes untouched,
  // so a HEIC stays HEIC — on Android it even lands in a file named `.jpeg`,
  // which Skia then fails to decode and the canvas comes up blank. Any value
  // below 1 re-encodes to a genuine JPEG on both platforms.
  quality: 0.99,
})
```

`launchImageLibraryAsync` uses the system photo picker, so no media-library
permission request is needed.

If an asset still fails, you will hear about it rather than seeing a blank
canvas — `<EditorCanvas onError>` reports an `AssetLoadError` naming the failing
URI. A broken source is remembered rather than retried on every render, and is
announced once per editor session, so a remount does not repeat it:

```tsx
<EditorCanvas onError={(error) => console.warn('asset failed', error)} />
```

Export is stricter: `editor.export()` rejects with `UnresolvedAssetsError`
listing the layer ids whose assets could not be loaded.

## Roadmap

The goal: the default choice for photo editing in React Native — an embeddable,
Instagram-grade editor with zero native code, where preview and export are the same
pixels and any part of the UI can be replaced without forking.

- **0.1** Post profile: LUT filters, 13 adjustments, crop/rotate/straighten, full-res export, headless hooks, default UI — *implemented and hardened on Android*
- **0.2** Story canvas: text (fonts, fill, stroke, shadow), drawing brushes, stickers, layouts, drafts — *implemented and hardened on Android*
- **0.3** Plugin API stabilization, theming polish, docs site, publish to npm
- **Video** `@pictor-sdk/video-core` — the headless timeline — is implemented; playback, composition and timeline UI follow, with decoding and encoding confined to separately installed native adapter packages
- **Later / separate packages:** cutout stickers (native), video overlays, web renderer (CanvasKit) — `@pictor-sdk/core` already runs in any React app today; the full editor can run on web via react-native-web + CanvasKit

Not planned in core: AR effects, music, anything requiring native code.

## Development

```sh
pnpm i               # Node ≥20, pnpm 10
pnpm build           # turbo build all packages
pnpm test            # vitest — core is the bulk
pnpm typecheck       # tsc --noEmit across the workspace
pnpm lint            # eslint
pnpm api             # regenerate docs/API-SURFACE.md
pnpm verify          # build → api:check → test → typecheck → lint
pnpm example         # Expo dev server for apps/example
```

Run **`pnpm verify`** before every commit — CI runs the same thing.

It exists because `pnpm test` alone is *not* sufficient. The API-surface check
reads the built `.d.ts`, and `turbo test` does not depend on `build`, so on a
fresh clone that check has nothing to read and skips. `verify` builds first, then
runs `api:check` as its own gate, so the sixth check cannot be omitted by
running the other five individually.

The example app needs a dev build (Skia/reanimated are native peers, so Expo Go won't
work): `cd apps/example && npx expo run:android` (or `run:ios`). React and the native
modules are pinned to Expo SDK 54's bundled set via `pnpm.overrides` in the root
`package.json` — RN's bundled renderer requires the *exact* same react version, and the
dev client's native side must match the JS side, so don't loosen those pins casually.

Use the dev client for iteration, but do not use it as the final gesture-performance
measurement: Metro, Fast Refresh, LogBox, and runtime validation add overhead. For an
Android device performance pass, build and install the bundled release variant:

```sh
cd apps/example
npx expo prebuild --platform android
cd android
NODE_ENV=production ./gradlew app:installRelease \
  -PreactNativeArchitectures=arm64-v8a
```

The generated native project is ignored by Git. The APK is written to
`apps/example/android/app/build/outputs/apk/release/app-release.apk`. Change the ABI when
testing a non-ARM64 target. The generated `android/` directory remains example-app build
output and is not part of the library packages.

See `CLAUDE.md` for the non-negotiable invariants, `ARCHITECTURE.md` for the design, and
`IMPLEMENTATION.md` for the phase plan and per-phase test gates.

## Contributing

PRs that add native code or a second render path will be declined kindly. LUT packs,
layer-type plugins, and alternative UIs make great community packages.

## License

MIT
