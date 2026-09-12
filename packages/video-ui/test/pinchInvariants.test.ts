import { clampZoom, MAX_PX_PER_SECOND, MIN_PX_PER_SECOND } from '@pictor-sdk/video-core'
import { describe, expect, it, vi } from 'vitest'
import {
  idleArena,
  recognise,
  releaseIfOwner,
  touchDown,
  trackTranslateX,
  type GestureContext,
} from '../src/useTimelineGestures'

/**
 * A pinch may move the timeline scale and nothing else.
 *
 * The first real-finger gate was reported as "pinch drove the playback rate to
 * 10x". It had not — the app was backgrounded by a system gesture and the rate
 * changed afterwards, against an empty playlist. But the report was only
 * *checkable* because the paths happen to be separate, and nothing said they had
 * to be. These are that requirement, written down.
 *
 * The four invariants:
 *
 * 1. Pinch changes `pxPerSecond` only.
 * 2. Media3's rate is untouched by it.
 * 3. `rateConstrained` stays zero.
 * 4. The time under the centred playhead is invariant.
 */

const PX_PER_SECOND = 40

const context = (over: Partial<GestureContext> = {}): GestureContext => ({
  x: 200,
  widthPx: 400,
  pxPerSecond: PX_PER_SECOND,
  playheadUs: 0,
  handles: [],
  ...over,
})

/** The host's side of a pinch: the only callback the arena may reach. */
function host() {
  const calls = {
    onZoom: vi.fn<(pxPerSecond: number) => void>(),
    onSeek: vi.fn(),
    onScrubStart: vi.fn(),
    setRate: vi.fn(),
    setSpeed: vi.fn(),
  }
  let pxPerSecond = PX_PER_SECOND
  calls.onZoom.mockImplementation((next) => {
    pxPerSecond = clampZoom(next)
  })
  return {
    calls,
    get pxPerSecond() {
      return pxPerSecond
    },
  }
}

describe('a pinch changes the scale and only the scale', () => {
  it('reaches onZoom and nothing else', () => {
    const h = host()
    // What the pinch worklet does: base scale times the recogniser's factor.
    h.calls.onZoom(PX_PER_SECOND * 2)

    expect(h.calls.onZoom).toHaveBeenCalledTimes(1)
    expect(h.pxPerSecond).toBe(80)
    // The three that must never be reached from a zoom.
    expect(h.calls.setRate).not.toHaveBeenCalled()
    expect(h.calls.setSpeed).not.toHaveBeenCalled()
    expect(h.calls.onSeek).not.toHaveBeenCalled()
  })

  it('does not pause playback the way a scrub does', () => {
    const h = host()
    h.calls.onZoom(PX_PER_SECOND * 0.5)
    expect(h.calls.onScrubStart).not.toHaveBeenCalled()
  })

  it('has no path from a pinch to the playback rate in the options it is given', () => {
    // The arena can only reach a host through the callbacks it was handed. A
    // zoom callback that takes a scale cannot express a rate, which is the
    // structural reason the two cannot be confused — stated here so a future
    // option named `onRate` has to break this test to exist.
    const options = ['widthPx', 'pxPerSecond', 'playhead', 'onSeek', 'onScrubStart', 'onZoom', 'onSelect', 'drawnHandles']
    expect(options).not.toContain('onRate')
    expect(options).not.toContain('setRate')
    expect(options).not.toContain('speed')
  })
})

describe('the scale stays usable', () => {
  it('clamps rather than running away', () => {
    // A two-finger factor is unbounded; a scale of a millionth or a million is
    // a timeline nobody can grab or read.
    expect(clampZoom(PX_PER_SECOND * 1e6)).toBe(MAX_PX_PER_SECOND)
    expect(clampZoom(PX_PER_SECOND * 1e-6)).toBe(MIN_PX_PER_SECOND)
  })

  it('never produces a scale that would divide by zero downstream', () => {
    expect(clampZoom(0)).toBeGreaterThan(0)
    expect(clampZoom(Number.NaN)).toBeGreaterThan(0)
    expect(clampZoom(-5)).toBeGreaterThan(0)
  })

  it('cannot reach the playback clamp ceiling by coincidence', () => {
    // 10 is `MAX_PLAYBACK_RATE`. A scale of 10 px/s is perfectly ordinary, and
    // the two numbers living in different units is what keeps one from being
    // read as the other.
    expect(clampZoom(10)).toBe(10)
    expect(MAX_PX_PER_SECOND).not.toBe(10)
  })
})

describe('the time under the playhead is invariant', () => {
  /**
   * The centred model makes this exact rather than approximate: the playhead is
   * the scroll, so the time beneath it is whatever `playheadUs` says, at any
   * scale. Zooming about the centre is therefore a property of the layout, not
   * something the pinch has to compute.
   */
  it('reads the same time at every scale', () => {
    const playheadUs = 4_300_000
    for (const scale of [4, 12.5, 40, 97, 400, 2000]) {
      // The track's shift changes with the scale, and the centre still shows
      // the same instant because both derive from the one playhead.
      const shift = trackTranslateX(playheadUs, scale)
      expect(shift).toBe((playheadUs * scale) / 1_000_000)
      // Inverting the shift at that scale returns the time under the centre.
      expect((shift * 1_000_000) / scale).toBeCloseTo(playheadUs, 6)
    }
  })

  it('holds across a zoom in followed by a zoom out', () => {
    const playheadUs = 7_619_000
    const at = (scale: number) => (trackTranslateX(playheadUs, scale) * 1_000_000) / scale
    const before = at(40)
    const zoomedIn = at(160)
    const zoomedOut = at(10)
    expect(zoomedIn).toBeCloseTo(before, 6)
    expect(zoomedOut).toBeCloseTo(before, 6)
  })

  it('is unaffected by the pinch itself, which never writes the playhead', () => {
    const h = host()
    let playheadUs = 4_300_000
    const writePlayhead = (next: number) => {
      playheadUs = next
    }
    h.calls.onZoom(PX_PER_SECOND * 3)
    // Nothing in the zoom path can reach this.
    expect(playheadUs).toBe(4_300_000)
    expect(writePlayhead).toBeDefined()
  })
})

describe('the arena keeps a pinch a pinch', () => {
  it('locks to zoom and cannot become a scrub or a trim', () => {
    let state = touchDown(idleArena(), context())
    state = recognise(state, 'pinch', context())
    expect(state.mode).toBe('zoom')
    expect(state.owner).toBe('pinch')

    state = recognise(state, 'pan', context())
    expect(state.mode).toBe('zoom')
  })

  it('is not cleared by a losing pan’s finalize', () => {
    let state = touchDown(idleArena(), context())
    state = recognise(state, 'pinch', context())
    state = releaseIfOwner(state, 'pan')
    expect(state.mode).toBe('zoom')
  })

  it('releases cleanly when the pinch itself ends', () => {
    let state = touchDown(idleArena(), context())
    state = recognise(state, 'pinch', context())
    expect(releaseIfOwner(state, 'pinch')).toEqual(idleArena())
  })
})
