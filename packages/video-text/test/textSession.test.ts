import { VIDEO_IDENTITY, createVideoStore, type VideoProject } from '@pictor-sdk/video-core'
import { describe, expect, it } from 'vitest'
import {
  placeOverlay,
  DEFAULT_TEXT_DURATION_US,
  createTextOverlay,
  isBlankText,
  readTextData,
  retimeOverlay,
  withAlign,
  withDecoration,
  withSpanStyle,
  withText,
} from '../src/textSession'

/**
 * The text overlay, as data and as commands.
 *
 * Every edit here is a *patch* for the existing closed command set — there is no
 * text branch in the reducer and there must not be one. `overlay/add`,
 * `overlay/patch`, `overlay/move`, `overlay/trim` and `overlay/remove` already
 * exist, so timing, style and transform all inherit undo and redo without any
 * of them being handled again.
 */

const at = (start: number) => createTextOverlay({ start, text: 'Hello' })

describe('creating a text overlay', () => {
  it('places it where the playhead is, for a sensible default length', () => {
    const overlay = at(2_000_000)
    expect(overlay.type).toBe('text')
    expect(overlay.start).toBe(2_000_000)
    expect(overlay.duration).toBe(DEFAULT_TEXT_DURATION_US)
  })

  it('gives it a unique id every time', () => {
    expect(at(0).id).not.toBe(at(0).id)
  })

  it('centres it, at full opacity, with an identity scale', () => {
    // A new overlay must be visible and grabbable without being dragged first.
    const { transform, opacity } = at(0)
    expect(transform).toEqual(VIDEO_IDENTITY)
    expect(transform.scale).toBe(1)
    expect(transform.rotation).toBe(0)
    expect(opacity).toBe(1)
  })

  it('carries text data the renderer will accept', () => {
    const data = readTextData(at(0))
    expect(data).not.toBeNull()
    expect(data!.spans.map((s) => s.text)).toEqual(['Hello'])
    expect(data!.align).toBe('center')
    // Normalised, like every spatial value in a document.
    expect(data!.maxWidth).toBeGreaterThan(0)
    expect(data!.maxWidth).toBeLessThanOrEqual(1)
    expect(data!.spans[0]!.fontSize).toBeGreaterThan(0)
    expect(data!.spans[0]!.fontSize).toBeLessThan(1)
  })

  it('refuses to build one from blank text', () => {
    // An overlay nobody can see is a bug that survives save and reopen.
    for (const text of ['', '   ', '\n\t ']) {
      expect(isBlankText(text)).toBe(true)
      expect(() => createTextOverlay({ start: 0, text })).toThrow(/blank/i)
    }
    expect(isBlankText('a')).toBe(false)
  })
})

describe('reading data back', () => {
  it('returns null for an overlay that is not text', () => {
    const overlay = { ...at(0), type: 'sticker' as const }
    expect(readTextData(overlay)).toBeNull()
  })

  it('returns null rather than throwing on a malformed payload', () => {
    // A host may hand back anything a JSON round-trip produced.
    for (const data of [null, 42, 'text', {}, { spans: [] }, { spans: [{}] }]) {
      expect(readTextData({ ...at(0), data: data as never })).toBeNull()
    }
  })
})

describe('editing, as patches for the existing commands', () => {
  const overlay = at(1_000_000)

  it('replaces the words while keeping the styling', () => {
    const patch = withText(overlay, 'Goodbye')
    const next = readTextData({ ...overlay, ...patch })!
    expect(next.spans.map((s) => s.text)).toEqual(['Goodbye'])
    expect(next.spans[0]!.fontFamily).toBe(readTextData(overlay)!.spans[0]!.fontFamily)
    expect(next.align).toBe(readTextData(overlay)!.align)
  })

  it('refuses to blank the text through an edit', () => {
    // The same rule as creation, at the other end of the lifecycle: an edit
    // that empties the overlay would leave an invisible thing selected.
    expect(() => withText(overlay, '   ')).toThrow(/blank/i)
  })

  it('changes font, size, weight and colour together or one at a time', () => {
    const patch = withSpanStyle(overlay, { fontSize: 0.2, color: '#ff0000' })
    const next = readTextData({ ...overlay, ...patch })!
    expect(next.spans[0]!.fontSize).toBe(0.2)
    expect(next.spans[0]!.color).toBe('#ff0000')
    expect(next.spans[0]!.text).toBe('Hello')
    expect(next.spans[0]!.fontFamily).toBe(readTextData(overlay)!.spans[0]!.fontFamily)
  })

  it('changes alignment without touching the spans', () => {
    const next = readTextData({ ...overlay, ...withAlign(overlay, 'left') })!
    expect(next.align).toBe('left')
    expect(next.spans).toEqual(readTextData(overlay)!.spans)
  })

  it('adds and removes fill, stroke and shadow', () => {
    const decorated = { ...overlay, ...withDecoration(overlay, {
      fill: { color: '#000000', radius: 8, padding: 6, mode: 'perLine' },
      stroke: { color: '#ffffff', width: 2 },
      shadow: { color: '#00000088', blur: 4, dx: 0, dy: 2 },
    }) }
    const on = readTextData(decorated)!
    expect(on.fill?.mode).toBe('perLine')
    expect(on.stroke?.width).toBe(2)
    expect(on.shadow?.dy).toBe(2)

    // Removing is explicit, not "pass undefined and hope": a patch that merged
    // undefined would silently keep the old decoration.
    const off = readTextData({ ...decorated, ...withDecoration(decorated, {
      fill: null, stroke: null, shadow: null,
    }) })!
    expect(off.fill).toBeUndefined()
    expect(off.stroke).toBeUndefined()
    expect(off.shadow).toBeUndefined()
  })
})

