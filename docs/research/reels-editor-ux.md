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

Read from the view hierarchy rather than by eye where possible: it gives exact
bounds and contains no imagery, so a state can be measured without keeping a
capture that shows anyone's media.

#### 1 — Media picker

Screen is 411 × 914 dp. Only non-personal chrome is recorded; the grid's
contents are not read.

| Element | px `x0,y0 – x1,y1` | dp `x,y` | dp `w × h` |
| --- | --- | --- | --- |
| Title "New reel" | 441,185 – 638,245 | 168,70 | 75 × 23 |
| Drafts chip | 158,332 – 325,385 | 60,126 | 64 × 20 |
| Templates chip | 500,332 – 700,385 | 190,126 | 76 × 20 |
| Filter "Videos ⌄" | 0,472 – 248,532 | 0,180 | 94 × 23 |
| Select pill | 914,490 – 1025,528 | 348,187 | 42 × 14 |
| Mode selector row | y 2213 – 2303 | y 843 | h 34, centred |
| — POST | x 126 – 281 | 48 | w 59 |
| — STORY | x 281 – 464 | 107 | w 70 |
| — REEL *(active)* | x 464 – 614 | 177 | w 57 |
| — LIVE | x 614 – 751 | 234 | w 52 |

What this establishes for Pictor: a **top bar at y 70–93 dp** with a close
affordance left and a settings affordance right; a **secondary chip row at
y 126–146**; a **filter and multi-select row at y 180–203**; the media grid
starting around **y 215**; and a **mode selector floating at y 843**, roughly
70 dp above the bottom edge, centred, with the active mode emphasised by weight
rather than by a container.

#### 2 — Main editing screen

The preview does **not** fill the screen. It is a 9:16 rect inset in black with
the whole control stack permanently below it — there is no separate "expanded
timeline" state to transition into, which removes a transition Pictor would
otherwise have had to build.

| Element | dp `x,y` | dp `w × h` | Notes |
| --- | --- | --- | --- |
| Close | 16,60 | 44 × 44 | Top bar left |
| Next | 351,60 | 44 × 44 | Top bar right; no title |
| Preview stage | 67,52 | **277 × 492** | 9:16, horizontally centred (67 + 277/2 = 205.5) |
| Play | 0,544 | 56 × 56 | Transport row, flush left |
| Time readout | ~206,544 | — | Centred; `0:02 / 0:07` |
| Undo | 333,556 | 32 × 32 | |
| Redo | 371,556 | 32 × 32 | |
| Timebar ruler | 0,600 | 411 × 32 | Full bleed, tick labels (`5s`) |
| Clip track | —,642 | — × 54 | |
| Add media (+) | 363,645 | 48 × 48 | Circular, right of the track |
| Add audio row | 153,699 | — × 36 | `+` then label |
| Add text row | 153,739 | — × 36 | `+` then label |
| Tool rail | —,862 | 58 × 28 each | Icon in a rounded square, label beneath |

**The playhead is stationary at the horizontal centre.** Measured by finding the
brightest column in the ruler band: **x = 539 px = 205.3 dp**, against a screen
centre of 205.5 dp. It is a thin white line running from the ruler down through
the track and the audio/text rows. The track scrolls beneath it — which is the
model already implemented in `video-core`.

Tool rail pitch is a constant **70 dp**: Audio 14, Text 84, Voice 154,
Captions 224, Stickers 294, Filters 365.

#### 5 — Selected clip

Selecting a clip does three things, all measurable:

| | deselected | selected |
| --- | --- | --- |
| Clip bounds | x 153 – 353 (200 wide) | x 122 – 384 (**262** wide) |
| Border | none | 2 dp accent, full surround |
| Ends | 20 × 20 transition affordances | **31 × 54 trim handles** |
| Badge | none | duration, e.g. `8.0s`, inset top-left |
| Time readout | `0:02 / 0:07` | the trim value, in the accent colour |

The clip **grows by exactly one handle width on each side** — 31 dp — rather
than overlaying the handles on the existing bounds. So a selection changes the
track's layout, and a trim handle never covers the frames it is trimming.

#### 9 — Contextual clip toolbar

The bottom rail is the interesting part: it **swaps entirely** with selection
rather than revealing an extra row. Same geometry, same pitch, different verbs.

