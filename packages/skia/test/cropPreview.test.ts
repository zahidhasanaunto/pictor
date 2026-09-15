import { describe, expect, it } from 'vitest'
import {
  createCropPreviewState,
  type CropPreviewClaim,
} from '../src/cropPreviewState'
import {
  croppedBoxHeight,
  imageSourceTransform,
  sameCrop,
  type SourceCrop,
} from '../src/math/cropSource'

/**
 * The live crop seam, in plain Node.
 *
 * Both halves are pure: the arithmetic that places a crop window, and the rule
 * that decides whether an override still stands. Neither needs a Skia runtime,
 * which is what makes the export guarantee and the reconciliation rule
 * directly testable rather than inferred from a rendered picture.
 */

const INTRINSIC = { width: 4000, height: 3000 }
/** Where a photo sits when it fills the middle cell of a three-row layout. */
const CELL = { x: 0.5, y: 0.5, scale: 1 }
/** The same photo after a template change moved it into a half-width cell. */
const OTHER_CELL = { x: 0.25, y: 0.5, scale: 0.5 }
const FULL: SourceCrop = { x: 0, y: 0, width: 1, height: 1 }
/** A 2× zoom centred in the source: half the width and height, centred. */
const ZOOMED: SourceCrop = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 }

describe('release gate: overlapping commits', () => {
  it('keeps the second settling preview when the first gesture commit arrives', () => {
    const state = createCropPreviewState()
    const source = 'file:///photo.jpg'
    // Both gestures finished before React rendered either commit. Gesture two
    // shows a further pan, but the committed scene is still FULL.
    const second: CropPreviewClaim = {
      layerId: 'photo', generation: 2, source, phase: 'settling', from: FULL,
    }
    expect(state.resolve(second, source, FULL, CELL)).toBe('applied')
    // This is gesture one's result, NOT gesture two's final crop. Releasing
    // here exposes the older picture until gesture two's commit arrives.
    expect(state.resolve(second, source, ZOOMED, CELL)).toBe('applied')
  })
})

const scaleX = (t: ReturnType<typeof imageSourceTransform>) =>
  (t.find((e) => 'scaleX' in e) as { scaleX: number }).scaleX
const scaleY = (t: ReturnType<typeof imageSourceTransform>) =>
  (t.find((e) => 'scaleY' in e) as { scaleY: number }).scaleY
const translateX = (t: ReturnType<typeof imageSourceTransform>) =>
  (t.find((e) => 'translateX' in e) as { translateX: number }).translateX
const translateY = (t: ReturnType<typeof imageSourceTransform>) =>
  (t.find((e) => 'translateY' in e) as { translateY: number }).translateY

describe('imageSourceTransform', () => {
  it('returns the four entries Skia expects, each with one key', () => {
    const t = imageSourceTransform(FULL, INTRINSIC, { width: 400, height: 300 }, false)
    expect(t).toHaveLength(4)
    for (const entry of t) expect(Object.keys(entry)).toHaveLength(1)
    // scales before translations: the offsets are source pixels, not box pixels
    expect(Object.keys(t[0]!)[0]).toBe('scaleX')
    expect(Object.keys(t[3]!)[0]).toBe('translateY')
  })

  it('fits the whole source into the box when nothing is cropped', () => {
    const t = imageSourceTransform(FULL, INTRINSIC, { width: 400, height: 300 }, false)
    expect(scaleX(t)).toBeCloseTo(0.1, 12)
    expect(translateX(t)).toBe(0)
    expect(translateY(t)).toBe(0)
  })

  it('magnifies by exactly the crop factor', () => {
    const box = { width: 400, height: 300 }
    const whole = scaleX(imageSourceTransform(FULL, INTRINSIC, box, false))
    const half = scaleX(imageSourceTransform(ZOOMED, INTRINSIC, box, false))
    expect(half / whole).toBeCloseTo(2, 12)
  })

  it('offsets by the crop origin in source pixels', () => {
    const t = imageSourceTransform(ZOOMED, INTRINSIC, { width: 400, height: 300 }, false)
    expect(translateX(t)).toBeCloseTo(-1000, 12)
    expect(translateY(t)).toBeCloseTo(-750, 12)
  })

  it('keeps the axes locked together when the box was not snapped', () => {
    // a box whose aspect disagrees with the crop's must not stretch the source
    const t = imageSourceTransform(FULL, INTRINSIC, { width: 400, height: 999 }, false)
    expect(scaleY(t)).toBe(scaleX(t))
  })

  it('maps the crop onto a snapped box on both axes independently', () => {
    // snapping moves the axes by different sub-pixel amounts; the last row of
    // pixels must still land inside the window, which is the layout-grid seam
    const t = imageSourceTransform(FULL, INTRINSIC, { width: 400, height: 301 }, true)
    expect(scaleX(t)).toBeCloseTo(0.1, 12)
    expect(scaleY(t)).toBeCloseTo(301 / 3000, 12)
    expect(scaleY(t)).not.toBe(scaleX(t))
  })

  it('survives a degenerate crop rather than dividing by zero', () => {
    const t = imageSourceTransform(
      { x: 0, y: 0, width: 0, height: 0 },
      INTRINSIC,
      { width: 400, height: 300 },
      true,
    )
    expect(Number.isFinite(scaleX(t))).toBe(true)
    expect(Number.isFinite(scaleY(t))).toBe(true)
  })
})

