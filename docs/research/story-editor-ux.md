# Story editor UX research

Empirical study of the Instagram Android Story composer, performed to calibrate
Pictor's Story interaction layer (Milestone 1).

**Purpose.** Match the *interaction model* — gesture semantics, thresholds,
feedback, transitions. Pictor does not copy Instagram trademarks, icons, fonts,
sticker artwork or filter names. Everything shipped in Pictor is original.

## Method

| | |
| --- | --- |
| Device | Pixel 7 (`panther`), Android 16, 1080×2400 px, density 2.625 |
| App | Instagram for Android, observed 2026-08-26 |
| Capture | `adb exec-out screencap`, `adb shell screenrecord` + `ffmpeg` frame extraction |
| Single-touch input | `MotionEvent` injection via `app_process` (`InputManagerGlobal.injectInputEvent`) |
| Multi-touch input | Same, two synthesised pointers |
| Measurement | Least-squares similarity fit over four uniquely-coloured landmarks in a generated probe image; connected-component + PCA for overlay layers |

All coordinates below are **physical screen pixels** on this device unless
stated otherwise. Divide by 2.625 for dp.

Two labels are used throughout:

- **[OBS]** — directly observed and, where a number is given, measured from
  pixels.
- **[INF]** — inference or received knowledge, *not* confirmed in this session.

### Injection fidelity limit (important)

Synthetic pointers drove single-finger drags, taps and the **base media**
pinch-zoom successfully. They did **not** drive Instagram's *overlay layer*
scale/rotate handlers: three strategies (simultaneous pointers, staggered
pointers with a settled first press, and engage-drag-then-land-second-finger)
all produced zero scale change on a sticker whose single-finger drag worked in
the same session.

Therefore **layer focal-pinch, layer rotation, and rotation snapping are marked
[INF] and still need a real-finger pass**. This does not block implementation:
the Milestone 1 brief specifies the required behaviour independently.

## Canvas and media

| Property | Finding |
| --- | --- |
| Canvas | [OBS] Full-bleed 9:16 card with rounded corners, ≈1080×1920 px, top edge y≈136 |
| Initial fit of 4:5 media | [OBS] Fitted to canvas **width** (scale 1.000, rotation 0.00°), centred; letterbox remains — *not* cover-cropped |
| Letterbox fill | [OBS] Vertical gradient derived from the media (sampled (63,206,207) near the top, (50,149,152) near the bottom for a white/cyan probe) — a blurred/averaged extension, not a solid colour |
| One-finger drag on media | [OBS] **No effect.** Transform identical before/after (scale 0.9991, centre (538.1,1096.2) both times) |
| Two-finger pinch on media | [OBS] Zooms. Progressive during the gesture (measured 1.0992 → 1.1436 mid-gesture) and **persists on release** — no spring-back to fit |
| Media zoom clamp | [OBS] Not clamped to "cover"; zoomed well past the point where the media covers the canvas |

**Implication for Pictor.** The Story base media wants *fit-to-width with a
derived background fill*, and a media pinch that is independent of overlay
gestures. This differs from the Post profile, where the base photo uses the
bounded crop surface.

## Overlay layers (text and stickers)

### Selection

| Behaviour | Finding |
| --- | --- |
| Persistent selection chrome | [OBS] **None.** After committing a text layer or adding a sticker there is no bounding box, no handles, no dashed outline |
| Grab model | [OBS] Direct manipulation — touch a layer and it moves; no select-then-drag step |
| Overlapping layers | [OBS] Top-most layer under the finger wins. With a text layer rendered above a sticker at the same point, dragging grabbed the text and left the sticker untouched |
| Pickup feedback | [OBS] The grabbed layer scales down ≈5% while held (measured 322.1 → 306.1 px on its long axis) and returns on release |

### One-finger drag

| Property | Finding |
| --- | --- |
| Engagement threshold | [OBS] ≈24 px (≈9 dp) of finger travel before the layer moves, and it is **not** compensated afterwards — a 300 px finger move settles the layer 276 px |
| Follow behaviour | [OBS] The layer **eases** toward the finger rather than tracking rigidly. With a 120 ms hold before release the layer lagged ≈95 px; with a 4000 ms hold it converged to exactly finger-travel-minus-slop |
| Composer UI during drag | [OBS] Tool rail, caption field, share bar and back button are **all hidden**, replaced by the delete target |

Measured drags (finger delta → settled layer delta):

| Finger delta | Layer delta | Hold |
| --- | --- | --- |
| +200 px x | +107.0 px | 120 ms (not settled) |
| −400 px x | −304.2 px | 120 ms (not settled) |
| +300 px x | +276.2 px | 4000 ms (settled; deficit = 23.8 px ≈ slop) |

### Centre snapping and guides

