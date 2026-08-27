import { describe, expect, it } from 'vitest'
import {
  clampScale,
  composeLayerGesture,
  DEFAULT_DELETE_TARGET,
  DEFAULT_LAYER_GESTURE_CONFIG,
  deleteTargetFromProfile,
  IDLE_GESTURE_INPUT,
  isDirectManipulationLayer,
  isOverDeleteTarget,
  layerGestureConfigFromProfile,
  nearestRightAngle,
  NO_SNAP,
  rebaseGesture,
  resistScale,
  resolveLayerGestureConfig,
  selectionChromeEnabled,
  snapWithHysteresis,
  type LayerGestureInput,
  type ResolvedLayerGestureConfig,
} from '../src/layerGesture'
import { IDENTITY, POST_PROFILE, STORY_PROFILE, type Transform } from '../src/types'

const ASPECT = 1920 / 1080 // story canvas
const DEG = Math.PI / 180

describe('direct-manipulation eligibility', () => {
  const interaction = STORY_PROFILE.interaction?.layers

  it('excludes the bottom Story image but permits overlay images', () => {
    expect(isDirectManipulationLayer({ id: 'base', type: 'image' }, 0, interaction)).toBe(false)
    expect(isDirectManipulationLayer({ id: 'overlay', type: 'image' }, 1, interaction)).toBe(true)
  })

  it('permits Story text and stickers but excludes drawing strokes', () => {
    expect(isDirectManipulationLayer({ id: 'text', type: 'text' }, 1, interaction)).toBe(true)
    expect(isDirectManipulationLayer({ id: 'sticker', type: 'sticker' }, 1, interaction)).toBe(true)
    expect(isDirectManipulationLayer({ id: 'draw', type: 'draw' }, 1, interaction)).toBe(false)
  })
})

/** Config with snapping off, so composition can be tested in isolation. */
const RAW: ResolvedLayerGestureConfig = {
  ...DEFAULT_LAYER_GESTURE_CONFIG,
  centerSnap: false,
  rotationSnap: false,
  scaleResistance: 0,
}

function base(over: Partial<Transform> = {}): Transform {
  return { ...IDENTITY, x: 0.32, y: 0.4, scale: 1, rotation: 0, ...over }
}

function input(over: Partial<LayerGestureInput> = {}): LayerGestureInput {
  return { ...IDLE_GESTURE_INPUT, ...over }
}

/**
 * Where a normalized document point sits after a transform, in document-width
 * units — the reference implementation the composer must agree with.
 */
function mapPoint(
  t: Transform,
  from: Transform,
  point: { x: number; y: number },
  aspect: number,
) {
  const ratio = t.scale / from.scale
  const d = t.rotation - from.rotation
  const dx = point.x - from.x
  const dy = (point.y - from.y) * aspect
  const cos = Math.cos(d)
  const sin = Math.sin(d)
  return {
    x: t.x + (dx * cos - dy * sin) * ratio,
    y: t.y + ((dx * sin + dy * cos) * ratio) / aspect,
  }
}

describe('focal zoom', () => {
  it('keeps the document point under the fingers fixed', () => {
    const b = base()
    const focal = { x: 0.7, y: 0.65 }
    const { transform } = composeLayerGesture(b, input({ scale: 2.5, focal }), ASPECT, RAW)
    // the focal point belongs to the layer before and after the gesture
    const after = mapPoint(transform, b, focal, ASPECT)
    expect(after.x).toBeCloseTo(focal.x, 10)
    expect(after.y).toBeCloseTo(focal.y, 10)
  })

  it('holds for zoom-out as well as zoom-in', () => {
    const b = base()
    const focal = { x: 0.2, y: 0.9 }
    const { transform } = composeLayerGesture(b, input({ scale: 0.4, focal }), ASPECT, RAW)
    const after = mapPoint(transform, b, focal, ASPECT)
    expect(after.x).toBeCloseTo(focal.x, 10)
    expect(after.y).toBeCloseTo(focal.y, 10)
  })

  it('a focal at the layer anchor leaves the anchor put', () => {
    const b = base()
    const { transform } = composeLayerGesture(
      b,
      input({ scale: 3, focal: { x: b.x, y: b.y } }),
      ASPECT,
      RAW,
    )
    expect(transform.x).toBeCloseTo(b.x, 12)
    expect(transform.y).toBeCloseTo(b.y, 12)
    expect(transform.scale).toBeCloseTo(3, 12)
  })
})