describe('croppedBoxHeight', () => {
  it('is the box a crop of that aspect would draw into', () => {
    // 4000x3000 cropped to a square window → a square box
    expect(croppedBoxHeight({ x: 0, y: 0, width: 0.75, height: 1 }, INTRINSIC, 400)).toBeCloseTo(400, 9)
  })

  it('does not move while a zoom keeps the crop aspect', () => {
    const before = croppedBoxHeight(FULL, INTRINSIC, 400)
    const after = croppedBoxHeight(ZOOMED, INTRINSIC, 400)
    // this is what lets a cell gesture be a source-space override at all
    expect(after).toBeCloseTo(before, 9)
  })
})

describe('sameCrop', () => {
  it('matches a crop that made a round trip through the document', () => {
    expect(sameCrop(ZOOMED, { ...ZOOMED })).toBe(true)
  })

  it('separates crops a person could tell apart', () => {
    expect(sameCrop(ZOOMED, { ...ZOOMED, x: 0.2501 })).toBe(false)
  })

  it('tolerates a difference far below one source pixel', () => {
    expect(sameCrop(ZOOMED, { ...ZOOMED, x: 0.25 + 1e-12 })).toBe(true)
  })
})

/**
 * The lifecycle of a live crop.
 *
 * Each of these is a way a gesture can end, and each was a way an earlier
 * design got it wrong. Value alone cannot tell a finished gesture from a
 * running one — the document does not remember that a finger lifted.
 */
const PHOTO = 'file:///photo.jpg'
const OTHER = 'file:///replacement.jpg'

/** A claim with everything filled in, so a test states only what it is about. */
function claim(over: Partial<CropPreviewClaim> = {}): CropPreviewClaim {
  return {
    layerId: 'photo',
    generation: 1,
    source: PHOTO,
    phase: 'active',
    placement: CELL,
    ...over,
  }
}

/** `resolve` with the arguments a settled document would supply. */
function ask(
  state: ReturnType<typeof createCropPreviewState>,
  c: CropPreviewClaim,
  over: { source?: string; crop?: SourceCrop; placement?: typeof CELL } = {},
) {
  return state.resolve(
    c,
    over.source ?? PHOTO,
    over.crop ?? FULL,
    over.placement ?? CELL,
  )
}

