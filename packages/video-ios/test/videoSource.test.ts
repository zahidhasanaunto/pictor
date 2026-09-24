import { describe, expect, it, vi } from 'vitest'
/*
  The module, not the barrel.

  `../src` also exports `useIosVideoFrame`, which imports Reanimated and with it
  React Native's Flow-typed sources — unparseable in a plain Node test. The
  parts worth unit-testing here are the pure ones, and they have no such
  dependency; the frame loop is a device concern and is tested there.
*/
import {
  msFromUs,
  usFromMillis,
  wrapSkiaVideo,
  type SkiaVideoLike,
} from '../src/videoSource'

const fakeVideo = (over: Partial<SkiaVideoLike> = {}): SkiaVideoLike => ({
  duration: () => 6000,
  framerate: () => 30,
  nextImage: () => null,
  seek: vi.fn(),
  rotation: () => 0,
  size: () => ({ width: 540, height: 960 }),
  play: vi.fn(),
  pause: vi.fn(),
  setVolume: vi.fn(),
  ...over,
})

describe('time at the boundary', () => {
  it('reads the duration as milliseconds, which is what Skia returns', () => {
    /*
      The defect the first device run found. `RNSkAppleVideo` stores
      `CMTimeGetSeconds(time) * 1000`; the JavaScript type says `number`.
      Reading it as seconds made a six-second clip a six-thousand-second
      timeline, and only the readout on the phone showed it.
    */
    expect(usFromMillis(6000)).toBe(6_000_000)
  })

  it('rounds rather than truncates', () => {
    // A 6 s asset reported as 5999.9994 ms must not become a timeline a
    // microsecond short — that accumulates across a playlist.
    expect(usFromMillis(5999.9994)).toBe(5_999_999)
    expect(usFromMillis(5999.9996)).toBe(6_000_000)
  })

  it('seeks in the milliseconds Skia expects', () => {
    expect(msFromUs(1_500_000)).toBe(1500)
  })
})

describe('the wrapped source', () => {
  it('opens paused at the beginning, whatever the decoder was doing', () => {
    /*
      `RNSkAppleVideo::setupPlayer` ends with `play()`. A source that arrives
      already running had played its whole six seconds before the first
      screenshot, and `play` on an ended item does nothing — which looks like
      broken playback and is really an undefined starting state.
    */
    const pause = vi.fn()
    const seek = vi.fn()
    const source = wrapSkiaVideo(fakeVideo({ pause, seek }))
    expect(pause).toHaveBeenCalledTimes(1)
    expect(seek).toHaveBeenCalledWith(0)
    expect(source.pendingSeekUs).toBe(0)
  })

  it('converts a seek and remembers what was asked for', () => {
    const seek = vi.fn()
    const source = wrapSkiaVideo(fakeVideo({ seek }))
    source.seek(2_000_000)
    expect(seek).toHaveBeenCalledWith(2000)
    // The transport's seek is asynchronous, so what was *asked for* is the only
    // thing a caller can compare a settled frame against.
    expect(source.pendingSeekUs).toBe(2_000_000)
  })

  it('pauses when disposed, so no player decodes behind a dead screen', () => {
    const pause = vi.fn()
    const source = wrapSkiaVideo(fakeVideo({ pause }))
    // One for the normalised open, one for the disposal.
    source.dispose()
    expect(pause).toHaveBeenCalledTimes(2)
  })

  it('does nothing after disposal', () => {
    const play = vi.fn()
    const seek = vi.fn()
    const source = wrapSkiaVideo(fakeVideo({ play, seek }))
    seek.mockClear()
    source.dispose()
    source.play()
    source.seek(1_000_000)
    expect(source.nextFrame()).toBeNull()
    expect(play).not.toHaveBeenCalled()
    expect(seek).not.toHaveBeenCalled()
  })

  it('disposes once, however often it is asked', () => {
    const pause = vi.fn()
    const source = wrapSkiaVideo(fakeVideo({ pause }))
    source.dispose()
    source.dispose()
    expect(pause).toHaveBeenCalledTimes(2)
  })

  it('carries the container metadata a timeline needs', () => {
    const source = wrapSkiaVideo(fakeVideo({ rotation: () => 90 }))
    expect(source.durationUs).toBe(6_000_000)
    expect(source.fps).toBe(30)
    expect(source.size).toEqual({ width: 540, height: 960 })
    expect(source.rotation).toBe(90)
  })
})