describe('simultaneous composition', () => {
  it('applies pan, scale and rotation together about the focal point', () => {
    const b = base()
    const focal = { x: 0.55, y: 0.5 }
    const pan = { x: 0.1, y: -0.05 }
    const { transform } = composeLayerGesture(
      b,
      input({ pan, scale: 1.8, rotation: 0.4, focal }),
      ASPECT,
      RAW,
    )
    // the focal point moves by exactly the pan, nothing else
    const after = mapPoint(transform, b, focal, ASPECT)
    expect(after.x).toBeCloseTo(focal.x + pan.x, 10)
    expect(after.y).toBeCloseTo(focal.y + pan.y, 10)
    expect(transform.rotation).toBeCloseTo(b.rotation + 0.4, 12)
    expect(transform.scale).toBeCloseTo(1.8, 12)
  })

  it('rotation is a true rotation despite x and y using different extents', () => {
    // a quarter turn about the focal maps the offset (dx, 0) to (0, dx) in
    // document-WIDTH units, i.e. dx/aspect in normalized y
    const b = base({ x: 0.5 + 0.2, y: 0.5 })
    const focal = { x: 0.5, y: 0.5 }
    const { transform } = composeLayerGesture(
      b,
      input({ rotation: Math.PI / 2, focal }),
      ASPECT,
      RAW,
    )
    expect(transform.x).toBeCloseTo(0.5, 10)
    expect(transform.y).toBeCloseTo(0.5 + 0.2 / ASPECT, 10)
  })

  it('an idle input is the identity', () => {
    const b = base({ rotation: 0.3, scale: 2 })
    const { transform } = composeLayerGesture(b, input({ focal: { x: 0.1, y: 0.9 } }), ASPECT, RAW)
    expect(transform.x).toBeCloseTo(b.x, 12)
    expect(transform.y).toBeCloseTo(b.y, 12)
    expect(transform.scale).toBeCloseTo(b.scale, 12)
    expect(transform.rotation).toBeCloseTo(b.rotation, 12)
  })

  it('rotation is ignored when the profile disables it', () => {
    const b = base()
    const cfg = { ...RAW, rotationEnabled: false }
    const { transform } = composeLayerGesture(b, input({ rotation: 1.2 }), ASPECT, cfg)
    expect(transform.rotation).toBe(b.rotation)
  })
})

describe('pointer transition stability', () => {
  it('re-basing mid-gesture does not move the layer', () => {
    const b = base()
    const focal = { x: 0.6, y: 0.7 }
    const live = composeLayerGesture(
      b,
      input({ pan: { x: 0.05, y: 0.02 }, scale: 1.7, rotation: 0.25, focal }),
      ASPECT,
      RAW,
    )
    // a finger lifts: recognizers restart, so re-base from what is on screen
    const next = rebaseGesture(live.transform, { x: 0.4, y: 0.3 })
    const after = composeLayerGesture(next.base, next.input, ASPECT, RAW)
    expect(after.transform.x).toBeCloseTo(live.transform.x, 12)
    expect(after.transform.y).toBeCloseTo(live.transform.y, 12)
    expect(after.transform.scale).toBeCloseTo(live.transform.scale, 12)
    expect(after.transform.rotation).toBeCloseTo(live.transform.rotation, 12)
  })

  it('continues smoothly from the new base after the re-base', () => {
    const b = base()
    const live = composeLayerGesture(b, input({ scale: 2 }), ASPECT, RAW)
    const next = rebaseGesture(live.transform, { x: 0.5, y: 0.5 })
    const moved = composeLayerGesture(
      next.base,
      { ...next.input, pan: { x: 0.1, y: 0 } },
      ASPECT,
      RAW,
    )
    expect(moved.transform.x).toBeCloseTo(live.transform.x + 0.1, 12)
    expect(moved.transform.scale).toBeCloseTo(live.transform.scale, 12)
  })

  it('rebase clones so later mutation cannot alias the live transform', () => {
    const live = base()
    const next = rebaseGesture(live, { x: 0.5, y: 0.5 })
    next.base.x = 0.99
    next.input.focal.x = 0.01
    expect(live.x).toBe(0.32)
  })
})

