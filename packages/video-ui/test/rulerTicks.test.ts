import { MICROS_PER_SECOND } from '@pictor-sdk/video-core'
import { describe, expect, it } from 'vitest'
import {
  MAX_TICKS,
  windowAnchorUs,
  MIN_LABEL_SPACING,
  centeredContentX,
  rulerTicks,
  tickIntervalUs,
  tickLabel,
} from '../src/rulerTicks'

/**
 * The ruler's arithmetic, and the one property that matters most.
 *
 * A tick and a clip boundary at the same time value must land on the same pixel.
 * They are drawn by different components into the same translated container, so
 * the only thing keeping them together is that both derive their content x from
 * the same expression — `centeredContentX` here, `centeredClipRect` in core.
 * These tests pin that agreement, because a one-pixel disagreement reads as a
 * rendering artefact and can survive a long time.
 */

const S = MICROS_PER_SECOND

describe('the content origin', () => {
  it('puts time zero at the centre, which is where the playhead is', () => {
    expect(centeredContentX(0, 40, 411)).toBe(205.5)
  })

  it('advances by exactly pxPerSecond per second', () => {
    expect(centeredContentX(1 * S, 40, 411) - centeredContentX(0, 40, 411)).toBe(40)
    expect(centeredContentX(10 * S, 40, 411) - centeredContentX(9 * S, 40, 411)).toBe(40)
  })

  it('agrees with the clip layout expression it mirrors', () => {
    // `centeredClipRect` computes `widthPx / 2 + usToPx(start) - scrollPx`, and
    // the scroll is applied by the container transform rather than here. Same
    // number, which is the whole reason this helper exists.
    const widthPx = 411
    const pxPerSecond = 40
    for (const seconds of [0, 1, 5.5, 17.949, 58.395]) {
      const timeUs = Math.round(seconds * S)
      const clipX = widthPx / 2 + (timeUs * pxPerSecond) / 1_000_000
      expect(centeredContentX(timeUs, pxPerSecond, widthPx)).toBeCloseTo(clipX, 10)
    }
  })
})

describe('choosing the interval', () => {
  it('never places labels closer than the minimum spacing', () => {
    for (const pxPerSecond of [4, 10, 20, 40, 80, 160, 400]) {
      const interval = tickIntervalUs(pxPerSecond)
      const spacing = (interval / S) * pxPerSecond
      expect(spacing).toBeGreaterThanOrEqual(MIN_LABEL_SPACING)
    }
  })

  it('coarsens as the timeline zooms out', () => {
    const zoomedIn = tickIntervalUs(200)
    const zoomedOut = tickIntervalUs(8)
    expect(zoomedOut).toBeGreaterThan(zoomedIn)
  })

  it('picks a nice number, never an arbitrary one', () => {
    const nice = new Set([0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600])
    for (const pxPerSecond of [3, 7, 13, 40, 97, 250]) {
      expect(nice.has(tickIntervalUs(pxPerSecond) / S)).toBe(true)
    }
  })

  it('survives a nonsense scale rather than dividing by zero', () => {
    expect(tickIntervalUs(0)).toBeGreaterThan(0)
    expect(tickIntervalUs(-5)).toBeGreaterThan(0)
  })
})

describe('labels', () => {
  it('reads seconds below a minute, as measured', () => {
    expect(tickLabel(5 * S)).toBe('5s')
    expect(tickLabel(15 * S)).toBe('15s')
    expect(tickLabel(0)).toBe('0s')
  })

  it('switches to m:ss at a minute, where a bare count stops being readable', () => {
    expect(tickLabel(60 * S)).toBe('1:00')
    expect(tickLabel(95 * S)).toBe('1:35')
    expect(tickLabel(600 * S)).toBe('10:00')
  })

  it('carries a decimal only when the interval needs one', () => {
    expect(tickLabel(500_000)).toBe('0.5s')
    expect(tickLabel(2 * S)).toBe('2s')
  })

  it('rolls a rounded 60 into the next minute rather than printing m:60', () => {
    expect(tickLabel(119_600_000)).toBe('2:00')
  })
})

