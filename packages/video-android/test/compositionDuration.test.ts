import { describe, expect, it, vi } from 'vitest'
import { createVideoClip, createVideoProject, playlistOf } from '@pictor-sdk/video-core'

vi.mock('../src/player', () => ({ requireNative: vi.fn() }))
import { compositionSpikeSpec } from '../src/compositionSpike'

describe('composition source duration', () => {
  it.each([1, 2, 0.5])('does not subtract trim or apply speed %s to source duration', (speed) => {
    const clip = createVideoClip('video', { kind: 'uri', uri: 'file:///generated.mp4' }, { duration: 6_000_000 })
    clip.sourceIn = 1_191_000
    clip.sourceOut = 5_000_000
    clip.speed = speed
    const project = { ...createVideoProject(), clips: [clip] }
    const { spec, unsupported } = compositionSpikeSpec(project, { uri: '', durationUs: 0 }, source => source.uri ?? null)
    expect(unsupported).toEqual([])
    expect(spec.items[0]).toMatchObject({ startUs: 1_191_000, endUs: 5_000_000, sourceDurationUs: 6_000_000, speed })
    expect(spec.items[0]?.timelineEndUs).toBe(playlistOf(project).items[0]?.timelineEndUs)
  })
  it('passes all three compiled window ends in clip order', () => {
    const clips = [6_000_000, 4_000_000, 6_000_000].map((duration, index) =>
      createVideoClip('video', { kind: 'uri', uri: `file:///generated-${index}.mp4` }, { duration }))
    clips[0]!.sourceIn = 1_190_000
    const { spec } = compositionSpikeSpec({ ...createVideoProject(), clips }, { uri: '', durationUs: 0 }, s => s.uri ?? null)
    expect(spec.items.map(item => item.timelineEndUs)).toEqual([4_810_000, 8_810_000, 14_810_000])
    expect(spec.items.map(item => item.sourceDurationUs)).toEqual([6_000_000, 4_000_000, 6_000_000])
  })
})