describe('scale clamping and resistance', () => {
  it('hard clamps when settling', () => {
    const cfg = { ...RAW, minScale: 0.5, maxScale: 4 }
    const over = composeLayerGesture(base(), input({ scale: 100 }), ASPECT, cfg, NO_SNAP, true)
    expect(over.transform.scale).toBe(4)
    const under = composeLayerGesture(base(), input({ scale: 0.001 }), ASPECT, cfg, NO_SNAP, true)
    expect(under.transform.scale).toBe(0.5)
  })

  it('resists past the limit while fingers are down', () => {
    const cfg = { ...RAW, minScale: 0.5, maxScale: 4, scaleResistance: 0.35 }
    const live = composeLayerGesture(base(), input({ scale: 6 }), ASPECT, cfg)
    // past the limit but not all the way to the requested value
    expect(live.transform.scale).toBeGreaterThan(4)
    expect(live.transform.scale).toBeLessThan(6)
    expect(live.transform.scale).toBeCloseTo(4 + 2 * 0.35, 10)
  })

  it('resistance is monotonic and never inverts', () => {
    let previous = 0
    for (const requested of [4.1, 4.5, 5, 8, 20]) {
      const value = resistScale(requested, 0.5, 4, 0.35)
      expect(value).toBeGreaterThan(previous)
      previous = value
    }
  })

  it('leaves in-range scales untouched', () => {
    expect(resistScale(2, 0.5, 4, 0.35)).toBe(2)
    expect(clampScale(2, 0.5, 4)).toBe(2)
  })
})

describe('position snapping', () => {
  const cfg: ResolvedLayerGestureConfig = {
    ...DEFAULT_LAYER_GESTURE_CONFIG,
    rotationSnap: false,
    scaleResistance: 0,
  }

  it('snaps to the centre guide and reports it', () => {
    const b = base({ x: 0.5 + 0.005, y: 0.5 + 0.004 })
    const { transform, snap } = composeLayerGesture(b, input(), ASPECT, cfg)
    expect(transform.x).toBe(0.5)
    expect(transform.y).toBe(0.5)
    expect(snap.centerX).toBe(true)
    expect(snap.centerY).toBe(true)
  })

  it('leaves a layer outside the threshold alone', () => {
    const b = base({ x: 0.5 + 0.2, y: 0.5 + 0.2 })
    const { transform, snap } = composeLayerGesture(b, input(), ASPECT, cfg)
    expect(transform.x).toBeCloseTo(0.7, 12)
    expect(snap.centerX).toBe(false)
    expect(snap.centerY).toBe(false)
  })

  it('snaps each axis independently', () => {
    const b = base({ x: 0.5 + 0.005, y: 0.2 })
    const { snap } = composeLayerGesture(b, input(), ASPECT, cfg)
    expect(snap.centerX).toBe(true)
    expect(snap.centerY).toBe(false)
  })

  it('honours centerSnap: false', () => {
    const off = { ...cfg, centerSnap: false as const }
    const b = base({ x: 0.5 + 0.001 })
    const { transform, snap } = composeLayerGesture(b, input(), ASPECT, off)
    expect(transform.x).toBeCloseTo(0.501, 12)
    expect(snap.centerX).toBe(false)
  })
})

