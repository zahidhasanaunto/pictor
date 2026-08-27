import { describe, expect, it } from 'vitest'
import {
  composeMediaGesture,
  DEFAULT_MEDIA_CONFIG,
  doubleTapMediaTransform,
  initialMediaTransform,
  mediaConfigFromProfile,
  mediaFitScale,
  mediaPanBounds,
  mediaScaleLimits,
  rebaseMediaGesture,
  resolveMediaConfig,
  type MediaGestureInput,
  type ResolvedMediaConfig,
} from '../src/storyMedia'
import { IDENTITY, POST_PROFILE, STORY_PROFILE, type Size, type Transform } from '../src/types'
import { createDocumentFromSource } from '../src/document'
import { cropFitScale } from '../src/crop'

const CANVAS: Size = { width: 1080, height: 1920 }
const ASPECT = CANVAS.height / CANVAS.width

const PORTRAIT: Size = { width: 1080, height: 2400 }
const EXACT: Size = { width: 1080, height: 1920 }
const LANDSCAPE: Size = { width: 4000, height: 2250 }
const SQUARE: Size = { width: 1000, height: 1000 }
const HUGE: Size = { width: 12000, height: 9000 }

/** Config with resistance disabled, for testing composition in isolation. */
const RAW: ResolvedMediaConfig = { ...DEFAULT_MEDIA_CONFIG, resistance: 0 }

function input(over: Partial<MediaGestureInput> = {}): MediaGestureInput {
  return {
    pan: { x: 0, y: 0 },
    scale: 1,
    rotation: 0,
    focal: { x: 0.5, y: 0.5 },
    ...over,
  }
}

/**
 * On-canvas size of the media in document pixels. The image layer's natural
 * width is one document width, so `scale` is literally the fraction of canvas
 * width the media spans.
 */
function mediaBox(intrinsic: Size, scale: number) {
  const width = scale * CANVAS.width
  return { width, height: width * (intrinsic.height / intrinsic.width) }
}

/** Where a document point sits after a transform, in document-width units. */
function mapPoint(
  to: Transform,
  from: Transform,
  point: { x: number; y: number },
  aspect: number,
) {
  const ratio = to.scale / from.scale
  const d = to.rotation - from.rotation
  const dx = point.x - from.x
  const dy = (point.y - from.y) * aspect
  const cos = Math.cos(d)
  const sin = Math.sin(d)
  return {
    x: to.x + (dx * cos - dy * sin) * ratio,
    y: to.y + ((dx * sin + dy * cos) * ratio) / aspect,
  }
}