describe('the marks for a timeline', () => {
  const base = { pxPerSecond: 40, widthPx: 411 }

  it('starts at zero and ends at the duration', () => {
    const ticks = rulerTicks({ ...base, durationUs: 58_395_000 })
    expect(ticks[0]!.timeUs).toBe(0)
    expect(ticks[ticks.length - 1]!.timeUs).toBe(58_395_000)
  })

  it('marks the end even when it is not on the interval', () => {
    // 58.395s is not a multiple of anything nice. Without an explicit end mark
    // the ruler stops at 55 and the last three seconds look absent.
    const ticks = rulerTicks({ ...base, durationUs: 58_395_000 })
    const last = ticks[ticks.length - 1]!
    expect(last.major).toBe(true)
    expect(last.label).toBeTruthy()
  })

  it('labels only the major marks', () => {
    const ticks = rulerTicks({ ...base, durationUs: 30 * S })
    expect(ticks.some((t) => !t.major && t.label === undefined)).toBe(true)
    expect(ticks.filter((t) => t.label !== undefined).every((t) => t.major)).toBe(true)
  })

  it('places each mark at its own time, in content space', () => {
    const ticks = rulerTicks({ ...base, durationUs: 30 * S })
    for (const tick of ticks) {
      expect(tick.x).toBeCloseTo(centeredContentX(tick.timeUs, 40, 411), 10)
    }
  })

  it('does not drift over a long timeline', () => {
    // Integer stepping, not float accumulation: the last mark of a ten-minute
    // project has to line up with the clip that ends there.
    const durationUs = 600 * S
    const ticks = rulerTicks({ ...base, pxPerSecond: 8, durationUs })
    const interval = tickIntervalUs(8)
    const majors = ticks.filter((t) => t.major)
    for (const [index, tick] of majors.entries()) {
      if (tick.timeUs === durationUs) continue
      expect(tick.timeUs % (interval / 2)).toBe(0)
      if (index > 0) expect(tick.timeUs).toBeGreaterThan(majors[index - 1]!.timeUs)
    }
  })

  it('is empty for an empty project rather than one mark at zero', () => {
    expect(rulerTicks({ ...base, durationUs: 0 })).toEqual([])
  })

  it('is empty at a nonsense scale', () => {
    expect(rulerTicks({ ...base, pxPerSecond: 0, durationUs: 10 * S })).toEqual([])
  })

  it('stays bounded however long the timeline is', () => {
    // Every mark is a view and they all exist at once, which is what makes
    // scrolling a single transform. An hour at low zoom wanted 721 before the
    // budget existed — caught here rather than on a device.
    for (const seconds of [600, 3600, 7200, 36_000]) {
      const ticks = rulerTicks({ ...base, pxPerSecond: 8, durationUs: seconds * S })
      expect(ticks.length).toBeLessThanOrEqual(MAX_TICKS + 2)
    }
  })

  it('drops minor marks before it drops labels', () => {
    // Minors carry no text, so losing them costs density; losing labels costs
    // the ability to read the ruler at all.
    const ticks = rulerTicks({ ...base, pxPerSecond: 8, durationUs: 3600 * S })
    expect(ticks.every((t) => t.major)).toBe(true)
    expect(ticks.filter((t) => t.label !== undefined).length).toBeGreaterThan(8)
  })

  it('keeps minor marks on a timeline that fits', () => {
    const ticks = rulerTicks({ ...base, durationUs: 58_395_000 })
    expect(ticks.some((t) => !t.major)).toBe(true)
  })
})

describe('the window around the playhead', () => {
  const base = { pxPerSecond: 40, widthPx: 411, durationUs: 600 * S }

  it('produces far fewer marks than the whole timeline', () => {
    // The cost this exists to remove: every mark is composited under the scroll
    // transform on every frame, and a 10-minute project has hundreds.
    const all = rulerTicks(base)
    const windowed = rulerTicks({ ...base, aroundUs: 300 * S })
    expect(windowed.length).toBeLessThan(all.length / 3)
    expect(windowed.length).toBeGreaterThan(6)
  })

  it('covers the viewport with margin on both sides', () => {
    // A scrub must never reach an unmarked edge before the next anchor lands.
    const at = 300 * S
    const ticks = rulerTicks({ ...base, aroundUs: at })
    const halfViewportUs = ((411 / 2) / 40) * 1_000_000
    expect(ticks[0]!.timeUs).toBeLessThan(at - halfViewportUs)
    expect(ticks[ticks.length - 1]!.timeUs).toBeGreaterThan(at + halfViewportUs)
  })

  it('clamps to the project rather than inventing negative time', () => {
    const ticks = rulerTicks({ ...base, aroundUs: 0 })
    expect(ticks[0]!.timeUs).toBe(0)
    expect(ticks.every((t) => t.timeUs >= 0)).toBe(true)
  })

  it('still marks the end when the window reaches it', () => {
    const ticks = rulerTicks({ ...base, aroundUs: base.durationUs })
    expect(ticks[ticks.length - 1]!.timeUs).toBe(base.durationUs)
  })

  it('does not mark the end from the middle of a long timeline', () => {
    // Otherwise a stray tick appears at the far edge of the window, at a
    // position the scroll will never bring under the playhead.
    const ticks = rulerTicks({ ...base, aroundUs: 100 * S })
    expect(ticks[ticks.length - 1]!.timeUs).toBeLessThan(base.durationUs)
  })

  it('places windowed marks at the same x as unwindowed ones', () => {
    // Windowing is a subset, never a different coordinate space.
    const all = new Map(rulerTicks(base).map((t) => [t.timeUs, t.x]))
    for (const tick of rulerTicks({ ...base, aroundUs: 300 * S })) {
      if (all.has(tick.timeUs)) expect(tick.x).toBeCloseTo(all.get(tick.timeUs)!, 10)
    }
  })
})

describe('the window anchor', () => {
  it('holds steady while the playhead moves a little', () => {
    // Hysteresis is the point: a new anchor per sample would trade a
    // compositing cost for an allocation cost, which is not a trade.
    const a = windowAnchorUs(10_000_000, 411, 40)
    const b = windowAnchorUs(10_200_000, 411, 40)
    expect(b).toBe(a)
  })

  it('moves once the playhead has travelled a third of a viewport', () => {
    const strideUs = ((411 / 3) / 40) * 1_000_000
    const a = windowAnchorUs(10_000_000, 411, 40)
    const b = windowAnchorUs(10_000_000 + strideUs * 1.1, 411, 40)
    expect(b).not.toBe(a)
  })

  it('survives a nonsense scale', () => {
    expect(windowAnchorUs(5_000_000, 411, 0)).toBe(0)
  })
})
