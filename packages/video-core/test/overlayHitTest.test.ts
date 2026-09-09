import { describe, expect, it } from 'vitest'
import {
  hitTestOverlays,
  overlayLocalPoint,
  withinSize,
  type ProjectPoint,
} from '../src/overlayHitTest'
import type { SceneOverlay } from '../src/scene'

/**
 * Selecting what the eye is pointing at.
 *
 * Every case here is one where a second, independently-derived placement
 * convention would still agree — except the rotated and the overlapping ones,
 * which is exactly why those are the interesting tests.
 */

const overlay = (over: Partial<SceneOverlay> = {}): SceneOverlay => ({
  op: 'overlay',
  overlayId: 'a',
  kind: 'text',
  resourceId: 'a',
  matrix: [1, 0, 0, 1, 100, 100],
  opacity: 1,
  z: 0,
  ...over,
})

const SIZE = { width: 40, height: 20 }
const sizes = (map: Record<string, { width: number; height: number }>) => (id: string) => map[id]

describe('a point in the overlay’s own box', () => {
  it('puts the placement at the centre of the measured box', () => {
    // The compositor translates by the matrix offset and then centres the box,
    // so the offset names the middle of the text, not its corner.
    const local = overlayLocalPoint(overlay(), SIZE, { x: 100, y: 100 })
    expect(local).toEqual({ x: 20, y: 10 })
  })

  it('accepts the corners and rejects just outside them', () => {
    const c = overlay()
    expect(withinSize(overlayLocalPoint(c, SIZE, { x: 80, y: 90 })!, SIZE)).toBe(true)
    expect(withinSize(overlayLocalPoint(c, SIZE, { x: 120, y: 110 })!, SIZE)).toBe(true)
    expect(withinSize(overlayLocalPoint(c, SIZE, { x: 79.5, y: 100 })!, SIZE)).toBe(false)
    expect(withinSize(overlayLocalPoint(c, SIZE, { x: 100, y: 110.5 })!, SIZE)).toBe(false)
  })

  it('inverts a scale', () => {
    const c = overlay({ matrix: [2, 0, 0, 2, 100, 100] })
    // Half-extent is scaled too: 40 wide at 2x reaches 40 units either side.
    expect(withinSize(overlayLocalPoint(c, SIZE, { x: 139, y: 100 })!, SIZE)).toBe(true)
    expect(withinSize(overlayLocalPoint(c, SIZE, { x: 141, y: 100 })!, SIZE)).toBe(false)
  })

  it('inverts a rotation the right way round', () => {
    /*
      The case that catches a transposed 2×2. A quarter turn maps the box's
      long axis onto the vertical, so a point 19 units *above* the centre is
      inside and one 19 units to its right is not — the opposite of the
      unrotated answer, and the opposite of what the transpose would say.
    */
    const c = overlay({ matrix: [0, 1, -1, 0, 100, 100] })
    expect(withinSize(overlayLocalPoint(c, SIZE, { x: 100, y: 119 })!, SIZE)).toBe(true)
    expect(withinSize(overlayLocalPoint(c, SIZE, { x: 119, y: 100 })!, SIZE)).toBe(false)
    expect(withinSize(overlayLocalPoint(c, SIZE, { x: 109, y: 100 })!, SIZE)).toBe(true)
  })

  it('refuses a collapsed matrix rather than dividing by zero', () => {
    // A zero scale covers no area. Nothing can land on it.
    expect(overlayLocalPoint(overlay({ matrix: [0, 0, 0, 0, 100, 100] }), SIZE, { x: 100, y: 100 })).toBeNull()
    expect(overlayLocalPoint(overlay({ matrix: [1, 2, 2, 4, 0, 0] }), SIZE, { x: 0, y: 0 })).toBeNull()
  })
})

describe('what cannot be selected', () => {
  const point: ProjectPoint = { x: 100, y: 100 }

  it('skips an overlay with no measured size', () => {
    // Pending and invalid both arrive here as an absent size: they painted
    // nothing, so a tap cannot have landed on them.
    expect(hitTestOverlays([overlay()], sizes({}), point)).toBeNull()
  })

  it('skips an overlay measured to an empty box', () => {
    expect(hitTestOverlays([overlay()], sizes({ a: { width: 0, height: 20 } }), point)).toBeNull()
  })

  it('skips a fully transparent overlay', () => {
    expect(hitTestOverlays([overlay({ opacity: 0 })], sizes({ a: SIZE }), point)).toBeNull()
  })

  it('selects one that is merely faint', () => {
    const hit = hitTestOverlays([overlay({ opacity: 0.02 })], sizes({ a: SIZE }), point)
    expect(hit?.overlayId).toBe('a')
  })

  it('skips kinds it was not asked for', () => {
    const c = overlay({ kind: 'sticker' })
    expect(hitTestOverlays([c], sizes({ a: SIZE }), point, { kinds: ['text'] })).toBeNull()
    expect(hitTestOverlays([c], sizes({ a: SIZE }), point, { kinds: ['sticker'] })?.overlayId).toBe('a')
  })

  it('returns null on an empty scene', () => {
    expect(hitTestOverlays([], sizes({}), point)).toBeNull()
  })
})