describe('fit-to-width placement', () => {
  it('spans exactly the canvas width whatever the aspect', () => {
    for (const intrinsic of [PORTRAIT, EXACT, LANDSCAPE, SQUARE, HUGE]) {
      const scale = mediaFitScale(intrinsic, CANVAS, 'width')
      expect(mediaBox(intrinsic, scale).width).toBeCloseTo(CANVAS.width, 6)
    }
  })

  it('never distorts: the on-canvas box keeps the source aspect', () => {
    for (const intrinsic of [PORTRAIT, LANDSCAPE, SQUARE, HUGE]) {
      const box = mediaBox(intrinsic, mediaFitScale(intrinsic, CANVAS, 'width'))
      expect(box.width / box.height).toBeCloseTo(intrinsic.width / intrinsic.height, 8)
    }
  })

  it('portrait media overflows vertically and stays pannable', () => {
    const t = initialMediaTransform(PORTRAIT, CANVAS, RAW)
    const box = mediaBox(PORTRAIT, t.scale)
    expect(box.height).toBeGreaterThan(CANVAS.height)
    const bounds = mediaPanBounds(PORTRAIT, CANVAS, t.scale, 0)
    expect(bounds.maxY).toBeGreaterThan(bounds.minY)
  })

  it('landscape media leaves canvas uncovered and stays pannable', () => {
    const t = initialMediaTransform(LANDSCAPE, CANVAS, RAW)
    const box = mediaBox(LANDSCAPE, t.scale)
    expect(box.height).toBeLessThan(CANVAS.height)
    const bounds = mediaPanBounds(LANDSCAPE, CANVAS, t.scale, 0)
    // The photo is shorter than the canvas, and the derived backdrop fills the
    // rest — so it can be positioned vertically. Pinning it here made every
    // drag pure rubber-band that sprang back, at the *default* Story fit.
    expect(bounds.maxY).toBeGreaterThan(bounds.minY)
    // it may travel until its edge meets the canvas edge, staying fully visible
    const travel = ((CANVAS.height - box.height) / CANVAS.height) / 2
    expect(bounds.maxY - 0.5).toBeCloseTo(travel, 10)
    expect(0.5 - bounds.minY).toBeCloseTo(travel, 10)
  })

  it('the default Story fit can actually be repositioned', () => {
    // the regression: at fit-to-width both axes were pinned, so the media tool's
    // headline interaction did nothing
    for (const source of [LANDSCAPE, SQUARE, PORTRAIT]) {
      const t = initialMediaTransform(source, CANVAS, RAW)
      const b = mediaPanBounds(source, CANVAS, t.scale, 0)
      expect(b.maxY - b.minY).toBeGreaterThan(0)
    }
  })

  it('travel is continuous through the covering/letterboxed crossover', () => {
    // an axis the media matches exactly cannot move without revealing a gap
    const exact = mediaPanBounds(EXACT, CANVAS, 1, 0)
    expect(exact.maxY - exact.minY).toBeCloseTo(0, 8)
    // and either side of it the freedom grows smoothly
    const under = mediaPanBounds(EXACT, CANVAS, 0.98, 0)
    const over = mediaPanBounds(EXACT, CANVAS, 1.02, 0)
    expect(under.maxY - under.minY).toBeGreaterThan(0)
    expect(over.maxY - over.minY).toBeGreaterThan(0)
    expect(under.maxY - under.minY).toBeCloseTo(over.maxY - over.minY, 3)
  })

  it('a letterboxed photo can be moved to either edge but no further', () => {
    const t = initialMediaTransform(LANDSCAPE, CANVAS, RAW)
    const b = mediaPanBounds(LANDSCAPE, CANVAS, t.scale, 0)
    const box = mediaBox(LANDSCAPE, t.scale)
    // at maxY the photo's bottom edge sits on the canvas bottom
    const bottom = b.maxY * CANVAS.height + box.height / 2
    expect(bottom).toBeCloseTo(CANVAS.height, 6)
    // at minY its top edge sits on the canvas top
    const top = b.minY * CANVAS.height - box.height / 2
    expect(top).toBeCloseTo(0, 6)
  })

  it('square media is centred', () => {
    const t = initialMediaTransform(SQUARE, CANVAS, RAW)
    expect(t.x).toBeCloseTo(0.5, 10)
    expect(t.y).toBeCloseTo(0.5, 10)
    expect(t.rotation).toBe(0)
  })

  it('media exactly matching the canvas covers it with no pan freedom', () => {
    const t = initialMediaTransform(EXACT, CANVAS, RAW)
    const bounds = mediaPanBounds(EXACT, CANVAS, t.scale, 0)
    expect(bounds.minX).toBeCloseTo(0.5, 8)
    expect(bounds.maxX).toBeCloseTo(0.5, 8)
    expect(bounds.minY).toBeCloseTo(0.5, 8)
    expect(bounds.maxY).toBeCloseTo(0.5, 8)
  })

  it('keeps document state normalized for very large sources', () => {
    const t = initialMediaTransform(HUGE, CANVAS, RAW)
    for (const value of [t.x, t.y, t.scale, t.rotation]) {
      expect(Number.isFinite(value)).toBe(true)
      // no intrinsic pixel dimension may leak into the document
      expect(Math.abs(value)).toBeLessThan(100)
    }
    expect(t.x).toBeCloseTo(0.5, 10)
    expect(t.y).toBeCloseTo(0.5, 10)
  })

  it('cover and contain remain available for non-Story profiles', () => {
    const cover = mediaFitScale(LANDSCAPE, CANVAS, 'cover')
    const contain = mediaFitScale(LANDSCAPE, CANVAS, 'contain')
    expect(mediaBox(LANDSCAPE, cover).height).toBeGreaterThanOrEqual(CANVAS.height - 1e-6)
    expect(mediaBox(LANDSCAPE, contain).height).toBeLessThanOrEqual(CANVAS.height + 1e-6)
    expect(cover).toBeGreaterThan(contain)
  })
})

