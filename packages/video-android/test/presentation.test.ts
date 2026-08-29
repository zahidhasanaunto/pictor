import { describe, expect, it } from 'vitest'
import {
  admit,
  collect,
  counters,
  createRing,
  outstanding,
  present,
  retireAll,
  shouldPublish,
  supersede,
  RETIRE_LAG_TICKS,
  type NativeFrame,
  type Ring,
} from '../src/presentation'

/**
 * The presentation ring.
 *
 * A frame is a borrowed `AHardwareBuffer`, and the renderer draws it
 * asynchronously — on the UI thread, after the JS call that handed it over has
 * returned. So "a newer frame arrived" is **not** evidence that the older one
 * has stopped being drawn, and releasing on that basis is a use-after-free on
 * the compositor's own memory. That is exactly what a black canvas looked like
 * from JS: images created, disposed a tick later, nothing on screen.
 *
 * So a frame holds an explicit lease from decoder output to completed draw:
 *
 *     free → decoded → presented → retiring → free
 *
 * and only `collect` frees it, only after the renderer has demonstrably moved
 * on. All pure, so the lifetime rules are settled here rather than on a device.
 */

const frame = (ptsUs: number, generation = 1, id = ptsUs): NativeFrame => ({
  id,
  pointer: BigInt(0x1000 + id),
  ptsUs,
  generation,
  width: 1080,
  height: 1920,
})

function recorder() {
  const released: number[] = []
  return { released, release: (id: number) => released.push(id) }
}

describe('the ring is bounded and every slot is accounted for', () => {
  it('starts empty with nothing outstanding', () => {
    const ring = createRing(4)
    expect(outstanding(ring)).toBe(0)
    expect(counters(ring)).toMatchObject({ acquired: 0, presented: 0, dropped: 0, retired: 0 })
  })

  it('never holds more than its capacity, however many frames arrive', () => {
    const sink = recorder()
    let ring: Ring = createRing(4)
    for (let i = 0; i < 50; i++) ring = admit(ring, frame(i * 33_000, 1, i), sink.release, 0)
    expect(outstanding(ring)).toBeLessThanOrEqual(4)
  })

  it('accounts for every frame exactly once: acquired = presented-or-dropped + held', () => {
    const sink = recorder()
    let ring: Ring = createRing(4)
    for (let i = 0; i < 30; i++) {
      ring = admit(ring, frame(i * 33_000, 1, i), sink.release, i)
      ring = present(ring, i * 33_000, i).ring
      ring = collect(ring, i, sink.release)
    }
    const c = counters(ring)
    expect(c.acquired).toBe(30)
    // Nothing vanishes: everything acquired is either released or still held.
    expect(c.retired + c.dropped + outstanding(ring)).toBe(c.acquired)
    expect(new Set(sink.released).size).toBe(sink.released.length)
  })

  it('releases a frame it cannot admit, rather than leaking it', () => {
    const sink = recorder()
    let ring: Ring = createRing(2)
    // Fill with presented frames that cannot be evicted yet.
    ring = admit(ring, frame(0, 1, 1), sink.release, 0)
    ring = present(ring, 0, 0).ring
    ring = admit(ring, frame(33_000, 1, 2), sink.release, 0)
    ring = present(ring, 33_000, 0).ring
    ring = admit(ring, frame(66_000, 1, 3), sink.release, 0)
    expect(sink.released).toContain(3)
    expect(counters(ring).dropped).toBe(1)
  })
})