describe('overlapping overlays', () => {
  const both = { a: SIZE, b: SIZE }
  const point: ProjectPoint = { x: 100, y: 100 }

  it('selects the visually topmost', () => {
    const lower = overlay({ overlayId: 'a', z: 0 })
    const upper = overlay({ overlayId: 'b', z: 1 })
    expect(hitTestOverlays([lower, upper], sizes(both), point)?.overlayId).toBe('b')
    // Order in the array must not change the answer; z decides.
    expect(hitTestOverlays([upper, lower], sizes(both), point)?.overlayId).toBe('b')
  })

  it('falls through to the one actually under the finger', () => {
    // The topmost is elsewhere, so the tap belongs to the one below it even
    // though it is further back.
    const lower = overlay({ overlayId: 'a', z: 0 })
    const upper = overlay({ overlayId: 'b', z: 5, matrix: [1, 0, 0, 1, 500, 500] })
    expect(hitTestOverlays([lower, upper], sizes(both), point)?.overlayId).toBe('a')
  })

  it('ignores a topmost overlay that is pending', () => {
    // It is on top in the document and absent from the screen. The tap belongs
    // to what was actually drawn.
    const lower = overlay({ overlayId: 'a', z: 0 })
    const pending = overlay({ overlayId: 'b', z: 9 })
    expect(hitTestOverlays([lower, pending], sizes({ a: SIZE }), point)?.overlayId).toBe('a')
  })

  it('breaks a z tie on paint order, deterministically', () => {
    const first = overlay({ overlayId: 'a', z: 3 })
    const second = overlay({ overlayId: 'b', z: 3 })
    expect(hitTestOverlays([first, second], sizes(both), point)?.overlayId).toBe('b')
  })
})

describe('what the hit reports', () => {
  it('carries the local point and the box that was hit', () => {
    const hit = hitTestOverlays([overlay({ z: 2 })], sizes({ a: SIZE }), { x: 90, y: 95 })
    expect(hit).toEqual({
      overlayId: 'a',
      z: 2,
      local: { x: 10, y: 5 },
      size: SIZE,
    })
  })
})

describe('a live gesture’s placement goes through the resolver', () => {
  it('overrides only the dragged overlay, and only its placement', async () => {
    const { createVideoProject, resolveVideoScene } = await import('../src/index')
    const base = createVideoProject({ size: { width: 1000, height: 1000 } })
    const project = {
      ...base,
      overlays: [
        {
          id: 'a',
          type: 'text',
          start: 0,
          duration: 5_000_000,
          transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
          opacity: 1,
          data: { spans: [{ text: 'a' }], align: 'center', maxWidth: 0.8 },
        },
        {
          id: 'b',
          type: 'text',
          start: 0,
          duration: 5_000_000,
          transform: { x: 0.25, y: 0.25, scale: 1, rotation: 0 },
          opacity: 1,
          data: { spans: [{ text: 'b' }], align: 'center', maxWidth: 0.8 },
        },
      ],
    } as never

    const committed = resolveVideoScene(project, 0)
    const dragged = resolveVideoScene(project, 0, {
      overlayTransformDraft: { id: 'a', transform: { x: 0.9, y: 0.1, scale: 2, rotation: 0 } },
    })

    const overlayOf = (scene: { commands: readonly unknown[] }, id: string) =>
      scene.commands.find(
        (c) => (c as { op: string; overlayId?: string }).op === 'overlay' &&
          (c as { overlayId: string }).overlayId === id,
      ) as { matrix: readonly number[]; z: number }

    // The dragged one moved and scaled.
    expect(overlayOf(dragged, 'a').matrix[4]).toBeCloseTo(900, 5)
    expect(overlayOf(dragged, 'a').matrix[5]).toBeCloseTo(100, 5)
    expect(overlayOf(dragged, 'a').matrix[0]).toBeCloseTo(2, 5)

    // The other did not.
    expect(overlayOf(dragged, 'b').matrix).toEqual(overlayOf(committed, 'b').matrix)

    // Ordering is untouched: a draft is not a reordering.
    expect(overlayOf(dragged, 'a').z).toBe(overlayOf(committed, 'a').z)
    expect(overlayOf(dragged, 'b').z).toBe(overlayOf(committed, 'b').z)
  })

  it('is absent from an export, which always resolves the document', async () => {
    const { createVideoProject, resolveVideoScene } = await import('../src/index')
    const base = createVideoProject({ size: { width: 1000, height: 1000 } })
    const project = {
      ...base,
      overlays: [
        {
          id: 'a',
          type: 'text',
          start: 0,
          duration: 5_000_000,
          transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
          opacity: 1,
          data: { spans: [{ text: 'a' }], align: 'center', maxWidth: 0.8 },
        },
      ],
    } as never
    // No option supplied is the export path, and it must be the committed one.
    const a = resolveVideoScene(project, 0)
    const b = resolveVideoScene(project, 0, {})
    expect(a.commands).toEqual(b.commands)
  })
})
