import { describe, expect, it } from 'vitest'
import {
  acquire,
  createFrameQueue,
  chooseFrame,
  isStale,
  nextGeneration,
  release,
  releaseAll,
  releaseSuperseded,
  type FrameQueue,
  type NativeFrame,
} from '../src/frames'

/**
 * Frame ownership and source-keyed generations.
 *
 * Two rules, both of which have a crash or a visual bug on the other side:
 *
 * **Every buffer has one owner and one release point.** A frame handed to JS is
 * an `AHardwareBuffer` the native side still holds; nothing may drop the last
 * reference implicitly, and nothing may release twice.
 *
 * **A generation is bumped by seek, replacement and disposal.** Frames decoded
 * before the bump describe a moment the user has left, so they are released
 * rather than drawn — this is the mechanism behind "no old frame flash".
 */

const frame = (ptsUs: number, generation: number, id = ptsUs): NativeFrame => ({
  id,
  pointer: BigInt(0x1000 + id),
  ptsUs,
  generation,
  width: 1080,
  height: 1920,
})

/** Ids handed back to native, in order, so double-release is visible. */
function recorder() {
  const released: number[] = []
  return { released, release: (id: number) => released.push(id) }
}

describe('generations discard what a seek left behind', () => {
  it('bumps to a value that was never current before', () => {
    let g = 0
    const seen = new Set<number>([g])
    for (let i = 0; i < 100; i++) {
      g = nextGeneration(g)
      expect(seen.has(g)).toBe(false)
      seen.add(g)
    }
  })

  it('calls a frame from an older generation stale', () => {
    expect(isStale(frame(1000, 3), 4)).toBe(true)
    expect(isStale(frame(1000, 4), 4)).toBe(false)
  })

  it('calls a frame from a newer generation stale too', () => {
    // Not merely defensive: a frame from a generation we have already left
    // behind and one from a generation we have not reached are equally not
    // ours to draw.
    expect(isStale(frame(1000, 5), 4)).toBe(true)
  })
})

describe('the queue is bounded, and drops the oldest rather than growing', () => {
  it('holds at most its capacity', () => {
    const sink = recorder()
    let q: FrameQueue = createFrameQueue(3)
    for (let i = 0; i < 10; i++) q = acquire(q, frame(i * 33_000, 1, i), sink.release)
    expect(q.frames.length).toBe(3)
  })

  it('releases every frame it drops, exactly once', () => {
    const sink = recorder()
    let q: FrameQueue = createFrameQueue(3)
    for (let i = 0; i < 10; i++) q = acquire(q, frame(i * 33_000, 1, i), sink.release)
    // Seven dropped to keep three; nothing released twice, nothing leaked.
    expect(sink.released).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(new Set(sink.released).size).toBe(sink.released.length)
    expect(q.frames.map((f) => f.id)).toEqual([7, 8, 9])
  })

  it('refuses a frame from a stale generation and releases it immediately', () => {
    const sink = recorder()
    let q: FrameQueue = createFrameQueue(4, 2)
    q = acquire(q, frame(500, 1, 99), sink.release)
    expect(q.frames).toEqual([])
    expect(sink.released).toEqual([99])
    expect(q.dropped).toBe(1)
  })

  it('keeps a frame from the current generation', () => {
    const sink = recorder()
    let q: FrameQueue = createFrameQueue(4, 2)
    q = acquire(q, frame(500, 2, 7), sink.release)
    expect(q.frames.map((f) => f.id)).toEqual([7])
    expect(sink.released).toEqual([])
  })
})