describe('snap hysteresis', () => {
  it('engages inside the engage threshold', () => {
    expect(snapWithHysteresis(0.505, 0.5, 0.01, 0.03, false)).toEqual({ value: 0.5, snapped: true })
  })

  it('does not engage outside it', () => {
    expect(snapWithHysteresis(0.52, 0.5, 0.01, 0.03, false).snapped).toBe(false)
  })

  it('stays engaged between the engage and release thresholds', () => {
    // 0.02 would not have engaged, but an engaged snap holds through it
    expect(snapWithHysteresis(0.52, 0.5, 0.01, 0.03, true)).toEqual({ value: 0.5, snapped: true })
  })

  it('releases past the release threshold', () => {
    expect(snapWithHysteresis(0.54, 0.5, 0.01, 0.03, true).snapped).toBe(false)
  })

  it('a layer sitting between the thresholds does not flicker', () => {
    // walking in and back out across the engage threshold keeps one state
    let snapped = false
    const walk = [0.53, 0.515, 0.505, 0.515, 0.525]
    const states = walk.map((v) => {
      const out = snapWithHysteresis(v, 0.5, 0.01, 0.03, snapped)
      snapped = out.snapped
      return out.snapped
    })
    expect(states).toEqual([false, false, true, true, true])
  })
})

describe('rotation snapping', () => {
  const cfg: ResolvedLayerGestureConfig = {
    ...DEFAULT_LAYER_GESTURE_CONFIG,
    centerSnap: false,
    scaleResistance: 0,
  }

  it('finds the nearest right angle', () => {
    expect(nearestRightAngle(0.02)).toBeCloseTo(0, 12)
    expect(nearestRightAngle(89 * DEG)).toBeCloseTo(Math.PI / 2, 12)
    expect(nearestRightAngle(181 * DEG)).toBeCloseTo(Math.PI, 12)
    expect(nearestRightAngle(-91 * DEG)).toBeCloseTo(-Math.PI / 2, 12)
  })

  it('snaps to 0, 90, 180 and 270', () => {
    for (const target of [0, 90, 180, 270]) {
      const b = base({ rotation: (target + 2) * DEG })
      const { transform, snap } = composeLayerGesture(b, input(), ASPECT, cfg)
      expect(snap.rotation).toBe(true)
      expect(transform.rotation).toBeCloseTo(nearestRightAngle((target + 2) * DEG), 12)
    }
  })

  it('leaves a deliberate angle alone', () => {
    const b = base({ rotation: 30 * DEG })
    const { transform, snap } = composeLayerGesture(b, input(), ASPECT, cfg)
    expect(snap.rotation).toBe(false)
    expect(transform.rotation).toBeCloseTo(30 * DEG, 12)
  })

  it('holds an engaged snap past the engage angle (hysteresis)', () => {
    const b = base({ rotation: 7 * DEG })
    const fresh = composeLayerGesture(b, input(), ASPECT, cfg, NO_SNAP)
    expect(fresh.snap.rotation).toBe(false)
    const held = composeLayerGesture(b, input(), ASPECT, cfg, {
      ...NO_SNAP,
      rotation: true,
    })
    expect(held.snap.rotation).toBe(true)
    expect(held.transform.rotation).toBe(0)
  })

  it('does not snap rotation when rotation is disabled', () => {
    const b = base({ rotation: 1 * DEG })
    const { snap } = composeLayerGesture(b, input(), ASPECT, {
      ...cfg,
      rotationEnabled: false,
    })
    expect(snap.rotation).toBe(false)
  })
})

describe('delete target hit testing', () => {
  it('accepts a point inside the circle', () => {
    expect(isOverDeleteTarget({ x: 0.5, y: 0.88 }, DEFAULT_DELETE_TARGET, ASPECT)).toBe(true)
  })

  it('rejects a point outside it', () => {
    expect(isOverDeleteTarget({ x: 0.5, y: 0.5 }, DEFAULT_DELETE_TARGET, ASPECT)).toBe(false)
    expect(isOverDeleteTarget({ x: 0.1, y: 0.88 }, DEFAULT_DELETE_TARGET, ASPECT)).toBe(false)
  })

  it('is a true circle on screen, not an ellipse in normalized space', () => {
    const target = { x: 0.5, y: 0.5, radius: 0.1 }
    // same on-screen distance horizontally and vertically
    const horizontal = { x: 0.5 + 0.09, y: 0.5 }
    const vertical = { x: 0.5, y: 0.5 + 0.09 / ASPECT }
    expect(isOverDeleteTarget(horizontal, target, ASPECT)).toBe(true)
    expect(isOverDeleteTarget(vertical, target, ASPECT)).toBe(true)
    const tooFar = { x: 0.5, y: 0.5 + 0.2 / ASPECT }
    expect(isOverDeleteTarget(tooFar, target, ASPECT)).toBe(false)
  })

  it('boundary counts as over', () => {
    expect(isOverDeleteTarget({ x: 0.6, y: 0.5 }, { x: 0.5, y: 0.5, radius: 0.1 }, ASPECT)).toBe(true)
  })
})