describe('a presented frame is never freed because a newer one arrived', () => {
  it('keeps the presented frame alive when the next is admitted', () => {
    const sink = recorder()
    let ring: Ring = createRing(4)
    ring = admit(ring, frame(0, 1, 1), sink.release, 0)
    ring = present(ring, 0, 0).ring
    const withNext = admit(ring, frame(33_000, 1, 2), sink.release, 1)
    expect(sink.released).toEqual([])
    // Both are still leased: the new one to be shown, the old one possibly
    // still being drawn.
    expect(outstanding(withNext)).toBe(2)
  })

  it('keeps it alive even once a newer frame is presented', () => {
    // The renderer may still be mid-draw with the old one. This is the exact
    // bug that produced a black canvas.
    const sink = recorder()
    let ring: Ring = createRing(4)
    ring = admit(ring, frame(0, 1, 1), sink.release, 0)
    ring = present(ring, 0, 0).ring
    ring = admit(ring, frame(33_000, 1, 2), sink.release, 1)
    ring = present(ring, 33_000, 1).ring
    const early = collect(ring, 1, sink.release)
    expect(sink.released).toEqual([])
    // Still leased: the lag has not elapsed, so the renderer may be mid-draw.
    expect(outstanding(early)).toBe(2)
  })

  it('frees it only after the renderer has had a full lag to move on', () => {
    const sink = recorder()
    let ring: Ring = createRing(4)
    ring = admit(ring, frame(0, 1, 1), sink.release, 0)
    ring = present(ring, 0, 0).ring
    ring = admit(ring, frame(33_000, 1, 2), sink.release, 1)
    ring = present(ring, 33_000, 1).ring
    ring = collect(ring, 1 + RETIRE_LAG_TICKS, sink.release)
    expect(sink.released).toEqual([1])
    expect(counters(ring).retired).toBe(1)
  })

  it('never frees the frame currently on screen, however long it stays', () => {
    const sink = recorder()
    let ring: Ring = createRing(4)
    ring = admit(ring, frame(0, 1, 1), sink.release, 0)
    ring = present(ring, 0, 0).ring
    for (let tick = 0; tick < 500; tick++) ring = collect(ring, tick, sink.release)
    expect(sink.released).toEqual([])
    expect(outstanding(ring)).toBe(1)
  })
})

describe('choosing what to present against the audio clock', () => {
  const filled = (...pts: number[]) => {
    const sink = recorder()
    let ring = createRing(8)
    for (const p of pts) ring = admit(ring, frame(p, 1, p), sink.release, 0)
    return { ring, sink }
  }

  it('presents the newest frame at or before audio time', () => {
    const { ring } = filled(0, 33_000, 66_000, 99_000)
    expect(present(ring, 70_000, 0).frame?.ptsUs).toBe(66_000)
  })

  it('holds the current frame when the next is still early', () => {
    let { ring } = filled(0, 100_000)
    const first = present(ring, 10_000, 0)
    ring = first.ring
    expect(first.frame?.ptsUs).toBe(0)
    const held = present(ring, 50_000, 1)
    expect(held.frame?.ptsUs).toBe(0)
    expect(held.changed).toBe(false)
  })

  it('balances the audit when catching up overtakes several frames', () => {
    // The case the earlier accounting got wrong: an overtaken frame was counted
    // as dropped by `present` and again as retired by `collect`, so the ledger
    // showed more frames released than were ever acquired. That reads exactly
    // like a double release, which is the one bug this audit exists to catch —
    // so a false positive here is expensive.
    const sink = recorder()
    let ring = createRing(8)
    for (const pts of [0, 33_000, 66_000, 99_000]) {
      ring = admit(ring, frame(pts, 1, pts), sink.release, 0)
    }
    ring = present(ring, 99_000, 5).ring
    const settled = collect(ring, 5 + RETIRE_LAG_TICKS, sink.release)
    const c = counters(settled)
    expect(outstanding(settled)).toBe(1)
    expect(c.retired + c.dropped + outstanding(settled)).toBe(c.acquired)
    expect(new Set(sink.released).size).toBe(sink.released.length)
  })

  it('skips straight to the newest due frame when decoding fell behind', () => {
    // Catching up must not walk every intermediate frame: that is how video
    // stays a second behind audio for ever instead of converging.
    const { ring } = filled(0, 33_000, 66_000, 99_000, 132_000)
    const shown = present(ring, 132_000, 0)
    expect(shown.frame?.ptsUs).toBe(132_000)
    // The four it skipped are retiring, not dropped — they are still leased,
    // and `collect` is what accounts for them.
    expect(shown.ring.slots.filter((s) => s.state === 'retiring')).toHaveLength(4)
  })

  it('presents nothing before the first frame is due', () => {
    const { ring } = filled(50_000)
    expect(present(ring, 10_000, 0).frame).toBeNull()
  })

  it('reports whether the presented frame actually changed', () => {
    let { ring } = filled(0, 33_000)
    const a = present(ring, 40_000, 0)
    ring = a.ring
    expect(a.changed).toBe(true)
    const b = present(ring, 45_000, 1)
    expect(b.changed).toBe(false)
    expect(b.frame?.ptsUs).toBe(33_000)
  })
})