describe('a crop override through one gesture', () => {
  it('applies for as long as the gesture is running', () => {
    const state = createCropPreviewState()
    expect(ask(state, claim())).toBe('applied')
    expect(ask(state, claim())).toBe('applied')
  })

  it('holds after the commit is dispatched, until the scene has it', () => {
    const state = createCropPreviewState()
    const settling = claim({ phase: 'settling', from: FULL })
    // however many renders it takes
    expect(ask(state, settling)).toBe('applied')
    expect(ask(state, settling)).toBe('applied')
    expect(ask(state, settling)).toBe('applied')
  })

  it('is released the render its own commit reaches the scene', () => {
    const state = createCropPreviewState()
    const settling = claim({ phase: 'settling', from: FULL, to: ZOOMED })
    expect(ask(state, settling)).toBe('applied')
    expect(ask(state, settling, { crop: ZOOMED })).toBe('settled')
  })

  it('holds through somebody else\'s commit on the way', () => {
    const state = createCropPreviewState()
    const third: SourceCrop = { x: 0.4, y: 0.4, width: 0.2, height: 0.2 }
    const settling = claim({ phase: 'settling', from: FULL, to: third })
    // an earlier gesture's result arrives first; ours is still coming
    expect(ask(state, settling, { crop: ZOOMED })).toBe('applied')
    expect(ask(state, settling, { crop: third })).toBe('settled')
  })

  it('holds rather than guessing when it was given no commit to wait for', () => {
    /*
      Holding a correct picture too long is invisible; releasing early is the
      flicker. Supersession, a move, a replaced source and cancellation all
      still end it, so it cannot hold for the life of the editor.
    */
    const state = createCropPreviewState()
    expect(ask(state, claim({ phase: 'settling' }), { crop: ZOOMED })).toBe('applied')
    expect(ask(state, claim({ phase: 'settling' }), { placement: OTHER_CELL })).toBe('moved')
  })
})

describe('an override cannot come back', () => {
  const settled = () => claim({ phase: 'settling', from: FULL, to: ZOOMED })

  it('stays retired when undo restores the crop it started from', () => {
    const state = createCropPreviewState()
    expect(ask(state, settled())).toBe('applied')
    expect(ask(state, settled(), { crop: ZOOMED })).toBe('settled')
    // undo, all the way back to where the gesture began
    expect(ask(state, settled())).toBe('retired-already')
  })

  it('stays retired through any number of later renders', () => {
    const state = createCropPreviewState()
    ask(state, settled(), { crop: ZOOMED })
    for (const crop of [FULL, ZOOMED, FULL, FULL]) {
      expect(ask(state, settled(), { crop })).toBe('retired-already')
    }
  })

  it('retires every generation up to the newest one released', () => {
    const state = createCropPreviewState()
    expect(ask(state, claim({ generation: 3, phase: 'settling', from: FULL, to: ZOOMED }), { crop: ZOOMED })).toBe('settled')
    expect(state.retired('photo')).toBe(3)
    expect(ask(state, claim({ generation: 2, phase: 'settling', from: FULL, to: ZOOMED }))).toBe('retired-already')
  })
})

describe('identity, not coordinates', () => {
  it('retires when the photo is replaced, even at identical coordinates', () => {
    const state = createCropPreviewState()
    expect(ask(state, claim(), { crop: ZOOMED })).toBe('applied')
    // same layer, same crop numbers, different picture underneath
    expect(ask(state, claim(), { source: OTHER, crop: ZOOMED })).toBe('source-changed')
  })

  it('retires a running gesture when a template moves the layer', () => {
    /*
      The regression this closes. A source transform places the picture inside a
      *box*; a template change gives the layer a different box, and the override
      went on drawing into the old one. The crop never moved, so nothing about
      the crop could have caught it.
    */
    const state = createCropPreviewState()
    expect(ask(state, claim())).toBe('applied')
    expect(ask(state, claim(), { placement: OTHER_CELL })).toBe('moved')
  })

  it('retires a settling override when a template moves the layer', () => {
    const state = createCropPreviewState()
    const settling = claim({ phase: 'settling', from: FULL, to: ZOOMED })
    expect(ask(state, settling, { placement: OTHER_CELL })).toBe('moved')
  })

  it('retires on a same-source template change that keeps the crop', () => {
    // same photo, same crop numbers, different cell: only the placement differs
    const state = createCropPreviewState()
    expect(
      ask(state, claim(), { source: PHOTO, crop: FULL, placement: OTHER_CELL }),
    ).toBe('moved')
  })

  it('keeps each layer to its own generations', () => {
    const state = createCropPreviewState()
    expect(ask(state, claim({ layerId: 'a', generation: 5, phase: 'cancelled' }))).toBe('cancelled')
    expect(ask(state, claim({ layerId: 'b', generation: 1 }))).toBe('applied')
  })
})