describe('scale limits', () => {
  it('the fit is the floor, so media cannot shrink below the composition', () => {
    const limits = mediaScaleLimits(PORTRAIT, CANVAS, RAW, 0)
    expect(limits.min).toBeCloseTo(mediaFitScale(PORTRAIT, CANVAS, RAW.fit), 10)
  })

  it('honours a profile maximum', () => {
    const limits = mediaScaleLimits(PORTRAIT, CANVAS, { ...RAW, maxScale: 4 }, 0)
    expect(limits.max).toBe(4)
  })

  it('a minScaleFactor below 1 permits deliberate zoom-out', () => {
    const limits = mediaScaleLimits(PORTRAIT, CANVAS, { ...RAW, minScaleFactor: 0.5 }, 0)
    expect(limits.min).toBeCloseTo(mediaFitScale(PORTRAIT, CANVAS, RAW.fit) * 0.5, 10)
  })
})

describe('focal composition', () => {
  const base: Transform = { ...IDENTITY, x: 0.5, y: 0.5, scale: 1 }

  it('keeps the document point under the fingers during pinch', () => {
    const focal = { x: 0.7, y: 0.35 }
    const out = composeMediaGesture(
      base,
      input({ scale: 2.2, focal }),
      CANVAS,
      PORTRAIT,
      { ...RAW, maxScale: 12 },
    )
    const after = mapPoint(out, base, focal, ASPECT)
    expect(after.x).toBeCloseTo(focal.x, 8)
    expect(after.y).toBeCloseTo(focal.y, 8)
  })

  it('composes pan, pinch and rotation in one gesture', () => {
    const focal = { x: 0.45, y: 0.6 }
    const pan = { x: 0.03, y: -0.02 }
    const out = composeMediaGesture(
      base,
      input({ pan, scale: 1.8, rotation: 0.3, focal }),
      CANVAS,
      PORTRAIT,
      { ...RAW, maxScale: 12, rotationEnabled: true },
    )
    const after = mapPoint(out, base, focal, ASPECT)
    expect(after.x).toBeCloseTo(focal.x + pan.x, 8)
    expect(after.y).toBeCloseTo(focal.y + pan.y, 8)
    expect(out.rotation).toBeCloseTo(0.3, 10)
  })

  it('ignores rotation when the profile disables it', () => {
    const out = composeMediaGesture(
      base,
      input({ rotation: 1 }),
      CANVAS,
      PORTRAIT,
      { ...RAW, rotationEnabled: false },
    )
    expect(out.rotation).toBe(0)
  })

  it('an idle input is the identity', () => {
    const start: Transform = { ...IDENTITY, x: 0.5, y: 0.42, scale: 1.6, rotation: 0.2 }
    const out = composeMediaGesture(
      start,
      input({ focal: { x: 0.1, y: 0.9 } }),
      CANVAS,
      PORTRAIT,
      { ...RAW, maxScale: 12, rotationEnabled: true },
    )
    expect(out.x).toBeCloseTo(start.x, 10)
    expect(out.y).toBeCloseTo(start.y, 10)
    expect(out.scale).toBeCloseTo(start.scale, 10)
    expect(out.rotation).toBeCloseTo(start.rotation, 10)
  })
})

