# Reels-style editor — reference states and Pictor specification

Two halves. The first is what a mainstream reels editor actually does, measured
rather than remembered. The second is what Pictor builds in response, which is
specified here before any component exists so the ownership boundaries are
decided on purpose rather than discovered during implementation.

**What is copied and what is not.** Functional layout, proportions, spacing and
interaction feel are worth matching because they are what a person's hands
already expect. Trademarks, proprietary icons, filter assets, music and names
are not copied, and every icon and colour in Pictor is Pictor's own. Nothing in
this document reproduces third-party artwork; the reference captures are
measurements, and any that show account or personal content are not kept.

## Device constants

Everything below is in **dp** unless stated. The Pixel 7 that measurements are
taken on:

| | |
| --- | --- |
| Resolution | 1080 × 2400 px |
| Density | 420 dpi → **2.625 px/dp** |
| Logical size | **411 × 914 dp** |
| Navigation | gesture, so the bottom inset is a thin handle rather than a bar |

A measurement taken from a screenshot is divided by 2.625 to reach dp. Recording
the raw pixel value as well is worth the space: a mistake in the conversion is
otherwise invisible.

## Capture protocol

Reference states are captured with `adb exec-out screencap`, never with screen
recording — recording changes frame timing and adds its own compositing cost, and
several of the things worth measuring are timings.

**Private surfaces are not captured.** Reaching a reels editor goes through a
feed and a media picker, both of which are personal. The path taken is: the user
navigates to the editor state, and only that screen is captured. Automated
tapping through a logged-in social app is not used — an earlier attempt on this
device surfaced a banking application, and the capture was destroyed.

Each state is captured once, cropped to the surface under measurement, and
reduced to numbers in the table for that state. Crops that contain any media
content are discarded once measured; the numbers are the artefact, not the
image.

## States to measure

Each needs: overall layout, the size and position of every control, the safe-area
treatment, and what gesture enters and leaves it.

| # | State | What the measurement has to answer |
| --- | --- | --- |
| 1 | Media picker | Grid columns, cell aspect, selection affordance, order indicator, confirm control |
| 2 | Main canvas | Preview rect and how it is fitted, top bar height and contents, tool rail side/position/spacing |
| 3 | Clip timeline, collapsed | Height, thumbnail size, whether the playhead is centred and stationary |
| 4 | Clip timeline, expanded | Height change, whether the preview shrinks or is overlaid, transition duration |
| 5 | Selected clip | Border/scrim treatment, handle size and hit area, what the rest of the track does |
| 6 | Trim in progress | Whether other clips shift live, snap behaviour, haptic points, autoscroll margin |
| 7 | Playhead and scrubbing | Centred vs travelling, thumbnails moving beneath, time readout position |
| 8 | Reorder | Long-press duration, lift affordance, gap animation, drop behaviour |
| 9 | Contextual clip toolbar | Which actions, order, where it appears relative to the selection |
| 10 | Tool bottom sheets | Height, corner radius, drag handle, Cancel/Done placement and labels |
| 11 | Keyboard state | How the sheet reflows, what stays visible |
| 12 | Cancel / Done / Next | Wording, position, destructive confirmation |

### Measurement table (one per state)

Filled from capture. Empty until measured — a specification with invented
numbers is worse than one with gaps, because the gaps are visible.

| State | Element | px | dp | Notes |
| --- | --- | ---: | ---: | --- |
| | | | | |

## Pictor's response — component specification

This half does not depend on the measurements. The component boundaries follow
from Pictor's existing ownership rules, and the numbers only fill in their
defaults.

### Ownership

| Package | Owns | Must not contain |
| --- | --- | --- |
| `@pictor/video-core` | Timeline geometry, commands, history, the store | React Native, Skia, native code |
| `@pictor/video-ui` | The shell, timeline, gestures, slots, animations | Skia, any adapter, any player |
| `@pictor/video-android` | Media3 playback and thumbnails | Geometry, UI, gestures |
| `@pictor/video-skia` | Composing the video texture and overlays | Playback, timeline logic |
| `apps/example` | Picker integration, theme, slot overrides | Everything else |

### Primitives

Each takes a `style`, a theme and a render prop, and none is required — a host
can replace any one and keep the geometry, gestures and transactions.

| Primitive | Responsibility |
| --- | --- |
| `VideoEditorShell` | Full-screen black frame; arranges preview, rail and timeline; owns the transitions between editor / timeline-editing / tool-session |
| `VideoPreviewStage` | Aspect-correct preview; the host supplies the composition so `video-ui` needs no Skia |
| `VideoTopBar` | Back and forward actions, nothing else by default |
| `VideoToolRail` | The creation tools, arranged per the captured reference |
| `VideoTimelineSheet` | The bottom timeline, collapsed and expanded |
| `VideoCenteredPlayhead` | Stationary playhead with the track moving beneath it |
| `VideoThumbnailTrack` | The strip, already built, re-fitted to the centred model |
| `VideoClipSelection` | Selected state and trim handles |
| `VideoClipToolbar` | Contextual actions for the selected clip |
| `VideoToolSheet` | Bottom sheet with Cancel/Done semantics |

### The centred-playhead model

The existing timeline moves a playhead across a stationary track. A reels-style
timeline does the opposite: **the playhead is fixed at the horizontal centre and
the track scrolls beneath it.** That inverts what scroll position means —
`scrollPx` becomes a function of the playhead rather than an independent value —
and it is a change to `TimelineViewport` arithmetic in `video-core`, not to the
component. Specifying it here so it is not discovered halfway through the UI.

Consequences to settle before implementing:

- The track needs half a viewport of padding at each end so the first and last
  frames can reach the centre.
- Scrubbing becomes a scroll gesture, and the existing pan-to-scrub inverts sign.
- Autoscroll during a trim still applies, but relative to the centre.

### Invariants this milestone must not break

- One render path: preview and export both go through the same composition, so
  overlays are drawn **inside** the Skia canvas rather than layered over it as
  React Native views. The canvas is opaque, and the reason is recorded in
  `useExternalTexture`.
- No React render per displayed frame. The example counts its own renders and
  reports them per second; during 30 fps playback the figure is 13/s.
- One undo entry per gesture or action, cancelled cleanly on interruption.
- Diagnostics are development-only and off by default.