| | items |
| --- | --- |
| Nothing selected | Audio · Text · Voice · Captions · Stickers · Filters |
| Clip selected | ‹ back · Delete · Cut silences · Volume · Speed · Crop |

The back chevron at 12,811 (56 × 56) is what deselects — the selection is left
through the toolbar that replaced the rail, not by tapping away.

#### 5b — Two clips: the handle overlaps its neighbour

With two clips and the first selected, the hierarchy reports bounds that overlap:

| | dp |
| --- | --- |
| Clip 1 (selected, incl. handles) | 0 – 323 |
| Clip 1 trim-end handle | 292 – 323 |
| Clip 2 | **292** – 411 |

The handle occupies 292–323 and clip 2 begins at 292. **The handle is drawn over
its neighbour and the neighbour's rect does not move.** So the 31 dp extension is
purely visual: the time-domain rect and the time mapping are untouched, and a
selection does not relayout the track. That is the behaviour to implement, and it
is worth stating because the opposite — growing the clip and pushing its
neighbour — would change every position downstream of a selection.

#### 3 — Ruler

Tick labels are placed at their tick and change with the content: one clip showed
a single `5s`, two clips show `5s` at dp 0, `15s` at 71, `25s` at 322. The ruler
is full-bleed and 32 dp tall in both.

#### 8 — Reorder is a separate modal, not an in-track drag

Reordering is **not** a long-press on the track. It is a distinct state entered
from the clip toolbar — an action that only appears once there are two or more
clips — which replaces the track and utility rows with a centred row of cards.

| Element | dp `x,y` | dp `w × h` | Notes |
| --- | --- | --- | --- |
| Clip card | 144,632 | **56 × 99** | 9:16, uniform |
| Card gap | — | 14 | |
| Remove badge | 148,637 | 24 | Circle, top-left, overlapping the card |
| Duration label | — | — | Inside the card, lower centre |
| Hint "Drag to reorder" | centred, 796 | — | |
| **Done** | 169,846 | 74 × 45 | Centred pill, light on dark |

Two things follow. **The cards are uniform 9:16 rather than proportional to
duration** — which sidesteps the problem a proportional track has, where a five
minute clip is fifty times wider than a six second one and cannot be dragged
comfortably. And there is **no Cancel**: the only control is Done, so a reorder
applies as it happens and Done merely leaves. A Cancel would need the modal to
hold a pre-edit copy of the order; this design does not.

The transport row stays visible throughout, so playback continues while
reordering.

#### 6 — Trim in progress

Captured mid-gesture with a slow drag on the trim-end handle, and undone
afterwards.

**During the drag** the dragged edge follows the finger and nothing else moves.
The track does not scroll, the playhead stays at the centre, and the neighbouring
clip stays exactly where it was — the handle sweeps across it. The readout
switches from `position / duration` to the **live clip length in the accent
colour**, ticking down as the handle moves: 18.86 → 18.80 → 17.77.

**On release** two things happen at once. The trimmed edge is scrolled **to the
playhead**, and the downstream clips ripple left to close the gap. So the ripple
is deferred to the commit rather than previewed during the drag, which is why the
neighbour can be overlapped harmlessly while the gesture is live.

**One undo entry for the whole drag.** Undo restored 18.86 in a single tap, not
one step per finger sample, and redo became available.

That gives Pictor its rule directly: a trim is one `transact`, the neighbour's
rect is untouched until commit, and the post-commit scroll follows from the
centred model — the edited edge is what the playhead should be showing.

#### 7 — Scrubbing

Captured mid-gesture with a slow drag on the track.

**The mapping is inverted, and it is confirmed rather than assumed.** Dragging
the track *right* by 340 px moved the position from 0:16 to 0:12 — backwards.
The track follows the finger one-to-one and time moves against it, which is what
`panToTime` in `@pictor-sdk/video-core` implements and what its sign test pins.

| | behaviour |
| --- | --- |
| Playhead | stationary at the centre throughout; it is the track that moves |
| Readout | stays `position / duration`, in the ordinary colour |
| Playback | **pauses on touch, and does not resume on release** |
| Release | no snap-back and no inertia — where the finger lifts is the position |
| Ruler | tick labels scroll with the track |
| History | none; the playhead is not part of the document |

Two of those are worth stating because the plausible alternative is wrong.
Resuming playback on release would fight a user who is scrubbing to *look* at a
frame. And inertia, which feels good on a list, would make a timeline overshoot
the frame someone was aiming at.

