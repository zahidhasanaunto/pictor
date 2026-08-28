import { describe, expect, it } from 'vitest'
import {
  composeMediaGesture,
  doubleTapMediaTransform,
  mediaConfigFromProfile,
  mediaFitScale,
  mediaPanBounds,
  mediaScaleLimits,
  POST_PROFILE,
  STORY_PROFILE,
  type ResolvedMediaConfig,
  type Size,
  type Transform,
} from '../src'

/**
 * Extended base-photo zoom-out.
 *
 * The gesture machinery — focal pinch, resistance, settling, pointer-count
 * rebasing — was built and device-verified in milestone 5 and is deliberately
 * untouched. What changed is one number: the Story floor is now 30% of the
 * fitted scale instead of the fit itself.
 *
 * So these tests are about the *consequences* of moving that floor, and about
 * the one thing that could quietly invalidate it: the fitted scale depends on
 * rotation, so the floor moves as the photo turns.
 */

const CANVAS: Size = { width: 1080, height: 1920 }
const PORTRAIT: Size = { width: 1080, height: 1440 }
const LANDSCAPE: Size = { width: 1920, height: 1080 }
const SQUARE: Size = { width: 1200, height: 1200 }

const story = () => mediaConfigFromProfile(STORY_PROFILE.interaction?.media)

const at = (over: Partial<Transform> = {}): Transform => ({
  x: 0.5,
  y: 0.5,
  scale: 1,
  rotation: 0,
  ...over,
})

const idle = (over = {}) => ({
  pan: { x: 0, y: 0 },
  scale: 1,
  rotation: 0,
  focal: { x: 0.5, y: 0.5 },
  ...over,
})

describe('the Story floor is 0.3x the fitted scale', () => {
  it('is what the profile resolves to', () => {
    expect(story().minScaleFactor).toBe(0.3)
  })

  it.each([
    ['portrait', PORTRAIT],
    ['landscape', LANDSCAPE],
    ['square', SQUARE],
  ])('holds for a %s source', (_label, intrinsic) => {
    const config = story()
    const fit = mediaFitScale(intrinsic, CANVAS, config.fit)
    const limits = mediaScaleLimits(intrinsic, CANVAS, config)
    expect(limits.min).toBeCloseTo(fit * 0.3, 10)
    expect(limits.max).toBe(config.maxScale)
  })

  it('is the same 0.3 for every aspect, because a width fit is always scale 1', () => {
    // Worth stating rather than assuming, and it corrects the specification:
    // under `fit: 'width'` the fitted scale is *exactly* 1 whatever the source
    // aspect, because the renderer normalizes a layer's natural width to one
    // document-width unit. So the Story floor is a constant, not a computation.
    const config = story()
    for (const intrinsic of [PORTRAIT, LANDSCAPE, SQUARE]) {
      expect(mediaFitScale(intrinsic, CANVAS, config.fit)).toBe(1)
      expect(mediaScaleLimits(intrinsic, CANVAS, config).min).toBeCloseTo(0.3, 10)
    }
  })

  it('stays configurable — a host that wants the fit as the floor still gets it', () => {
    const pinned = mediaConfigFromProfile({ ...STORY_PROFILE.interaction?.media, minScaleFactor: 1 })
    const fit = mediaFitScale(PORTRAIT, CANVAS, pinned.fit)
    expect(mediaScaleLimits(PORTRAIT, CANVAS, pinned).min).toBeCloseTo(fit, 10)
  })
})

describe('Post crop behaviour is untouched', () => {
  it('the Post profile declares no media interaction at all', () => {
    // Post uses the bounded crop surface, a different path entirely. The change
    // must not reach it.
    expect(POST_PROFILE.interaction?.media).toBeUndefined()
  })

  it('and the general default still pins the fit as the floor', () => {
    // Only the Story profile opts in; anything that says nothing is unchanged.
    expect(mediaConfigFromProfile(undefined).minScaleFactor).toBe(1)
    expect(mediaConfigFromProfile({}).minScaleFactor).toBe(1)
  })
})