describe('pointer rebasing', () => {
  it('re-basing mid-gesture does not move the media', () => {
    const base: Transform = { ...IDENTITY, scale: 1 }
    const live = composeMediaGesture(
      base,
      input({ pan: { x: 0.02, y: 0.05 }, scale: 1.9, rotation: 0.2, focal: { x: 0.4, y: 0.6 } }),
      CANVAS,
      PORTRAIT,
      { ...RAW, maxScale: 12, rotationEnabled: true },
    )
    const next = rebaseMediaGesture(live, { x: 0.8, y: 0.2 })
    const after = composeMediaGesture(
      next.base,
      next.input,
      CANVAS,
      PORTRAIT,
      { ...RAW, maxScale: 12, rotationEnabled: true },
    )
    expect(after.x).toBeCloseTo(live.x, 10)
    expect(after.y).toBeCloseTo(live.y, 10)
    expect(after.scale).toBeCloseTo(live.scale, 10)
    expect(after.rotation).toBeCloseTo(live.rotation, 10)
  })

  it('continues from the new base afterwards', () => {
    const base: Transform = { ...IDENTITY, scale: 1 }
    const live = composeMediaGesture(base, input({ scale: 2 }), CANVAS, PORTRAIT, {
      ...RAW,
      maxScale: 12,
    })
    const next = rebaseMediaGesture(live, { x: 0.5, y: 0.5 })
    const moved = composeMediaGesture(
      next.base,
      { ...next.input, pan: { x: 0.05, y: 0 } },
      CANVAS,
      PORTRAIT,
      { ...RAW, maxScale: 12 },
    )
    expect(moved.x).toBeCloseTo(live.x + 0.05, 8)
    expect(moved.scale).toBeCloseTo(live.scale, 10)
  })

  it('clones so later mutation cannot alias the live transform', () => {
    const live: Transform = { ...IDENTITY, x: 0.3 }
    const next = rebaseMediaGesture(live, { x: 0.5, y: 0.5 })
    next.base.x = 0.99
    next.input.focal.x = 0.01
    expect(live.x).toBe(0.3)
  })
})

describe('rotation-aware pan bounds', () => {
  it('a quarter turn swaps which axis can travel', () => {
    const scale = mediaFitScale(PORTRAIT, CANVAS, 'width')
    const upright = mediaPanBounds(PORTRAIT, CANVAS, scale, 0)
    const turned = mediaPanBounds(PORTRAIT, CANVAS, scale, Math.PI / 2)
    // upright: taller than the canvas, so vertical travel only
    expect(upright.maxY - upright.minY).toBeGreaterThan(0)
    expect(upright.maxX - upright.minX).toBeCloseTo(0, 10)
    // turned: the long edge is now horizontal
    expect(turned.maxX - turned.minX).toBeGreaterThan(0)
  })

  it('bounds grow with scale', () => {
    let previous = 0
    for (const scale of [1, 1.5, 2, 4]) {
      const b = mediaPanBounds(PORTRAIT, CANVAS, scale, 0)
      const travel = b.maxX - b.minX
      expect(travel).toBeGreaterThanOrEqual(previous)
      previous = travel
    }
    expect(previous).toBeGreaterThan(0)
  })

  it('are symmetric about the centre', () => {
    const b = mediaPanBounds(PORTRAIT, CANVAS, 2, 0.3)
    expect(b.minX + b.maxX).toBeCloseTo(1, 10)
    expect(b.minY + b.maxY).toBeCloseTo(1, 10)
  })

  it('are sign-independent for rotation', () => {
    const a = mediaPanBounds(PORTRAIT, CANVAS, 2, 0.4)
    const b = mediaPanBounds(PORTRAIT, CANVAS, 2, -0.4)
    expect(a.minX).toBeCloseTo(b.minX, 12)
    expect(a.minY).toBeCloseTo(b.minY, 12)
  })
})