The contrast with a trim is instructive: a trim shows the **clip length in the
accent colour** and commits an undo entry, while a scrub shows the **position in
the ordinary colour** and commits nothing. Same track, same finger, two states
told apart by what the readout says.

#### 10 — Tool "sheets" are not sheets

The most useful finding of the whole exercise, because it removes a component
rather than adding one. Opening **Speed** from the selected-clip rail does not
present a bottom sheet. There is no scrim, no drag handle, no corner radius and
no title. **The tool replaces the rail band in place**, and nothing else on the
screen moves:

| | while a tool is open |
| --- | --- |
| Preview | unchanged — 277 × 492 at 67,52 |
| Ruler, track, utility rows | all still visible and unchanged |
| Rail band (dp y 826–890) | replaced by the tool's own controls |

So the "shared tool-sheet contract" is the rail-swap contract already measured
for the global and clip rails, applied a third time. Same band, same geometry,
different contents.

##### Speed

| Element | dp `x,y` | dp `w × h` |
| --- | --- | --- |
| Cancel (**×** glyph) | 0,826 | 51 × 64 |
| Slider | 51,842 | 272 × 32 |
| Value label | 323,851 | 26 × 18 |
| Done (**✓** glyph) | 360,826 | 51 × 64 |

Cancel and Done are **glyphs, not words** — an × and a tick.

**Range 0.1× to 10.0×, continuous**, with a large round thumb and detent dots
marked on the track. Measured points, thumb x in px against the reported value:

| thumb x | value |
| ---: | --- |
| 150 (far left) | 0.1× |
| 350 | 1.0× |
| 493 (first dot) | 1.9× dragging, **2.0×** as confirmed |
| 639 (second dot) | 4.8× |
| 790 (far right) | 10.0× |

The mapping is **not linear** — 200 px covers 0.1→1.0 while 143 px covers
1.0→1.9 and 151 px covers 4.8→10.0 — so control is finer near 1× where it
matters. The exact curve is *unverified*; five sample points suggest something
close to piecewise-logarithmic with a different rate either side of 1×. The
dots do not snap: dragging past one lands on 1.9× rather than 2.0×.

**Changes apply live.** Dragging to ~4.9× took the project from 0:27 to 0:11
while the finger was still down, and the clip visibly shrank in the track.

**Cancel reverts completely.** A clip at 18.86 s, dragged to ~2×, cancelled,
returned to 18.86 s.

**Done commits one undo entry.** 18.86 → 9.43 (exactly half, so the confirmed
detent is a true 2.0×), and a single Undo restored 18.86.

**System back does not dismiss the tool.** With Speed open and a pending change,
back went straight to the editor-exit confirmation — see below — and a second
back returned to the still-open tool with its pending value intact. So the tool
band is not a back-dismissible surface; Cancel is the only way out of it.

*Unverified:* swipe-to-dismiss, and the animation duration and easing of the rail
swap. Neither is obtainable from the hierarchy, and measuring them needs frame
capture, which changes the timing it would be measuring.

#### 12 — Leaving the editor

Backing out of the editor raises a confirmation rather than leaving:

> **Discard edits?** — If you choose discard, you'll lose the edits you just made.
> `Discard` · `Save edits`

Two destinations, and neither is a plain dismiss. Pressing back again cancels the
dialog and returns to the editor with everything intact.

*Not measured:* the `Next` flow beyond this point. Proceeding would leave the
editor for publishing, sharing, account selection or caption entry, which is out
of bounds.

#### 4, 11 — remaining

Crop was not opened, because it was not possible to confirm in advance that it
stays inside the editor. Keyboard reflow is unmeasured for the same reason: it
requires a text tool.

## Pictor's response — component specification

This half does not depend on the measurements. The component boundaries follow
from Pictor's existing ownership rules, and the numbers only fill in their
defaults.

### Ownership

| Package | Owns | Must not contain |
| --- | --- | --- |
| `@pictor-sdk/video-core` | Timeline geometry, commands, history, the store | React Native, Skia, native code |
| `@pictor-sdk/video-ui` | The shell, timeline, gestures, slots, animations | Skia, any adapter, any player |
| `@pictor-sdk/video-android` | Media3 playback and thumbnails | Geometry, UI, gestures |
| `@pictor-sdk/video-skia` | Composing the video texture and overlays | Playback, timeline logic |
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