describe('rotation does not invalidate the floor', () => {
  it('leaves the Story floor unchanged, because a width fit ignores rotation', () => {
    // The specification flagged a risk that turned out not to apply here: a
    // width fit is scale 1 at any angle, so rotating cannot move the floor.
    const config = story()
    for (const rotation of [0, 0.2, Math.PI / 4, Math.PI / 2, -0.9]) {
      expect(mediaScaleLimits(LANDSCAPE, CANVAS, config, rotation).min).toBeCloseTo(0.3, 10)
    }
  })

  it('but genuinely tracks rotation under a cover fit, where it does matter', () => {
    // The risk is real for the other fits, and the machinery already handles it:
    // `composeMediaGesture` recomputes the limits from the *live* rotation every
    // frame rather than capturing them at gesture start. Asserted here so a
    // profile that switches fit is covered before it exists.
    const cover: ResolvedMediaConfig = { ...story(), fit: 'cover' }
    const upright = mediaScaleLimits(LANDSCAPE, CANVAS, cover, 0).min
    const turned = mediaScaleLimits(LANDSCAPE, CANVAS, cover, Math.PI / 4).min
    expect(turned).not.toBeCloseTo(upright, 4)
    for (const rotation of [0, 0.4, Math.PI / 4, Math.PI / 2]) {
      const fit = mediaFitScale(LANDSCAPE, CANVAS, 'cover', rotation)
      expect(mediaScaleLimits(LANDSCAPE, CANVAS, cover, rotation).min).toBeCloseTo(fit * 0.3, 10)
    }
  })

  it('settles onto the floor even when the same gesture also rotates', () => {
    const config = story()
    const rotation = Math.PI / 4
    const floorAfter = mediaScaleLimits(LANDSCAPE, CANVAS, config, rotation).min
    // Ask for far less than any floor while also rotating, then settle.
    const settled = composeMediaGesture(
      at({ scale: mediaFitScale(LANDSCAPE, CANVAS, config.fit) }),
      idle({ scale: 0.01, rotation }),
      CANVAS,
      LANDSCAPE,
      config,
      true,
    )
    expect(settled.scale).toBeCloseTo(floorAfter, 10)
  })
})

describe('resistance below the floor, then settling onto it', () => {
  const config = story()
  const fit = mediaFitScale(PORTRAIT, CANVAS, config.fit)
  const floor = fit * 0.3

  it('allows going under the floor during the gesture, but resists', () => {
    const live = composeMediaGesture(at({ scale: fit }), idle({ scale: 0.1 }), CANVAS, PORTRAIT, config, false)
    const requested = fit * 0.1
    expect(live.scale).toBeGreaterThan(requested) // resisted, not free
    expect(live.scale).toBeLessThan(floor) // but it does give
  })

  it('settles exactly onto the floor, never past it', () => {
    const settled = composeMediaGesture(at({ scale: fit }), idle({ scale: 0.1 }), CANVAS, PORTRAIT, config, true)
    expect(settled.scale).toBeCloseTo(floor, 10)
  })

  it('leaves a scale inside the range untouched by either', () => {
    const inside = fit * 0.5
    for (const settle of [false, true]) {
      const result = composeMediaGesture(at({ scale: fit }), idle({ scale: 0.5 }), CANVAS, PORTRAIT, config, settle)
      expect(result.scale).toBeCloseTo(inside, 10)
    }
  })

  it('still resists and settles at the top of the range', () => {
    const live = composeMediaGesture(at({ scale: fit }), idle({ scale: 100 }), CANVAS, PORTRAIT, config, false)
    expect(live.scale).toBeGreaterThan(config.maxScale)
    const settled = composeMediaGesture(at({ scale: fit }), idle({ scale: 100 }), CANVAS, PORTRAIT, config, true)
    expect(settled.scale).toBeCloseTo(config.maxScale, 10)
  })
})