describe('resistance and settling', () => {
  const config: ResolvedMediaConfig = { ...DEFAULT_MEDIA_CONFIG, resistance: 0.35 }

  it('a live gesture may travel past the bounds', () => {
    const base: Transform = { ...IDENTITY, scale: 2 }
    const bounds = mediaPanBounds(PORTRAIT, CANVAS, 2, 0)
    const out = composeMediaGesture(
      base,
      input({ pan: { x: 0, y: 1 } }),
      CANVAS,
      PORTRAIT,
      config,
    )
    expect(out.y).toBeGreaterThan(bounds.maxY)
    expect(out.y).toBeLessThan(base.y + 1)
  })

  it('resistance is monotonic', () => {
    const base: Transform = { ...IDENTITY, scale: 2 }
    let previous = -Infinity
    for (const pan of [0.2, 0.25, 0.3, 0.5, 1]) {
      const out = composeMediaGesture(
        base,
        input({ pan: { x: 0, y: pan } }),
        CANVAS,
        PORTRAIT,
        config,
      )
      expect(out.y).toBeGreaterThan(previous)
      previous = out.y
    }
  })

  it('settling clamps back inside the bounds', () => {
    const base: Transform = { ...IDENTITY, scale: 2 }
    const bounds = mediaPanBounds(PORTRAIT, CANVAS, 2, 0)
    const settled = composeMediaGesture(
      base,
      input({ pan: { x: 0, y: 1 } }),
      CANVAS,
      PORTRAIT,
      config,
      true,
    )
    expect(settled.y).toBeCloseTo(bounds.maxY, 10)
  })

  it('settling clamps scale to the limits', () => {
    const base: Transform = { ...IDENTITY, scale: 1 }
    const limits = mediaScaleLimits(PORTRAIT, CANVAS, config, 0)
    const over = composeMediaGesture(base, input({ scale: 99 }), CANVAS, PORTRAIT, config, true)
    expect(over.scale).toBeCloseTo(limits.max, 10)
    const under = composeMediaGesture(base, input({ scale: 0.01 }), CANVAS, PORTRAIT, config, true)
    expect(under.scale).toBeCloseTo(limits.min, 10)
  })

  it('a settled transform is already within bounds, so settling twice is stable', () => {
    const base: Transform = { ...IDENTITY, scale: 2 }
    const once = composeMediaGesture(
      base,
      input({ pan: { x: 0.3, y: 0.4 } }),
      CANVAS,
      PORTRAIT,
      config,
      true,
    )
    const twice = composeMediaGesture(once, input(), CANVAS, PORTRAIT, config, true)
    expect(twice.x).toBeCloseTo(once.x, 10)
    expect(twice.y).toBeCloseTo(once.y, 10)
    expect(twice.scale).toBeCloseTo(once.scale, 10)
  })
})

describe('double tap', () => {
  const config: ResolvedMediaConfig = { ...DEFAULT_MEDIA_CONFIG, doubleTapScale: 2 }

  it('zooms in about the tapped point when at the fit', () => {
    const fit = initialMediaTransform(PORTRAIT, CANVAS, config)
    const focal = { x: 0.3, y: 0.7 }
    const out = doubleTapMediaTransform(fit, CANVAS, PORTRAIT, config, focal)
    expect(out.scale).toBeGreaterThan(fit.scale)
    const after = mapPoint(out, fit, focal, ASPECT)
    // the tapped point stays put, up to the pan clamp on each axis
    expect(after.x).toBeCloseTo(focal.x, 6)
  })

  it('returns to the initial fit on the second double tap', () => {
    const fit = initialMediaTransform(PORTRAIT, CANVAS, config)
    const zoomed = doubleTapMediaTransform(fit, CANVAS, PORTRAIT, config, { x: 0.3, y: 0.7 })
    const back = doubleTapMediaTransform(zoomed, CANVAS, PORTRAIT, config, { x: 0.9, y: 0.1 })
    expect(back.scale).toBeCloseTo(fit.scale, 8)
    expect(back.x).toBeCloseTo(fit.x, 8)
    expect(back.y).toBeCloseTo(fit.y, 8)
  })

  it('never exceeds the maximum scale', () => {
    const config4 = { ...config, maxScale: 1.5, doubleTapScale: 10 }
    const fit = initialMediaTransform(PORTRAIT, CANVAS, config4)
    const out = doubleTapMediaTransform(fit, CANVAS, PORTRAIT, config4, { x: 0.5, y: 0.5 })
    expect(out.scale).toBeCloseTo(1.5, 10)
  })

  it('lands within the pan bounds', () => {
    const fit = initialMediaTransform(PORTRAIT, CANVAS, config)
    const out = doubleTapMediaTransform(fit, CANVAS, PORTRAIT, config, { x: 0.02, y: 0.98 })
    const bounds = mediaPanBounds(PORTRAIT, CANVAS, out.scale, out.rotation)
    expect(out.x).toBeGreaterThanOrEqual(bounds.minX - 1e-9)
    expect(out.x).toBeLessThanOrEqual(bounds.maxX + 1e-9)
    expect(out.y).toBeGreaterThanOrEqual(bounds.minY - 1e-9)
    expect(out.y).toBeLessThanOrEqual(bounds.maxY + 1e-9)
  })
})