describe('generations: a seek must not leave a stale frame on screen', () => {
  it('refuses a frame decoded before the bump', () => {
    const sink = recorder()
    let ring: Ring = createRing(4)
    ring = supersede(ring, sink.release)
    ring = admit(ring, frame(0, 1, 7), sink.release, 0)
    expect(sink.released).toEqual([7])
    expect(outstanding(ring)).toBe(0)
  })

  it('drops decoded frames from the old generation immediately', () => {
    const sink = recorder()
    let ring: Ring = createRing(4)
    ring = admit(ring, frame(0, 1, 1), sink.release, 0)
    ring = admit(ring, frame(33_000, 1, 2), sink.release, 0)
    const superseded = supersede(ring, sink.release)
    expect(sink.released.sort()).toEqual([1, 2])
    expect(outstanding(superseded)).toBe(0)
  })

  it('keeps the presented frame through a seek until its replacement is drawn', () => {
    // Freeing it here would blank the canvas mid-scrub. It stays leased, but it
    // can never be presented again because its generation is gone.
    const sink = recorder()
    let ring: Ring = createRing(4)
    ring = admit(ring, frame(0, 1, 1), sink.release, 0)
    ring = present(ring, 0, 0).ring
    ring = supersede(ring, sink.release)
    expect(sink.released).toEqual([])
    expect(present(ring, 5_000_000, 1).frame?.id).toBe(1)

    // …and it is freed once a current-generation frame takes its place.
    ring = admit(ring, frame(5_000_000, ring.generation, 9), sink.release, 1)
    const shown = present(ring, 5_000_000, 1)
    expect(shown.frame?.id).toBe(9)
    const settled = collect(shown.ring, 1 + RETIRE_LAG_TICKS, sink.release)
    expect(sink.released).toEqual([1])
    expect(outstanding(settled)).toBe(1)
  })

  it('bumps to a generation that was never current before', () => {
    let ring: Ring = createRing(4)
    const seen = new Set([ring.generation])
    const sink = recorder()
    for (let i = 0; i < 50; i++) {
      ring = supersede(ring, sink.release)
      expect(seen.has(ring.generation)).toBe(false)
      seen.add(ring.generation)
    }
  })
})

describe('the renderer is told to re-read when the screen is stale', () => {
  it('publishes when a different frame was chosen', () => {
    expect(shouldPublish(true, false, true)).toBe(true)
  })

  it('publishes after a seek even though nothing newly changed', () => {
    // The seek defect exactly: the ring already holds the right frame, so
    // `present` reports no change and the renderer keeps drawing the pre-seek
    // picture while position and drift read perfectly.
    expect(shouldPublish(false, true, true)).toBe(true)
  })

  it('does not publish when nothing changed and nothing is pending', () => {
    expect(shouldPublish(false, false, true)).toBe(false)
  })

  it('never publishes without a frame to publish', () => {
    // The pending flag must survive until there is something to show, or a seek
    // that outruns the decoder would clear it against an empty ring.
    expect(shouldPublish(false, true, false)).toBe(false)
    expect(shouldPublish(true, true, false)).toBe(false)
  })
})

describe('teardown releases everything exactly once', () => {
  it('frees decoded and presented frames alike', () => {
    const sink = recorder()
    let ring: Ring = createRing(4)
    ring = admit(ring, frame(0, 1, 1), sink.release, 0)
    ring = present(ring, 0, 0).ring
    ring = admit(ring, frame(33_000, 1, 2), sink.release, 0)
    ring = retireAll(ring, sink.release)
    expect(sink.released.sort((a, b) => a - b)).toEqual([1, 2])
    expect(outstanding(ring)).toBe(0)
  })

  it('is idempotent, because disposal races with in-flight callbacks', () => {
    const sink = recorder()
    let ring: Ring = createRing(4)
    ring = admit(ring, frame(0, 1, 1), sink.release, 0)
    ring = retireAll(ring, sink.release)
    const twice = retireAll(ring, sink.release)
    expect(sink.released).toEqual([1])
    expect(twice).toBe(ring)
  })

  it('refuses new frames afterwards and releases them', () => {
    const sink = recorder()
    let ring: Ring = createRing(4)
    ring = retireAll(ring, sink.release)
    ring = admit(ring, frame(0, ring.generation, 5), sink.release, 0)
    expect(sink.released).toEqual([5])
    expect(outstanding(ring)).toBe(0)
  })

  it('presents nothing once disposed', () => {
    const sink = recorder()
    let ring: Ring = createRing(4)
    ring = admit(ring, frame(0, 1, 1), sink.release, 0)
    ring = present(ring, 0, 0).ring
    ring = retireAll(ring, sink.release)
    expect(present(ring, 999_999, 5).frame).toBeNull()
  })
})