describe('timing', () => {
  it('gives start and duration as an overlay/trim payload', () => {
    const overlay = at(1_000_000)
    expect(retimeOverlay(overlay, { start: 3_000_000, duration: 2_000_000 }))
      .toEqual({ start: 3_000_000, duration: 2_000_000 })
  })

  it('never produces a negative start or a zero-length overlay', () => {
    const overlay = at(1_000_000)
    expect(retimeOverlay(overlay, { start: -5_000_000 }).start).toBe(0)
    expect(retimeOverlay(overlay, { duration: 0 }).duration).toBeGreaterThan(0)
    expect(retimeOverlay(overlay, { duration: -1 }).duration).toBeGreaterThan(0)
  })

  it('leaves the field alone when it is not being changed', () => {
    const overlay = at(1_000_000)
    expect(retimeOverlay(overlay, { start: 4_000_000 }).duration).toBe(overlay.duration)
    expect(retimeOverlay(overlay, { duration: 500_000 }).start).toBe(overlay.start)
  })
})

describe('through the store, so undo covers all of it', () => {
  const project = (): VideoProject => createVideoStore().getState().project

  it('adds, patches, retimes and removes with one undo each', () => {
    const store = createVideoStore(project())
    const overlay = createTextOverlay({ start: 1_000_000, text: 'One' })

    store.dispatch({ type: 'overlay/add', overlay })
    expect(store.getState().project.overlays).toHaveLength(1)

    store.dispatch({ type: 'overlay/patch', id: overlay.id, patch: withText(overlay, 'Two') })
    expect(readTextData(store.getState().project.overlays[0]!)!.spans[0]!.text).toBe('Two')

    store.dispatch({ type: 'overlay/trim', id: overlay.id, ...retimeOverlay(overlay, { duration: 2_000_000 }) })
    expect(store.getState().project.overlays[0]!.duration).toBe(2_000_000)

    // Three edits, three undos, back to nothing — no text branch in the
    // reducer, so this is the ordinary history behaviour and not a new one.
    store.dispatch({ type: 'history/undo' })
    expect(store.getState().project.overlays[0]!.duration).toBe(DEFAULT_TEXT_DURATION_US)
    store.dispatch({ type: 'history/undo' })
    expect(readTextData(store.getState().project.overlays[0]!)!.spans[0]!.text).toBe('One')
    store.dispatch({ type: 'history/undo' })
    expect(store.getState().project.overlays).toHaveLength(0)
  })

  it('survives a JSON round trip unchanged', () => {
    // Persistence is serialize/restore, and an overlay whose data does not
    // round-trip is one that reopens wrong rather than one that fails loudly.
    const overlay = createTextOverlay({ start: 0, text: 'Round trip' })
    const decorated = { ...overlay, ...withDecoration(overlay, {
      stroke: { color: '#ffffff', width: 3 }, fill: null, shadow: null,
    }) }
    const back = JSON.parse(JSON.stringify(decorated))
    expect(back).toEqual(decorated)
    expect(readTextData(back)!.stroke?.width).toBe(3)
  })
})

describe('placing an overlay', () => {
  const base = () =>
    createTextOverlay({ text: 'hello', start: 0 as never })

  it('sets every field of the transform', () => {
    const patch = placeOverlay(base(), { x: 0.2, y: 0.8, scale: 1.5, rotation: 0.3 })
    expect(patch.transform).toEqual({ x: 0.2, y: 0.8, scale: 1.5, rotation: 0.3 })
  })

  it('allows placement outside the frame', () => {
    // Text half off the canvas is a composition the format permits; a helper
    // that clamped to 0..1 would make it unreachable.
    const patch = placeOverlay(base(), { x: -0.4, y: 1.6, scale: 1, rotation: 0 })
    expect(patch.transform).toMatchObject({ x: -0.4, y: 1.6 })
  })

  it('clamps to what the document validator accepts', () => {
    // Not narrower than `checkTransform`, and not wider: a patch from here must
    // never produce a document that fails its own validation.
    const patch = placeOverlay(base(), { x: 99, y: -99, scale: 1, rotation: 0 })
    expect(patch.transform).toMatchObject({ x: 3, y: -3 })
  })

  it('keeps scale positive', () => {
    expect((placeOverlay(base(), { x: 0.5, y: 0.5, scale: 0, rotation: 0 })
      .transform as { scale: number }).scale).toBeGreaterThan(0)
    expect((placeOverlay(base(), { x: 0.5, y: 0.5, scale: -2, rotation: 0 })
      .transform as { scale: number }).scale).toBeGreaterThan(0)
  })

  it('falls back to the overlay’s own value for a non-finite field', () => {
    // NaN reaches here from a degenerate pinch. Clamping it would park the
    // overlay on a bound rather than leaving it where it was.
    const overlay = base()
    const patch = placeOverlay(overlay, { x: NaN, y: 0.4, scale: NaN, rotation: NaN })
    expect(patch.transform).toMatchObject({
      x: overlay.transform.x,
      scale: overlay.transform.scale,
      rotation: overlay.transform.rotation,
      y: 0.4,
    })
  })

  it('carries flips only when asked', () => {
    expect(placeOverlay(base(), { x: 0.5, y: 0.5, scale: 1, rotation: 0 }).transform)
      .not.toHaveProperty('flipX')
    expect(
      placeOverlay(base(), { x: 0.5, y: 0.5, scale: 1, rotation: 0, flipX: true }).transform,
    ).toMatchObject({ flipX: true })
  })
})
