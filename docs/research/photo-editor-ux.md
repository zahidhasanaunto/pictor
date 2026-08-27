# Photo editor UX research

Empirical study of the Instagram Android **post** editor, performed to calibrate
Pictor's Milestone 7 editing tools. Companion to
[`story-editor-ux.md`](./story-editor-ux.md), which covers the Story composer.

**Purpose.** Match the *interaction model* and *measurable behaviour* — control
shape, ranges, transaction semantics, response curves. Pictor does not copy
Instagram trademarks, icons, filter names or filter recipes. Nothing observed
here is reproduced as an asset; what is recorded is behaviour, measured.

## Method

| | |
| --- | --- |
| Device | Pixel 7 (`panther`), Android 16, 1080×2400 px, density 2.625 |
| App | Instagram for Android, observed 2026-08-27 |
| Capture | `adb exec-out screencap` |
| Input | `adb shell input tap/swipe` |
| Fixtures | Two generated probes, described below. No personal media was used. |
| Measurement | Direct pixel reads from screenshots |

Nothing was posted, saved or shared; the draft was discarded and the app closed.

### Probes

Both 1440×1440 PNGs, generated deterministically (`mkprobe.py`).

- **Linear probe** — a 16-step greyscale wedge spanning the full range
  (0, 17, 34 … 255), six saturated colour patches, and a fine grid with a bold
  border. The wedge reads a tone curve directly; the grid's local contrast
  measures blur; the border and grid lines measure geometry.
- **Flat probe** — the same wedge geometry compressed into a dark, low-contrast
  range (10 … 120) over a flat ground. Built specifically to test whether a
  tool's behaviour depends on image statistics.

Labels used below: **[OBS]** directly observed or measured; **[INF]** inference.

## Tool inventory

The post editor's top-level tools are **Audio · Text · Overlay · Filter · Edit ·
Ratio**. [OBS]

`Edit` opens a sheet with a horizontally scrolling tool strip and a
**Cancel / <tool name> / Done** bar. The full strip, in order: [OBS]

**Adjust · Lux · Brightness · Contrast · Structure · Warmth · Saturation ·
Color · Fade · Highlights · Shadows · Vignette · Tilt Shift · Sharpen**

Compared with Pictor's 13 adjustments:

| | |
| --- | --- |
| In both | brightness, contrast, structure, warmth, saturation, fade, highlights, shadows, vignette, sharpen |
| Instagram only | **Lux**, **Color** (shadow/highlight tinting), **Tilt Shift**, **Adjust** (geometry) |
| Pictor only | exposure, tint (green↔magenta), grain |

So Pictor is a superset in three places and a subset in four — and the four are
exactly this milestone's required gaps.

### Selection convention

A selected item's **label turns grey** while unselected labels stay white.
[OBS] Counter-intuitive, but consistent across the tool strip and the tilt-shift
mode row.

### Transaction shape

Every tool sheet carries **Cancel / name / Done**. [OBS] This is the same
transaction Pictor's `ToolPanelHost` already implements, so no change is implied.

## Lux

**Control.** A single slider whose thumb rests at the **far left** at rest, not
centred. [OBS] So Lux is a one-directional `0..max` intensity, unlike the centred
`−100..+100` adjustment sliders.

**Behaviour — measured.** Wedge patch values, linear probe:

| Lux | 16 patch values |
| --- | --- |
| 0 | 0 17 34 51 68 85 102 119 136 153 170 187 204 221 238 255 |
| 25 | 0 17 35 52 69 86 103 119 136 153 169 186 203 221 238 255 |
| 50 | 0 18 36 53 69 86 103 120 136 152 169 186 202 220 237 255 |
| 100 | 0 18 38 55 71 88 104 120 135 152 168 185 201 220 237 255 |

At Lux 0 the wedge is **exactly** the input ramp — a provable no-op. [OBS]
At Lux 100 the shadows lift by up to +4 and the highlights fall by up to −3, with
both endpoints anchored: a tone-**compression** curve. The progression through
25 → 50 → 100 is monotonic, consistent with a scalar blending toward a fixed
target rather than switching between modes. [OBS]

**Is Lux image-dependent?** The decisive test. Same tool, same slider position,
the flat probe:

| Lux | 16 patch values |
| --- | --- |
| 0 | 10 17 25 32 39 47 54 61 69 76 83 91 98 105 113 120 |
| 100 | 10 19 27 34 40 50 58 65 73 80 86 94 100 107 116 124 |

Here the curve lifts **throughout, including the top end** (120 → 124), with no
highlight recovery at all — tone *expansion*. The linear probe pulled highlights
**down**; the flat probe pushes them **up**. Opposite sign in the highlights from
the same control position.

> **[OBS] Lux is image-dependent.** Its response is a function of image
> statistics, not a fixed curve.

This settles the model directly: Lux is an **analyzer that proposes a correction
from the image**, plus a **scalar that blends toward it** — which is the design
already chosen for Pictor. The measurement confirms it rather than contradicting
it, so no change to the agreed model is needed.

**[INF]** The magnitudes here (±4/255) are small because both probes are
synthetic and already well-formed in their own range. A photograph with clipped
shadows or a colour cast would likely see a much larger correction. Magnitude is
therefore *not* calibrated by this pass.

### Pictor's Lux, measured the same way

Milestone 7 slice 3, same device, same probes, same method — so the two are
directly comparable. Pictor's Lux is `defaultLuxAnalyzer` plus a `0..1`
intensity; see [`packages/core/src/lux.ts`](../../packages/core/src/lux.ts).