describe('counters make ownership auditable at steady state', () => {
  it('keeps outstanding bounded over a long run', () => {
    const sink = recorder()
    let ring: Ring = createRing(4)
    let pts = 0
    for (let tick = 0; tick < 2_000; tick++) {
      // Two frames decoded per tick, playhead advancing one frame per tick.
      ring = admit(ring, frame(pts, 1, pts), sink.release, tick)
      pts += 33_000
      ring = admit(ring, frame(pts, 1, pts), sink.release, tick)
      pts += 33_000
      ring = present(ring, tick * 33_000, tick).ring
      ring = collect(ring, tick, sink.release)
      expect(outstanding(ring)).toBeLessThanOrEqual(4)
    }
    const c = counters(ring)
    expect(c.retired + c.dropped + outstanding(ring)).toBe(c.acquired)
    expect(new Set(sink.released).size).toBe(sink.released.length)
  })
})

describe('zero is a media timestamp, not a sentinel', () => {
  it('presents a frame whose presentation time is exactly zero', () => {
    // A seek to the start of a clip asks for pts 0. Anything that reads zero as
    // "no value" — `if (pts)`, `pts > 0`, `pts || fallback` — drops exactly the
    // frame the seek exists to show, and does it silently: the position readout
    // says 0.000s while the previous picture stays on screen.
    const sink = recorder()
    let ring: Ring = createRing(4)
    ring = admit(ring, frame(0, 1, 7), sink.release, 0)
    const shown = present(ring, 0, 0)
    expect(shown.frame?.id).toBe(7)
    expect(shown.frame?.ptsUs).toBe(0)
    expect(shown.changed).toBe(true)
  })

  it('treats a zero playhead as a real position, not "unset"', () => {
    const sink = recorder()
    let ring: Ring = createRing(4)
    ring = admit(ring, frame(0, 1, 1), sink.release, 0)
    ring = admit(ring, frame(33_000, 1, 2), sink.release, 0)
    // At exactly zero, only the zero frame is due — not the next one.
    expect(present(ring, 0, 0).frame?.id).toBe(1)
  })

  it('publishes a zero-pts frame after a seek back to the start', () => {
    // The whole seek-to-zero path in one: supersede, admit the target, and the
    // renderer must be told even though the ring never "changed" its mind.
    const sink = recorder()
    let ring: Ring = createRing(4)
    ring = admit(ring, frame(5_000_000, 1, 1), sink.release, 0)
    ring = present(ring, 5_000_000, 0).ring
    ring = supersede(ring, sink.release)
    ring = admit(ring, frame(0, ring.generation, 2), sink.release, 1)
    const shown = present(ring, 0, 1)
    expect(shown.frame?.id).toBe(2)
    expect(shouldPublish(shown.changed, true, shown.frame !== null)).toBe(true)
  })
})

describe('a paused seek shows its target without the clock moving', () => {
  it('presents the target while the playhead is held', () => {
    // Nothing may require AudioTrack to have started: a paused scrub has no
    // audio timestamps at all, and the target frame must still appear.
    const sink = recorder()
    let ring: Ring = createRing(4)
    ring = admit(ring, frame(8_000_000, 1, 1), sink.release, 0)
    ring = present(ring, 8_000_000, 0).ring
    ring = supersede(ring, sink.release)
    ring = admit(ring, frame(5_000_000, ring.generation, 2), sink.release, 1)
    const shown = present(ring, 5_000_000, 1)
    expect(shown.frame?.ptsUs).toBe(5_000_000)
    expect(shouldPublish(shown.changed, true, true)).toBe(true)
  })

  it('does not let a pre-flush frame satisfy a backward seek', () => {
    // A frame left in the reader from before the flush carries the *new*
    // generation, because generation is stamped on acquire. Selection at the
    // target is what keeps it off screen.
    const sink = recorder()
    let ring: Ring = createRing(4)
    ring = supersede(ring, sink.release)
    ring = admit(ring, frame(8_000_000, ring.generation, 9), sink.release, 0)
    expect(present(ring, 2_000_000, 0).frame).toBeNull()
  })
})