describe('profile mapping', () => {
  it('an absent block yields the defaults', () => {
    expect(layerGestureConfigFromProfile()).toEqual(DEFAULT_LAYER_GESTURE_CONFIG)
    expect(deleteTargetFromProfile()).toEqual(DEFAULT_DELETE_TARGET)
  })

  it('maps the STORY_PROFILE block', () => {
    const cfg = layerGestureConfigFromProfile(STORY_PROFILE.interaction?.layers)
    expect(cfg.rotationEnabled).toBe(true)
    expect(cfg.centerSnap).toBe(DEFAULT_LAYER_GESTURE_CONFIG.centerSnap)
    expect(cfg.scaleResistance).toBe(0.35)
    expect(deleteTargetFromProfile(STORY_PROFILE.interaction?.layers)).toEqual({
      x: 0.5,
      y: 0.88,
      radius: 0.11,
    })
  })

  it('boolean false disables a snap axis', () => {
    const cfg = layerGestureConfigFromProfile({ centerSnap: false, rotationSnap: false })
    expect(cfg.centerSnap).toBe(false)
    expect(cfg.rotationSnap).toBe(false)
  })

  it('numeric thresholds override the defaults', () => {
    const cfg = layerGestureConfigFromProfile({
      centerSnapThreshold: 0.05,
      rotationSnapRelease: 0.4,
    })
    expect(cfg.centerSnap).toBe(0.05)
    expect(cfg.rotationSnapRelease).toBe(0.4)
  })

  it('deleteTarget false disables the target', () => {
    expect(deleteTargetFromProfile({ deleteTarget: false })).toBeNull()
  })
})

describe('config resolution', () => {
  it('fills defaults', () => {
    expect(resolveLayerGestureConfig()).toEqual(DEFAULT_LAYER_GESTURE_CONFIG)
  })

  it('profile values win', () => {
    const cfg = resolveLayerGestureConfig({ minScale: 0.5, rotationEnabled: false })
    expect(cfg.minScale).toBe(0.5)
    expect(cfg.rotationEnabled).toBe(false)
    expect(cfg.maxScale).toBe(DEFAULT_LAYER_GESTURE_CONFIG.maxScale)
  })

  it('release thresholds are at least the engage thresholds', () => {
    const cfg = DEFAULT_LAYER_GESTURE_CONFIG
    expect(cfg.centerSnapRelease).toBeGreaterThan(cfg.centerSnap as number)
    expect(cfg.rotationSnapRelease).toBeGreaterThan(cfg.rotationSnap as number)
  })
})

describe('selectionChromeEnabled', () => {
  it('is on for a profile that says nothing', () => {
    // POST_PROFILE has no interaction.layers block at all
    expect(selectionChromeEnabled(POST_PROFILE)).toBe(true)
    expect(selectionChromeEnabled({})).toBe(true)
    expect(selectionChromeEnabled({ interaction: {} })).toBe(true)
    expect(selectionChromeEnabled({ interaction: { layers: {} } })).toBe(true)
  })

  it('is off for the Story profile', () => {
    expect(selectionChromeEnabled(STORY_PROFILE)).toBe(false)
  })

  it('only false disables it', () => {
    expect(selectionChromeEnabled({ interaction: { layers: { selectionChrome: true } } })).toBe(true)
    expect(selectionChromeEnabled({ interaction: { layers: { selectionChrome: false } } })).toBe(
      false,
    )
  })
})
