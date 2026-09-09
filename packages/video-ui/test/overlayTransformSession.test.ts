import { describe, expect, it } from 'vitest'
import {
  PLACEMENT_BOUND,
  clampOverlayTransform,
  commitOverlayTransform,
  draftOverlayTransform,
  overlayTransformChanged,
  type OverlayTransform,
} from '../src/overlayTransformSession'

/**
 * The transform gesture, without a finger.
 *
 * The cases that matter are the ones where "obviously nothing happened" and
 * "something happened that produced the same numbers" have to be told apart,
 * because only one of them is allowed to write to the document.
 */

const ANCHOR: OverlayTransform = { x: 0.5, y: 0.5, scale: 1, rotation: 0 }
const PREVIEW = { previewWidth: 400, previewHeight: 800 }

const draft = (over: Partial<Parameters<typeof draftOverlayTransform>[0]> = {}) =>
  draftOverlayTransform({
    anchor: ANCHOR,
    translationX: 0,
    translationY: 0,
    scaleFactor: 1,
    rotationDelta: 0,
    ...PREVIEW,
    ...over,
  })

describe('the draft a live gesture shows', () => {
  it('normalises translation by the preview, not the device', () => {
    // Half the preview across is half the canvas across, at any resolution.
    expect(draft({ translationX: 200 }).x).toBeCloseTo(1.0, 6)
    expect(draft({ translationY: 400 }).y).toBeCloseTo(1.0, 6)
  })

  it('applies scale and rotation relative to the anchor', () => {
    const anchor = { x: 0.5, y: 0.5, scale: 2, rotation: 0.25 }
    const d = draftOverlayTransform({
      anchor,
      translationX: 0,
      translationY: 0,
      scaleFactor: 1.5,
      rotationDelta: 0.1,
      ...PREVIEW,
    })
    expect(d.scale).toBeCloseTo(3, 6)
    expect(d.rotation).toBeCloseTo(0.35, 6)
  })

  it('returns the anchor when the preview has no area', () => {
    // A real frame during layout. Dividing by zero would place the overlay at
    // infinity and the clamp would then park it on a bound.
    const d = draft({ translationX: 100, previewWidth: 0, previewHeight: 0 })
    expect(d.x).toBe(ANCHOR.x)
    expect(d.y).toBe(ANCHOR.y)
  })

  it('preserves fields the gesture does not touch', () => {
    const anchor = { ...ANCHOR, flipX: true }
    expect(draftOverlayTransform({ anchor, translationX: 10, translationY: 0, scaleFactor: 1, rotationDelta: 0, ...PREVIEW }).flipX).toBe(true)
  })
})

describe('clamping to the rules that already exist, and no others', () => {
  it('allows placement well outside 0..1', () => {
    // Text half off the frame is a composition choice the format allows. A
    // gesture that clamped to 0..1 would make it unreachable.
    expect(clampOverlayTransform({ ...ANCHOR, x: -0.4 }, ANCHOR).x).toBe(-0.4)
    expect(clampOverlayTransform({ ...ANCHOR, y: 1.6 }, ANCHOR).y).toBe(1.6)
  })

  it('stops at the bound the validator enforces', () => {
    expect(clampOverlayTransform({ ...ANCHOR, x: 99 }, ANCHOR).x).toBe(PLACEMENT_BOUND)
    expect(clampOverlayTransform({ ...ANCHOR, y: -99 }, ANCHOR).y).toBe(-PLACEMENT_BOUND)
  })

  it('keeps scale positive, and imposes no upper limit', () => {
    expect(clampOverlayTransform({ ...ANCHOR, scale: 0 }, ANCHOR).scale).toBeGreaterThan(0)
    expect(clampOverlayTransform({ ...ANCHOR, scale: -3 }, ANCHOR).scale).toBeGreaterThan(0)
    expect(clampOverlayTransform({ ...ANCHOR, scale: 500 }, ANCHOR).scale).toBe(500)
  })

  it('falls back to the anchor for non-finite values rather than clamping them', () => {
    /*
      NaN arrives from a degenerate pinch — two fingers reported at the same
      point. Clamping it would move the overlay to a bound, which looks like the
      app throwing the text across the screen for no reason.
    */
    const c = clampOverlayTransform({ x: NaN, y: Infinity, scale: NaN, rotation: NaN }, ANCHOR)
    expect(c.x).toBe(ANCHOR.x)
    expect(c.scale).toBe(ANCHOR.scale)
    expect(c.rotation).toBe(ANCHOR.rotation)
    // Infinity is finite-checked too, so it lands on the anchor, not the bound.
    expect(c.y).toBe(ANCHOR.y)
  })
})