describe('cancellation', () => {
  const cancelled = () => claim({ generation: 2, phase: 'cancelled' })

  it('retires on sight, with the document untouched', () => {
    const state = createCropPreviewState()
    // nothing was committed: the crop is exactly what it was
    expect(ask(state, cancelled())).toBe('cancelled')
  })

  it('cannot be revived by sending the same gesture again as active', () => {
    const state = createCropPreviewState()
    ask(state, cancelled())
    expect(ask(state, claim({ generation: 2 }))).toBe('retired-already')
  })

  it('leaves the next gesture free to start', () => {
    const state = createCropPreviewState()
    ask(state, cancelled())
    expect(ask(state, claim({ generation: 3 }))).toBe('applied')
  })
})

describe('overlapping commits', () => {
  it('lets a live gesture keep drawing while an older commit lands', () => {
    const state = createCropPreviewState()
    const first = claim({ generation: 1, phase: 'settling', from: FULL, to: ZOOMED })
    expect(ask(state, first)).toBe('applied')

    // the finger is down again before the first commit reached the scene
    const second = claim({ generation: 2 })
    expect(ask(state, second)).toBe('applied')

    /*
      The first gesture's commit now lands. The second is running and its
      transform is an absolute placement, not a delta — so a changed crop is
      none of its business and it must not be dropped mid-drag.
    */
    expect(ask(state, second, { crop: ZOOMED })).toBe('applied')
    expect(ask(state, second, { crop: ZOOMED })).toBe('applied')
  })

  it('does not let the older gesture settle out from under the newer one', () => {
    const state = createCropPreviewState()
    const second = claim({ generation: 2 })
    ask(state, second)
    const first = claim({ generation: 1, phase: 'settling', from: FULL, to: ZOOMED })
    expect(ask(state, first, { crop: ZOOMED })).toBe('settled')
    expect(ask(state, second, { crop: ZOOMED })).toBe('applied')
  })

  it('settles the newer gesture against its own starting crop', () => {
    const state = createCropPreviewState()
    const third: SourceCrop = { x: 0.4, y: 0.4, width: 0.2, height: 0.2 }
    const second = claim({ generation: 2, phase: 'settling', from: ZOOMED, to: third })
    expect(ask(state, second, { crop: ZOOMED })).toBe('applied')
    expect(ask(state, second, { crop: third })).toBe('settled')
  })

  it('drops both when a template change lands during the overlap', () => {
    const state = createCropPreviewState()
    const second = claim({ generation: 2 })
    expect(ask(state, second)).toBe('applied')
    expect(ask(state, second, { placement: OTHER_CELL })).toBe('moved')
  })
})

/*
  Undo takes a layer out of the document and redo puts it back under the same
  id. Retirement therefore cannot be conditioned on the layer being present:
  these are the shapes that shipped a preview showing a crop the document did
  not have.
*/
describe('layers that come back', () => {
  it('keeps a retirement across a layer leaving the document', () => {
    const state = createCropPreviewState()
    ask(state, claim({ phase: 'cancelled' }))
    expect(state.retired('photo')).toBe(1)
    // the document no longer holds `photo` — nothing about that un-retires it
    expect(state.retired('photo')).toBe(1)
  })

  it('does not re-apply a settled override to a restored layer', () => {
    const state = createCropPreviewState()
    const settling = claim({ phase: 'settling', to: ZOOMED })

    // the gesture's own commit reaches the scene: released, permanently
    expect(ask(state, settling, { crop: ZOOMED })).toBe('settled')

    /*
      Now the device sequence: undo past the layer's creation, then redo. The
      layer returns with the same id and the committed crop it was created
      with, and the host is still holding the same claim.
    */
    expect(ask(state, settling, { crop: FULL })).toBe('retired-already')
  })

  it('retires per layer, so one layer leaving says nothing about another', () => {
    const state = createCropPreviewState()
    ask(state, claim({ generation: 4, phase: 'cancelled' }))
    expect(state.retired('photo')).toBe(4)
    expect(state.retired('sticker')).toBe(-1)
  })
})
