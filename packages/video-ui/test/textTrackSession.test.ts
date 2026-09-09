import { describe, expect, it } from 'vitest'
import { TEXT_EDGE_GRAB, textTrackIntentAt } from '../src/textTrackSession'
import type { TextBarRect } from '../src/textTrackGeometry'

const bar = (over: Partial<TextBarRect> = {}): TextBarRect => ({
  overlayId: 'a',
  x: 100,
  width: 200,
  lane: 0,
  startUs: 0,
  endUs: 1_000_000,
  ...over,
})

const LANE = 30

/** The overlay an intent names, or `null` when it named none. */
const hitId = (intent: ReturnType<typeof textTrackIntentAt>) =>
  intent.kind === 'none' ? null : intent.overlayId

describe('what a touch on the track means', () => {
  it('misses when there is no bar under it', () => {
    expect(textTrackIntentAt([bar()], 50, 10, LANE).kind).toBe('none')
    expect(textTrackIntentAt([], 150, 10, LANE).kind).toBe('none')
  })

  it('moves when the touch is on an unselected bar', () => {
    expect(textTrackIntentAt([bar()], 200, 10, LANE)).toEqual({ kind: 'move', overlayId: 'a' })
  })

  it('does not offer edges on a bar that is not selected yet', () => {
    /*
      A first touch near an edge must not start trimming something the person
      has not chosen. Selecting first and trimming second is one more tap and no
      edits nobody asked for.
    */
    expect(textTrackIntentAt([bar()], 102, 10, LANE)).toEqual({ kind: 'move', overlayId: 'a' })
  })

  it('grabs the start edge of the selected bar', () => {
    expect(textTrackIntentAt([bar()], 102, 10, LANE, { selectedId: 'a' })).toEqual({
      kind: 'trim',
      overlayId: 'a',
      edge: 'start',
    })
  })

  it('grabs the end edge of the selected bar', () => {
    expect(textTrackIntentAt([bar()], 298, 10, LANE, { selectedId: 'a' })).toEqual({
      kind: 'trim',
      overlayId: 'a',
      edge: 'end',
    })
  })

  it('leaves a middle that can still be moved', () => {
    expect(textTrackIntentAt([bar()], 200, 10, LANE, { selectedId: 'a' })).toEqual({
      kind: 'move',
      overlayId: 'a',
    })
  })

  it('never lets the handles eat a narrow bar’s middle', () => {
    /*
      At the minimum drawn width two full-size handles would meet and the bar
      could never be moved again — a bar that can only be trimmed is a bar that
      is stuck where it is.
    */
    const narrow = bar({ width: 12 })
    expect(textTrackIntentAt([narrow], 106, 10, LANE, { selectedId: 'a' })).toEqual({
      kind: 'move',
      overlayId: 'a',
    })
    // The edges still work at the very ends.
    expect(textTrackIntentAt([narrow], 100, 10, LANE, { selectedId: 'a' }).kind).toBe('trim')
    expect(textTrackIntentAt([narrow], 112, 10, LANE, { selectedId: 'a' }).kind).toBe('trim')
  })
})

describe('lanes', () => {
  const bars = [bar({ overlayId: 'low', lane: 0 }), bar({ overlayId: 'high', lane: 1 })]

  it('picks the bar in the lane the finger is in', () => {
    expect(hitId(textTrackIntentAt(bars, 200, 5, LANE))).toBe('low')
    expect(hitId(textTrackIntentAt(bars, 200, 35, LANE))).toBe('high')
  })

  it('misses in a lane with nothing in it', () => {
    expect(textTrackIntentAt(bars, 200, 95, LANE).kind).toBe('none')
  })

  it('refuses a touch above the track', () => {
    expect(textTrackIntentAt(bars, 200, -5, LANE).kind).toBe('none')
  })

  it('resolves overlapping overlays by lane, never by array order', () => {
    // Two overlays that overlap in time are in different lanes, so the y
    // coordinate decides and the answer does not depend on how the array was
    // built.
    const reversed = [bars[1]!, bars[0]!]
    expect(hitId(textTrackIntentAt(reversed, 200, 5, LANE))).toBe('low')
    expect(hitId(textTrackIntentAt(reversed, 200, 35, LANE))).toBe('high')
  })
})

describe('the grab width', () => {
  it('is exported so the track and its tests cannot drift', () => {
    expect(TEXT_EDGE_GRAB).toBeGreaterThan(0)
  })

  it('is overridable for a denser track', () => {
    expect(
      textTrackIntentAt([bar()], 110, 10, LANE, { selectedId: 'a', edgeGrab: 4 }),
    ).toEqual({ kind: 'move', overlayId: 'a' })
  })
})