describe('what reaches the document', () => {
  it('commits one transform for a real move', () => {
    const moved = draft({ translationX: 40 })
    const commit = commitOverlayTransform({ anchor: ANCHOR, draft: moved })
    expect(commit).not.toBeNull()
    expect(commit!.x).toBeCloseTo(0.6, 6)
  })

  it('dispatches nothing for a cancelled gesture', () => {
    const moved = draft({ translationX: 120 })
    expect(commitOverlayTransform({ anchor: ANCHOR, draft: moved, cancelled: true })).toBeNull()
  })

  it('dispatches nothing when the drag returned to its anchor', () => {
    /*
      The case a naive implementation gets wrong. Something *did* happen — the
      overlay moved across the screen and came back — but the document's
      transform is identical, and `overlay/patch` would still build a new object
      and make a history entry. Undo would then appear to do nothing.
    */
    const returned = draft({ translationX: 0 })
    expect(commitOverlayTransform({ anchor: ANCHOR, draft: returned })).toBeNull()
  })

  it('dispatches nothing for a zero-distance pan', () => {
    expect(commitOverlayTransform({ anchor: ANCHOR, draft: { ...ANCHOR } })).toBeNull()
  })

  it('dispatches nothing for movement below a fraction of a pixel', () => {
    // Sub-epsilon jitter from a resting finger is not an edit.
    const jitter = { ...ANCHOR, x: ANCHOR.x + 1e-9 }
    expect(commitOverlayTransform({ anchor: ANCHOR, draft: jitter })).toBeNull()
  })

  it('commits a rotation with no translation', () => {
    const rotated = draft({ rotationDelta: 0.3 })
    const commit = commitOverlayTransform({ anchor: ANCHOR, draft: rotated })
    expect(commit?.rotation).toBeCloseTo(0.3, 6)
    expect(commit?.x).toBeCloseTo(ANCHOR.x, 6)
  })

  it('clamps on the way out, so a commit is always valid', () => {
    const far = draft({ translationX: 100_000 })
    const commit = commitOverlayTransform({ anchor: ANCHOR, draft: far })
    expect(commit!.x).toBe(PLACEMENT_BOUND)
  })

  it('refuses a gesture that ended non-finite', () => {
    // Clamped back to the anchor, which then reads as unchanged: nothing.
    const broken = { ...ANCHOR, scale: NaN, x: NaN }
    expect(commitOverlayTransform({ anchor: ANCHOR, draft: broken })).toBeNull()
  })
})

describe('the change test itself', () => {
  it('sees each axis independently', () => {
    expect(overlayTransformChanged({ ...ANCHOR, x: 0.51 }, ANCHOR)).toBe(true)
    expect(overlayTransformChanged({ ...ANCHOR, y: 0.51 }, ANCHOR)).toBe(true)
    expect(overlayTransformChanged({ ...ANCHOR, scale: 1.01 }, ANCHOR)).toBe(true)
    expect(overlayTransformChanged({ ...ANCHOR, rotation: 0.01 }, ANCHOR)).toBe(true)
    expect(overlayTransformChanged({ ...ANCHOR }, ANCHOR)).toBe(false)
  })
})
