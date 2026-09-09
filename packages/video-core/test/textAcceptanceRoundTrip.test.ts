import { describe, expect, it } from 'vitest'
import {
  assignOverlayLanes,
  createVideoClip,
  createVideoProject,
  deserializeVideo,
  serializeVideo,
} from '../src/index'
import type { VideoOverlay, VideoProject } from '../src/types'

/**
 * Close and reopen must reproduce the acceptance document exactly.
 *
 * Built here rather than imported from the example: this package may not depend
 * on an app, and the property under test is the serializer's, not the fixture's.
 * The shape mirrors the acceptance project — three clips at three speeds, two
 * overlays that differ in every styling dimension, both carrying a non-identity
 * transform and an authoritative `fontId`.
 *
 * Font identity is the one worth naming. A round trip that dropped `fontId`
 * while keeping `fontFamily` would reopen looking correct and would resolve to
 * a different face on a device whose family list differs — the failure the
 * injected-catalog contract exists to prevent, arriving through persistence
 * instead of through rendering.
 */

const project = (): VideoProject => {
  const base = createVideoProject({ size: { width: 1080, height: 1920 } })
  const clips = [
    createVideoClip('video', { kind: 'uri', uri: 'x://a' }, { duration: 10_000_000 as never }, { speed: 1 }),
    createVideoClip('video', { kind: 'uri', uri: 'x://b' }, { duration: 6_000_000 as never }, { speed: 2 }),
    createVideoClip('video', { kind: 'uri', uri: 'x://c' }, { duration: 10_000_000 as never }, { speed: 0.5 }),
  ]
  const overlays: VideoOverlay[] = [
    {
      id: 'text_sunrise', type: 'text', start: 8_000_000 as never, duration: 4_000_000 as never,
      transform: { x: 0.42, y: 0.28, scale: 1.25, rotation: 0.12 }, opacity: 1,
      data: {
        spans: [{ text: 'Sunrise over the long bay', color: '#ffcc00', fontId: 'system',
                  fontFamily: 'System', fontSize: 0.075, fontWeight: 700 }],
        align: 'left', maxWidth: 0.95, stroke: { color: '#3a1d00', width: 0.006 },
      } as never,
    },
    {
      id: 'text_hills', type: 'text', start: 11_000_000 as never, duration: 4_000_000 as never,
      transform: { x: 0.58, y: 0.72, scale: 0.9, rotation: -0.08 }, opacity: 1,
      data: {
        spans: [{ text: 'and over the hills', color: '#ffffff', fontId: 'system',
                  fontFamily: 'System', fontSize: 0.055, fontWeight: 400 }],
        align: 'center', maxWidth: 0.6,
        fill: { color: '#00000099', radius: 0.012, padding: 0.02, mode: 'perLine' },
        shadow: { color: '#000000cc', blur: 0.01, dx: 0.004, dy: 0.006 },
      } as never,
    },
  ]
  return { ...base, clips, overlays }
}

const reopened = () => deserializeVideo(serializeVideo(project()))

describe('close and reopen', () => {
  it('reproduces the project JSON byte for byte', () => {
    // The strongest statement available: serialize, parse, serialize again.
    // Anything the format drops or reorders shows up here.
    const once = serializeVideo(project())
    const twice = serializeVideo(deserializeVideo(once))
    expect(twice).toBe(once)
  })

  it('preserves font identity, not merely the family', () => {
    for (const o of reopened().overlays) {
      const span = (o.data as { spans: Array<{ fontId?: string; fontFamily?: string }> }).spans[0]!
      expect(span.fontId).toBe('system')
      expect(span.fontFamily).toBe('System')
    }
  })

  it('preserves both spans exactly', () => {
    expect(reopened().overlays.map((o) => [o.id, o.start, o.duration])).toEqual([
      ['text_sunrise', 8_000_000, 4_000_000],
      ['text_hills', 11_000_000, 4_000_000],
    ])
  })

  it('preserves both transforms exactly, including rotation and scale', () => {
    expect(reopened().overlays.map((o) => o.transform)).toEqual([
      { x: 0.42, y: 0.28, scale: 1.25, rotation: 0.12 },
      { x: 0.58, y: 0.72, scale: 0.9, rotation: -0.08 },
    ])
  })

  it('preserves styling and decoration', () => {
    const [a, b] = reopened().overlays.map((o) => o.data as never as {
      align: string; maxWidth: number
      stroke?: unknown; fill?: unknown; shadow?: unknown
      spans: Array<{ color: string; fontSize: number; fontWeight: number }>
    })
    expect([a!.align, a!.maxWidth, a!.spans[0]!.color]).toEqual(['left', 0.95, '#ffcc00'])
    expect([b!.align, b!.maxWidth, b!.spans[0]!.color]).toEqual(['center', 0.6, '#ffffff'])
    expect(a!.stroke).toEqual({ color: '#3a1d00', width: 0.006 })
    expect(a!.fill).toBeUndefined()
    expect(b!.fill).toEqual({ color: '#00000099', radius: 0.012, padding: 0.02, mode: 'perLine' })
    expect(b!.shadow).toEqual({ color: '#000000cc', blur: 0.01, dx: 0.004, dy: 0.006 })
  })

  it('preserves ordering', () => {
    expect(reopened().overlays.map((o) => o.id)).toEqual(['text_sunrise', 'text_hills'])
  })

  it('assigns the same lanes after reopening', () => {
    expect(assignOverlayLanes(reopened().overlays, { type: 'text' })).toEqual(
      assignOverlayLanes(project().overlays, { type: 'text' }),
    )
  })

  it('assigns the same lanes even if reopening reorders the array', () => {
    // A migration or merge may hand overlays back in any order; the drawn
    // result must not move.
    const after = reopened()
    const key = (l: { overlayId: string; lane: number }) => `${l.overlayId}:${l.lane}`
    expect(
      assignOverlayLanes([...after.overlays].reverse(), { type: 'text' }).map(key).sort(),
    ).toEqual(assignOverlayLanes(project().overlays, { type: 'text' }).map(key).sort())
  })

  it('preserves clip speeds, so every seam reopens where it was', () => {
    expect(reopened().clips.map((c) => c.speed)).toEqual([1, 2, 0.5])
  })
})
