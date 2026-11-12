import { describe, expect, it } from 'vitest'
import type { EditorDocument, Layer } from '@pictor-sdk/core'
import { VIDEO_SCHEMA_VERSION } from '@pictor-sdk/video-core'
import { storyDocumentToVideoProject } from '../src/storyVideo'

const layer = (id: string, type: string, data: Record<string, unknown> = {}): Layer =>
  ({
    id,
    type,
    transform: { x: 0.4, y: 0.6, scale: 0.8, rotation: 0.2 },
    opacity: 0.7,
    blendMode: 'normal',
    data,
  }) as Layer

const animated = (id: string, loop: number): Layer =>
  layer(id, 'sticker', {
    source: `file:///${id}.gif`,
    animated: true,
    animation: { frameCount: 12, frameDurationsUs: [80_000], loopDurationUs: loop },
    intrinsic: { width: 256, height: 256 },
  })

const doc = (layers: Layer[]): EditorDocument => ({
  id: 'story',
  size: { width: 1080, height: 1920 },
  background: { kind: 'color', color: '#ffeeee' },
  layers,
  schemaVersion: 1,
})

describe('a still story becomes a photo-base video project', () => {
  it('keeps everything below the lowest animation in the base and the rest in z-order', () => {
    const result = storyDocumentToVideoProject(
      doc([layer('bg', 'image'), animated('anim', 900_000), layer('text', 'text')]),
    )
    expect(result.baseDocument.layers.map((item) => item.id)).toEqual(['bg'])
    expect(result.animatedLayerIds).toEqual(['anim'])
    expect(result.project.overlays.map((item) => item.id)).toEqual(['anim', 'story-run-text'])
    expect(result.project.clips[0]!.kind).toBe('photo')
    expect(result.project.clips[0]!.sourceOut).toBe(5_000_000)
    expect(result.project.schemaVersion).toBe(VIDEO_SCHEMA_VERSION)
    expect(result.baseDocument.background).toEqual({ kind: 'color', color: '#ffeeee' })
    expect(result.durationUs).toBe(5_000_000)
  })

  it('puts an animation under a static layer above it in the overlay list', () => {
    const result = storyDocumentToVideoProject(
      doc([layer('base', 'image'), layer('static', 'sticker'), animated('anim', 900_000), layer('top', 'sticker')]),
    )
    expect(result.baseDocument.layers.map((item) => item.id)).toEqual(['base', 'static'])
    expect(result.project.overlays.map((item) => item.id)).toEqual([
      'anim',
      'story-run-top',
    ])
  })

  it('uses the longest loop when it exceeds five seconds', () => {
    const result = storyDocumentToVideoProject(
      doc([layer('base', 'image'), animated('anim', 8_500_000), layer('still', 'text')]),
    )
    expect(result.durationUs).toBe(8_500_000)
    expect(result.project.overlays.every((item) => item.duration === 8_500_000)).toBe(true)
  })

  it('caps duration at fifteen seconds', () => {
    const result = storyDocumentToVideoProject(
      doc([layer('base', 'image'), animated('anim', 30_000_000)]),
      { minimumDurationUs: 5_000_000, maximumDurationUs: 15_000_000 },
    )
    expect(result.durationUs).toBe(15_000_000)
  })

  it('refuses a document with no animation', () => {
    expect(() => storyDocumentToVideoProject(doc([layer('base', 'image')]))).toThrow(/no animated layer/)
  })

  it('keeps two animations independent and transforms intact', () => {
    const result = storyDocumentToVideoProject(
      doc([layer('base', 'image'), animated('one', 600_000), animated('two', 1_200_000)]),
    )
    expect(result.project.overlays.map((item) => item.id)).toEqual(['one', 'two'])
    for (const overlay of result.project.overlays) {
      expect(overlay.transform).toMatchObject({ x: 0.4, y: 0.6, scale: 0.8, rotation: 0.2 })
      expect(overlay.opacity).toBe(0.7)
    }
  })
})
