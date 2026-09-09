import { describe, expect, it } from 'vitest'
import {
  overlayLabel,
  overlayScreenBoxes,
  previewPointToProject,
  selectionForTap,
} from '../src/media/textSelection'
import { createVideoProject, type VideoProject } from '@pictor/video-core'

/**
 * Selection, without a device.
 *
 * The interesting property is not "a tap in the middle selects it" — any
 * implementation gets that right. It is that the box a tap is measured against
 * is the box that was painted, which only diverges once something is rotated,
 * scaled, unprepared or overlapping.
 */

const SIZE = { width: 100, height: 40 }
const FITTED = { x: 0, y: 0, width: 540, height: 960 }

function projectWith(overlays: Array<{ id: string; text: string; x?: number; y?: number }>): VideoProject {
  const base = createVideoProject({ size: { width: 1080, height: 1920 } })
  return {
    ...base,
    overlays: overlays.map((o) => ({
      id: o.id,
      type: 'text',
      start: 0,
      duration: 5_000_000,
      // Normalised placement, as documents store it.
      transform: { x: o.x ?? 0.5, y: o.y ?? 0.5, scale: 1, rotation: 0 },
      opacity: 1,
      data: { spans: [{ text: o.text }], align: 'center', maxWidth: 0.8 },
    })) as VideoProject['overlays'],
  }
}

const sizeOf = (ready: Record<string, { width: number; height: number }>) => (id: string) => ready[id]

describe('preview coordinates to project units', () => {
  it('maps the fitted rect onto the project', () => {
    expect(previewPointToProject({ x: 270, y: 480 }, FITTED, { width: 1080, height: 1920 })).toEqual({
      x: 540,
      y: 960,
    })
  })

  it('accounts for the preview’s offset on screen', () => {
    const offset = { x: 30, y: 100, width: 540, height: 960 }
    expect(previewPointToProject({ x: 30, y: 100 }, offset, { width: 1080, height: 1920 })).toEqual({
      x: 0,
      y: 0,
    })
  })

  it('refuses a zero-area preview rather than dividing by zero', () => {
    // A real frame during layout, not a hypothetical.
    expect(previewPointToProject({ x: 1, y: 1 }, { ...FITTED, width: 0 }, { width: 1080, height: 1920 })).toBeNull()
  })
})

describe('a tap selects what was drawn', () => {
  const project = projectWith([{ id: 'a', text: 'Hello' }])
  const ready = sizeOf({ a: SIZE })

  it('selects an overlay under the finger', () => {
    const hit = selectionForTap({
      project,
      playheadUs: 0,
      point: { x: 270, y: 480 },
      fitted: FITTED,
      sizeOf: ready,
    })
    expect(hit?.overlayId).toBe('a')
  })

  it('deselects on a tap outside it', () => {
    const hit = selectionForTap({
      project,
      playheadUs: 0,
      point: { x: 10, y: 10 },
      fitted: FITTED,
      sizeOf: ready,
    })
    expect(hit).toBeNull()
  })

  it('cannot select an overlay the renderer has not prepared', () => {
    /*
      The pending and missing cases. Both draw nothing, and both reach here as
      an absent size — so a tap in the middle of where the text *would* be
      selects nothing, rather than selecting something with no visible referent.
    */
    const hit = selectionForTap({
      project,
      playheadUs: 0,
      point: { x: 270, y: 480 },
      fitted: FITTED,
      sizeOf: sizeOf({}),
    })
    expect(hit).toBeNull()
  })

  it('cannot select an overlay that is not on screen at this instant', () => {
    const hit = selectionForTap({
      project,
      playheadUs: 9_000_000,
      point: { x: 270, y: 480 },
      fitted: FITTED,
      sizeOf: ready,
    })
    expect(hit).toBeNull()
  })
})

describe('overlapping overlays', () => {
  it('selects the topmost of two stacked in the same place', () => {
    const project = projectWith([
      { id: 'under', text: 'under' },
      { id: 'over', text: 'over' },
    ])
    const hit = selectionForTap({
      project,
      playheadUs: 0,
      point: { x: 270, y: 480 },
      fitted: FITTED,
      sizeOf: sizeOf({ under: SIZE, over: SIZE }),
    })
    // Later in the project is later in paint order, so it is the one on top.
    expect(hit?.overlayId).toBe('over')
  })

  it('selects the lower one when the upper is not drawable', () => {
    const project = projectWith([
      { id: 'under', text: 'under' },
      { id: 'over', text: 'over' },
    ])
    const hit = selectionForTap({
      project,
      playheadUs: 0,
      point: { x: 270, y: 480 },
      fitted: FITTED,
      sizeOf: sizeOf({ under: SIZE }),
    })
    expect(hit?.overlayId).toBe('under')
  })
})

describe('screen boxes are for showing, not for hitting', () => {
  it('places a box where the overlay is drawn', () => {
    const project = projectWith([{ id: 'a', text: 'Hello' }])
    const [box] = overlayScreenBoxes(project, 0, FITTED, sizeOf({ a: SIZE }))
    expect(box?.overlayId).toBe('a')
    // Centred on the placement, scaled by the preview's half-size ratio.
    expect(box!.width).toBeCloseTo((SIZE.width * FITTED.width) / 1080, 5)
    expect(box!.x + box!.width / 2).toBeCloseTo(FITTED.width / 2, 5)
  })

  it('omits overlays with nothing prepared', () => {
    const project = projectWith([{ id: 'a', text: 'Hello' }])
    expect(overlayScreenBoxes(project, 0, FITTED, sizeOf({}))).toEqual([])
  })
})

describe('the label a person hears', () => {
  it('is the words, not the id', () => {
    const project = projectWith([{ id: 'ov_18f2c', text: 'Sunset over the pier' }])
    expect(overlayLabel(project, 'ov_18f2c')).toBe('Text: Sunset over the pier')
  })

  it('truncates something long rather than reading a paragraph aloud', () => {
    const long = 'x'.repeat(90)
    const project = projectWith([{ id: 'a', text: long }])
    expect(overlayLabel(project, 'a')).toBe(`Text: ${'x'.repeat(40)}…`)
  })

  it('names an overlay it cannot find without throwing', () => {
    const project = projectWith([{ id: 'a', text: 'Hello' }])
    expect(overlayLabel(project, 'missing')).toBe('Text overlay')
  })
})