describe('document creation places media by the profile fit', () => {
  it('a Story document starts fitted to width', () => {
    const doc = createDocumentFromSource(STORY_PROFILE, { uri: 'x' }, LANDSCAPE)
    const layer = doc.layers[0]!
    expect(layer.transform.scale).toBeCloseTo(
      mediaFitScale(LANDSCAPE, STORY_PROFILE.canvas, 'width'),
      10,
    )
    expect(layer.transform.x).toBeCloseTo(0.5, 10)
    expect(layer.transform.y).toBeCloseTo(0.5, 10)
  })

  it('landscape Story media deliberately leaves canvas uncovered', () => {
    const doc = createDocumentFromSource(STORY_PROFILE, { uri: 'x' }, LANDSCAPE)
    const scale = doc.layers[0]!.transform.scale
    const height = scale * STORY_PROFILE.canvas.width * (LANDSCAPE.height / LANDSCAPE.width)
    expect(height).toBeLessThan(STORY_PROFILE.canvas.height)
  })

  it('a Post document is unchanged: still placed by the crop fit', () => {
    const doc = createDocumentFromSource(POST_PROFILE, { uri: 'x' }, LANDSCAPE)
    expect(doc.layers[0]!.transform.scale).toBeCloseTo(
      cropFitScale(LANDSCAPE, POST_PROFILE.canvas, POST_PROFILE.interaction?.crop?.fit ?? 'cover'),
      10,
    )
  })

  it('an unknown intrinsic still yields a usable identity transform', () => {
    const doc = createDocumentFromSource(STORY_PROFILE, { uri: 'x' })
    expect(doc.layers[0]!.transform.scale).toBe(1)
  })
})

describe('profile configuration', () => {
  it('defaults are fit-to-width', () => {
    expect(resolveMediaConfig().fit).toBe('width')
    expect(resolveMediaConfig()).toEqual(DEFAULT_MEDIA_CONFIG)
  })

  it('profile values win', () => {
    const cfg = mediaConfigFromProfile({ maxScale: 3, rotationEnabled: false })
    expect(cfg.maxScale).toBe(3)
    expect(cfg.rotationEnabled).toBe(false)
    expect(cfg.fit).toBe(DEFAULT_MEDIA_CONFIG.fit)
  })

  it('STORY_PROFILE opts into media editing', () => {
    expect(STORY_PROFILE.tools).toContain('media')
    const cfg = mediaConfigFromProfile(STORY_PROFILE.interaction?.media)
    expect(cfg.fit).toBe('width')
  })

  it('an absent block still yields a usable config', () => {
    expect(mediaConfigFromProfile(undefined)).toEqual(DEFAULT_MEDIA_CONFIG)
  })
})
