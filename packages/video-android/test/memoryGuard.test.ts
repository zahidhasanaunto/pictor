import { describe, expect, it } from 'vitest'
import {
  createMemoryGuard,
  describeTrip,
  observeMemory,
  type MemoryGuard,
} from '../src/memoryGuard'

/**
 * The cutoff has to be right in both directions. One that misfires stops a
 * healthy run and wastes a build cycle; one that never fires is decoration,
 * and the failure it exists to prevent took other applications down with it.
 */

const MB = 1024 * 1024
const feed = (g: MemoryGuard, values: number[]) => values.reduce(observeMemory, g)

describe('the ceiling', () => {
  it('trips at the limit', () => {
    const g = feed(createMemoryGuard(100 * MB, 12, 24 * MB), [50 * MB, 100 * MB])
    expect(g.tripped).toBe('ceiling')
  })

  it('does not trip below it', () => {
    const g = feed(createMemoryGuard(100 * MB, 12, 24 * MB), [50 * MB, 99 * MB])
    expect(g.tripped).toBeNull()
  })
})

describe('sustained rise', () => {
  const guard = () => createMemoryGuard(10_000 * MB, 5, 20 * MB)

  it('trips on a window that only ever climbs', () => {
    const g = feed(guard(), [10 * MB, 20 * MB, 30 * MB, 40 * MB, 50 * MB])
    expect(g.tripped).toBe('sustained-rise')
  })

  it('ignores a climb that pauses, because real memory is not monotonic', () => {
    const g = feed(guard(), [10 * MB, 20 * MB, 19 * MB, 40 * MB, 50 * MB])
    expect(g.tripped).toBeNull()
  })

  it('ignores a single large allocation that then plateaus', () => {
    // A decoder starting up allocates a lot at once. That is not a leak.
    const g = feed(guard(), [10 * MB, 60 * MB, 60 * MB, 60 * MB, 60 * MB])
    expect(g.tripped).toBeNull()
  })

  it('ignores slow monotonic noise below the rise threshold', () => {
    const g = feed(guard(), [10 * MB, 11 * MB, 12 * MB, 13 * MB, 14 * MB])
    expect(g.tripped).toBeNull()
  })

  it('needs a full window before deciding anything', () => {
    const g = feed(guard(), [10 * MB, 30 * MB, 50 * MB])
    expect(g.tripped).toBeNull()
  })
})

describe('once tripped it stays tripped', () => {
  it('does not recover when memory falls back', () => {
    let g = feed(createMemoryGuard(100 * MB, 5, 20 * MB), [150 * MB])
    expect(g.tripped).toBe('ceiling')
    g = feed(g, [10 * MB, 10 * MB, 10 * MB])
    expect(g.tripped).toBe('ceiling')
  })
})

describe('nonsense readings are ignored rather than acted on', () => {
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('%s does not trip it', (value) => {
    expect(observeMemory(createMemoryGuard(100 * MB), value).tripped).toBeNull()
  })
})

describe('the message says what happened', () => {
  it('is null while nothing is wrong', () => {
    expect(describeTrip(createMemoryGuard())).toBeNull()
  })

  it('names the ceiling and the reading', () => {
    const g = feed(createMemoryGuard(100 * MB, 5, 20 * MB), [150 * MB])
    expect(describeTrip(g)).toContain('150 MB')
    expect(describeTrip(g)).toContain('ceiling 100 MB')
  })
})

describe('the defaults catch the leak that actually killed the process', () => {
  /** 4 Hz sampling, as the lab uses. */
  const samplesFor = (megabytesPerSecond: number, seconds: number) =>
    Array.from(
      { length: seconds * 4 },
      (_, i) => 40 * MB + (i * megabytesPerSecond * MB) / 4,
    )

  it('trips on a 1 MB/s climb, which the old 8 MB/s threshold missed', () => {
    expect(feed(createMemoryGuard(), samplesFor(1, 30)).tripped).toBe('sustained-rise')
  })

  it('still trips well before the ceiling, so the device is never pressured', () => {
    const g = feed(createMemoryGuard(), samplesFor(1, 30))
    expect(g.samples[g.samples.length - 1]).toBeLessThan(g.ceilingBytes)
  })

  it('leaves a plateau alone, however long it is held', () => {
    const plateau = Array.from({ length: 400 }, () => 65 * MB)
    expect(feed(createMemoryGuard(), plateau).tripped).toBeNull()
  })

  it('leaves a noisy plateau alone', () => {
    const noisy = Array.from({ length: 400 }, (_, i) => 65 * MB + (i % 3) * MB)
    expect(feed(createMemoryGuard(), noisy).tripped).toBeNull()
  })
})