describe('the focal point stays under the fingers while zooming out', () => {
  it.each([
    ['portrait', PORTRAIT],
    ['landscape', LANDSCAPE],
    ['square', SQUARE],
  ])('for a %s source', (_label, intrinsic) => {
    // Stated as the property a user perceives: whatever part of the *image* was
    // under the fingers is still under them afterwards. In image space that is
    // (focal - centre) / scale, and it must not change.
    const config = story()
    const base = at({ scale: mediaFitScale(intrinsic, CANVAS, config.fit), x: 0.42, y: 0.61 })
    const focal = { x: 0.3, y: 0.8 }
    const next = composeMediaGesture(base, idle({ scale: 0.4, focal }), CANVAS, intrinsic, config, true)

    const aspect = CANVAS.height / CANVAS.width
    const before = {
      x: (focal.x - base.x) / base.scale,
      y: ((focal.y - base.y) * aspect) / base.scale,
    }
    const after = {
      x: (focal.x - next.x) / next.scale,
      y: ((focal.y - next.y) * aspect) / next.scale,
    }
    expect(after.x).toBeCloseTo(before.x, 6)
    expect(after.y).toBeCloseTo(before.y, 6)
  })
})

describe('a shrunken photo is still freely positionable', () => {
  it('pan bounds stay the full canvas at the floor', () => {
    // Pinning the photo to keep the canvas covered was measured in milestone 5
    // to feel like it was fighting the finger, and matters more once the photo
    // is deliberately smaller than the canvas.
    const config = story()
    const floor = mediaScaleLimits(PORTRAIT, CANVAS, config).min
    expect(mediaPanBounds(PORTRAIT, CANVAS, floor, 0)).toEqual({
      minX: 0,
      maxX: 1,
      minY: 0,
      maxY: 1,
    })
  })

  it('a pan at the floor is not clawed back by settling', () => {
    const config = story()
    const floor = mediaScaleLimits(PORTRAIT, CANVAS, config).min
    const moved = composeMediaGesture(
      at({ scale: floor }),
      idle({ pan: { x: 0.2, y: -0.3 } }),
      CANVAS,
      PORTRAIT,
      config,
      true,
    )
    expect(moved.x).toBeCloseTo(0.7, 6)
    expect(moved.y).toBeCloseTo(0.2, 6)
  })
})

describe('double-tap still cycles predictably', () => {
  const config = story()

  it('returns a zoomed-out photo to the fit', () => {
    const fit = mediaFitScale(PORTRAIT, CANVAS, config.fit)
    const zoomedOut = at({ scale: fit * 0.3, x: 0.2, y: 0.9 })
    const next = doubleTapMediaTransform(zoomedOut, CANVAS, PORTRAIT, config, { x: 0.5, y: 0.5 })
    expect(next.scale).toBeCloseTo(fit, 10)
    expect(next).toMatchObject({ x: 0.5, y: 0.5 })
  })

  it('zooms in from the fit, as before', () => {
    const fit = mediaFitScale(PORTRAIT, CANVAS, config.fit)
    const next = doubleTapMediaTransform(at({ scale: fit }), CANVAS, PORTRAIT, config, { x: 0.5, y: 0.5 })
    expect(next.scale).toBeCloseTo(fit * config.doubleTapScale, 6)
  })

  it('is a two-state cycle: out then in returns to the fit', () => {
    const fit = mediaFitScale(PORTRAIT, CANVAS, config.fit)
    const focal = { x: 0.5, y: 0.5 }
    const zoomedIn = doubleTapMediaTransform(at({ scale: fit }), CANVAS, PORTRAIT, config, focal)
    const back = doubleTapMediaTransform(zoomedIn, CANVAS, PORTRAIT, config, focal)
    expect(back.scale).toBeCloseTo(fit, 10)
  })
})