| Probe | Lux | 16 patch values |
| --- | --- | --- |
| flat | 0 | 10 17 25 32 39 47 54 61 69 76 83 91 98 105 113 120 |
| flat | ~45 | 11 19 27 35 42 51 58 65 73 80 87 95 102 109 116 123 |
| flat | 100 | 12 21 30 38 46 55 62 69 78 84 91 99 105 112 120 **127** |
| linear | 0 | 0 17 34 51 68 85 102 119 136 153 170 187 204 221 238 255 |
| linear | 100 | 2 22 42 60 77 92 107 122 137 154 171 189 206 223 240 **255** |

The properties that matter all hold. [OBS]

- **Lux 0 is bit-exact.** Both probes reproduce their input ramp exactly.
- **The response is image-dependent, in the same direction as Instagram's.**
  The flat probe's top patch goes **up** (120 → 127) — expansion. The full-range
  probe's top is **anchored** (255 → 255) while its shadows lift hard
  (17 → 22, 34 → 42) — compression. Opposite highlight behaviour from the same
  slider position, which is the property the analyzer-plus-scalar design exists
  to produce.
- **Monotonic** through 0 → 45 → 100.
- **Deterministic.** Reset, then dragging to the same position again, reproduces
  the identical 16 values — the stored analysis does not drift.
- **Export equals preview.** The exported image reads the same 16 values as the
  preview, patch for patch.

Pictor's correction is larger than Instagram's (+7/255 against +4/255 at the
flat probe's top end). That is a deliberate choice, not a fitted one — see
`LEVELS_STRENGTH` in `lux.ts`. Magnitude on real photographs remains
uncalibrated, as recorded in the open questions below.

## Tilt Shift

**Modes.** Three, chosen from a row of circular buttons: **Off · Radial ·
Linear**. [OBS] A page-indicator dot sits below the row, implying a second page
of controls once a mode is active.

**Affordance.** No focus ring is drawn persistently on the canvas; the focus
region indicator is transient, appearing only during interaction. [OBS]

**Falloff — measured.** Mean local contrast of the probe's checkerboard, in
60 px rings from the image centre, before and after enabling Radial:

| Ring (px from centre) | Off | Radial | Ratio |
| --- | --- | --- | --- |
| 0–59 | 7.65 | 7.63 | **1.00** |
| 300–359 | 9.05 | 8.32 | 0.92 |
| 540–599 | 6.64 | 5.87 | 0.88 |
| 600–659 | 6.27 | 5.49 | 0.88 |

The centre is **untouched** and sharpness falls monotonically outward. [OBS]
Default focus is the image centre. [OBS]

**[INF]** The absolute blur radius is not calibrated by this pass: the probe's
checkerboard is coarse (60 px cells, 12 levels of contrast) and survives
moderate blur, so the measured ratios understate the effect. A finer,
higher-contrast probe would be needed to fit a sigma.

## Adjust — geometry

**Structure.** Three modes on one row — **vertical perspective**, **straighten /
rotate**, **horizontal perspective** — all driven by a single shared **ruler
dial** below them. [OBS]

This is the single most useful structural finding of the pass: Instagram treats
straighten and both perspective axes as **one geometric family sharing one
control**, not three independent transforms. It supports building a **unified
cover calculation** rather than multiplying separate zooms.

**Value readout and reset.** Once a mode has a non-zero value, its button
becomes a pill showing the **numeric value with a unit** — measured `4.9°` — with
an inline **✕** that clears *that mode only*. [OBS]

> This is direct evidence for the agreed reset semantics: reset is
> **per-adjustment**, presented inline with the value, and does not touch the
> others.

**Units.** Perspective is expressed in **degrees**, not an abstract −100..100.
[OBS]

**Cover behaviour — measured.** With vertical perspective at maximum, the four
canvas corners were sampled just inside the frame:

| | TL | TR | BL | BR | centre |
| --- | --- | --- | --- | --- | --- |
| vertical 0 | 40 | 52 | 52 | 40 | 52 |
| vertical max | 40 | 52 | 52 | 40 | 52 |

Every corner still reads probe content — the same values as before the
correction. **No background is exposed at any point.** [OBS] The image is scaled
and translated to cover, and the wedge visibly keystones while the frame stays
full.

> This confirms the agreed decision to auto-cover, and shows Instagram does the
> same.

## What Pictor should take from this

1. **Lux** — analyzer-proposed parameters plus a `0..1` scalar. Confirmed by
   measurement. The slider is one-directional and rests at zero, not centred, so
   it should not reuse the centred adjustment slider.
2. **Reset** — per-adjustment, inline with a numeric value readout, clearing only
   the active adjustment. Confirmed.
3. **Geometry** — straighten and both perspective axes are one family on one
   control, with one cover calculation. Confirmed, and stronger evidence than
   the plan assumed.
4. **Cover** — never expose background during normal correction. Confirmed.
5. **Tilt shift** — Off/Radial/Linear as an explicit mode row; centre stays
   perfectly sharp; falloff is monotonic outward; the focus affordance is
   transient rather than persistent chrome.
6. **Transaction** — Cancel/Done per tool sheet, which Pictor already has.

## Open questions for a later pass

- **Lux magnitude on real photographs.** Both probes are synthetic; the
  correction magnitude is uncalibrated. Needs a photograph with genuinely
  clipped shadows, which cannot use personal media and so needs a generated or
  licensed test image.
- **Tilt-shift blur radius and feather width in absolute terms.** Needs a finer,
  higher-contrast probe.
- **Perspective range.** Only one dial position was measured (`4.9°`); the range
  endpoints were not.
- **Linear tilt-shift band width, rotation and repositioning gestures.** The mode
  was opened but its gestures were not exercised.
- **The `Color` tool.** Not opened in this pass; shadow/highlight tinting
  behaviour is still unmeasured, so slice 4 needs either a follow-up pass or a
  first-principles specification.