describe('choosing the frame to draw against the audio clock', () => {
  const queued = (...ptsList: number[]) => {
    const sink = recorder()
    let q = createFrameQueue(8)
    for (const pts of ptsList) q = acquire(q, frame(pts, 1, pts), sink.release)
    return { q, sink }
  }

  it('shows the newest frame at or before the playhead', () => {
    const { q } = queued(0, 33_000, 66_000, 99_000)
    expect(chooseFrame(q, 70_000)?.ptsUs).toBe(66_000)
  })

  it('shows a frame whose time has exactly come', () => {
    const { q } = queued(0, 33_000, 66_000)
    expect(chooseFrame(q, 66_000)?.ptsUs).toBe(66_000)
  })

  it('shows nothing before the first frame is due', () => {
    const { q } = queued(50_000, 83_000)
    expect(chooseFrame(q, 10_000)).toBeNull()
  })

  it('holds the last frame when the playhead runs past everything queued', () => {
    // Better a held frame than a black one while the decoder catches up.
    const { q } = queued(0, 33_000, 66_000)
    expect(chooseFrame(q, 500_000)?.ptsUs).toBe(66_000)
  })

  it('never returns a frame from another generation', () => {
    const sink = recorder()
    let q = createFrameQueue(8, 1)
    q = acquire(q, frame(0, 1, 1), sink.release)
    q.generation = 2
    expect(chooseFrame(q, 100_000)).toBeNull()
  })
})

describe('releasing on seek, replacement and disposal', () => {
  it('releases every frame the seek left behind, once each', () => {
    const sink = recorder()
    let q = createFrameQueue(8)
    for (const pts of [0, 33_000, 66_000]) q = acquire(q, frame(pts, 1, pts), sink.release)
    q = releaseSuperseded(q, sink.release)
    expect(q.frames).toEqual([])
    expect(sink.released).toEqual([0, 33_000, 66_000])
    expect(q.generation).toBe(2)
  })

  it('makes every frame decoded before the bump unusable', () => {
    const sink = recorder()
    let q = createFrameQueue(8)
    q = acquire(q, frame(0, 1, 1), sink.release)
    const before = q.generation
    q = releaseSuperseded(q, sink.release)
    // A frame still in flight in native, arriving after the bump.
    q = acquire(q, frame(33_000, before, 2), sink.release)
    expect(q.frames).toEqual([])
    expect(sink.released).toEqual([1, 2])
  })

  it('releases everything on disposal and refuses to hold more', () => {
    const sink = recorder()
    let q = createFrameQueue(8)
    for (const pts of [0, 33_000]) q = acquire(q, frame(pts, 1, pts), sink.release)
    q = releaseAll(q, sink.release)
    expect(q.frames).toEqual([])
    expect(q.disposed).toBe(true)
    q = acquire(q, frame(66_000, q.generation, 5), sink.release)
    expect(q.frames).toEqual([])
    expect(sink.released).toEqual([0, 33_000, 5])
  })

  it('is safe to dispose twice, and releases nothing the second time', () => {
    const sink = recorder()
    let q = createFrameQueue(8)
    q = acquire(q, frame(0, 1, 1), sink.release)
    q = releaseAll(q, sink.release)
    const twice = releaseAll(q, sink.release)
    expect(sink.released).toEqual([1])
    // The second disposal is a no-op down to identity, so a caller cannot tell
    // the two apart and cannot be tempted to release again.
    expect(twice).toBe(q)
  })

  it('releases one frame exactly once however it leaves the queue', () => {
    const sink = recorder()
    let q = createFrameQueue(2)
    q = acquire(q, frame(0, 1, 1), sink.release)
    q = release(q, 1, sink.release)
    q = release(q, 1, sink.release)
    const emptied = releaseAll(q, sink.release)
    expect(sink.released).toEqual([1])
    expect(emptied.frames).toEqual([])
    expect(emptied.disposed).toBe(true)
  })
})

describe('late and dropped frames are counted, not silently absorbed', () => {
  it('counts a frame dropped for capacity', () => {
    const sink = recorder()
    let q = createFrameQueue(2)
    for (let i = 0; i < 5; i++) q = acquire(q, frame(i * 33_000, 1, i), sink.release)
    expect(q.dropped).toBe(3)
  })

  it('counts a frame that arrived after its moment had passed', () => {
    const sink = recorder()
    let q = createFrameQueue(4)
    q = acquire(q, frame(0, 1, 0), sink.release, 100_000)
    expect(q.late).toBe(1)
    q = acquire(q, frame(200_000, 1, 1), sink.release, 100_000)
    expect(q.late).toBe(1)
  })
})