| Property | Finding |
| --- | --- |
| Vertical centre guide | [OBS] A thin cyan line at canvas centre-x, spanning the **full canvas height**, appears while the layer is aligned. Measured at x = 538–541, canvas centre = 540 |
| Guide absent | [OBS] No guide with the layer centred at x = 312.5 (far off) or at x = 559.2 (19 px off centre) |
| Snap threshold | [OBS] Between ~6 px and ~13 px (guide present at ≈6 px error, absent at 19 px). Tight — roughly 2–5 dp |
| Horizontal centre guide | [OBS] Not observed at 13 px vertical error. Existence unconfirmed |
| Rotation snapping | [INF] Snapping to 0°/90°/180°/270° with haptic feedback is the expected behaviour; **not reproducible with synthetic input this session** |

### Drag to delete

| Property | Finding |
| --- | --- |
| Target | [OBS] Circular ring with a trash glyph plus the label "Drag to Delete", at canvas bottom centre ≈ (539, 1945) |
| Appears | [OBS] As soon as a layer drag begins, replacing the normal composer UI |
| Idle state | [OBS] Outline ring only, radius ≈60 px |
| Active/hover state | [OBS] Ring enlarges (≈74 px) and fills; **the dragged layer shrinks dramatically and is drawn inside the target** |
| Commit | [OBS] Releasing over the target deletes the layer; the composer UI restores immediately |
| Escape | [INF] Dragging away from the target before release should cancel deletion — behaviour consistent with the hover state but not explicitly tested |
| Undo | [OBS] **No undo affordance exists** in the composer. Deletion is final |

Pictor keeps a full history stack, so Pictor's delete is undoable — a
deliberate superset of the observed behaviour.

## Text

| Property | Finding |
| --- | --- |
| Entry | [OBS] `Aa` in the right-hand tool rail, or tap an existing text layer to re-edit |
| Editing surface | [OBS] Canvas dims; the layer is laid out above the keyboard during editing and returns to its canvas position on Done |
| Size control | [OBS] **Vertical slider pinned to the left edge**, knob roughly mid-track by default |
| Font selection | [OBS] Horizontally scrolling pills — Modern (default), Classic, Signature, … Selected pill is filled |
| Style toolbar | [OBS] Six controls: size/style `Aa`, colour wheel, an effect glyph, outline/glow, alignment, and a fill toggle (`A` on a solid chip) |
| Fill modes | [OBS] Toggling fill wraps the text in a solid rounded box (observed black box behind white glyphs) |
| Extras | [OBS] Mention and Location shortcuts sit directly below the toolbar |
| Commit | [OBS] "Done" top-right; the layer becomes a normal draggable overlay |
| Colour eyedropper | [INF] Available behind the colour control; not exercised |

## Stickers

| Property | Finding |
| --- | --- |
| Tray | [OBS] Bottom sheet with a drag handle and a **Search** field |
| Interactive stickers | [OBS] Chip grid: Location, Mention, Music, Add Yours, Frames, Photostrip, GIF, Cutouts, Photo, Questions, Notify, Avatar, Poll, emoji-slider, Link, Hashtag, Countdown, Food Orders |
| Graphic stickers | [OBS] Below the chips — clock, temperature, engagement-count and artwork stickers |
| Insertion | [OBS] Tapping inserts at canvas centre at a default size and dismisses the tray |
| Z-order on insert | [OBS] The pre-existing text layer rendered **above** the newly inserted sticker. Whether this is "text always on top" or an insert-below rule is unconfirmed |

## Session lifecycle

| Property | Finding |
| --- | --- |
| Discard | [OBS] Back → sheet titled "Discard edits?" with **Discard** (destructive red) / **Save draft** / **Keep editing** |
| Edit scope | [OBS] A base-media pinch alone is enough to trigger the discard prompt, so media transform counts as an edit |
| Create mode | [OBS] Text-only Story over a generated gradient; after committing, the text behaves as an ordinary overlay layer in the standard composer |

## What Pictor should take from this

1. **Direct manipulation, no selection chrome.** Grab the top-most layer under
   the finger. Do not require a select-then-drag step and do not paint a
   persistent bounding box.
2. **Transient UI during a gesture.** Hide the editing chrome and show the
   delete target for the duration of the drag.
3. **Delete target with a distinct hover state**, and delete only on release
   over it — with Pictor adding undo, which Instagram lacks.
4. **Tight centre snapping with a full-height guide line**, not a loose one.
   Pictor's current `CENTER_SNAP_THRESHOLD` of 0.02 normalized (≈21 px on a
   1080-wide canvas) is close but slightly loose; it should be configurable.
5. **Rigid 1:1 tracking is preferable to Instagram's easing.** The observed
   ≈24 px uncompensated slop and the lag are artefacts worth *not* copying —
   Pictor should compensate slop so the layer stays under the finger.
6. **Media fit-to-width with a derived background fill** for the Story profile,
   distinct from the Post crop surface.

## Open questions for a real-finger pass

These need a human on the device; synthetic pointers cannot drive them.

1. Focal pinch on an overlay layer — does the point under the fingers stay put?
2. Rotation — free rotation, and does it snap at 0/90/180/270? At what angle
   does it engage and release (hysteresis)?
3. Simultaneity — can pan, pinch and rotate compose in one gesture?
4. Pointer transitions — lifting one finger of a two-finger gesture: does the
   layer jump?
5. Min/max scale limits for overlays.
6. Whether dragging off the delete target before release reliably cancels.
