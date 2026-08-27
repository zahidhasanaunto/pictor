import { describe, expect, it, vi } from 'vitest'
import { onRecognizerBegin, onRecognizerEnd } from '../src/gestures/mediaGestureWorklet'
import { createSettleCoordinator } from '../src/gestures/settleCoordinator'

/**
 * Orchestration regressions for the media surface.
 *
 * Pure geometry tests cannot catch these: they are about *when* the surface
 * ends an interaction and *when* it writes the document.
 */

/** Drives the recognizer counter exactly as the surface's worklets do. */
function lifecycle() {
  let count = 0
  let active = false
  let settles = 0
  return {
    begin() {
      const started = onRecognizerBegin(count)
      count = started.count
      if (started.isFirst) active = true
      return started.isFirst
    },
    end() {
      const ended = onRecognizerEnd(count)
      count = ended.count
      if (ended.isLast && active) {
        active = false
        settles++
      }
      return ended.isLast
    },
    get count() {
      return count
    },
    get active() {
      return active
    },
    get settles() {
      return settles
    },
  }
}

describe('recognizer lifecycle', () => {
  it('a two-finger gesture that drops to one finger keeps going', () => {
    const g = lifecycle()
    // pan begins with one finger
    g.begin()
    // a second finger lands: pinch and rotation join
    g.begin()
    g.begin()
    expect(g.count).toBe(3)

    // one finger lifts — pinch and rotation finalise, pan keeps running
    g.end()
    g.end()
    expect(g.active).toBe(true)
    expect(g.settles).toBe(0)

    // the last finger lifts
    g.end()
    expect(g.active).toBe(false)
    expect(g.settles).toBe(1)
  })

  it('settles exactly once however the recognizers finalise', () => {
    for (const order of [
      [0, 1, 2],
      [2, 1, 0],
      [1, 0, 2],
      [1, 2, 0],
    ]) {
      const g = lifecycle()
      g.begin()
      g.begin()
      g.begin()
      for (const _ of order) g.end()
      expect(g.settles).toBe(1)
      expect(g.count).toBe(0)
    }
  })

  it('a single-recognizer gesture settles on its own end', () => {
    const g = lifecycle()
    g.begin()
    g.end()
    expect(g.settles).toBe(1)
  })

  it('fingers added and removed repeatedly still settle once', () => {
    const g = lifecycle()
    g.begin() // pan
    g.begin() // pinch
    g.end() // pinch ends
    g.begin() // pinch again
    g.begin() // rotation
    g.end()
    g.end()
    expect(g.settles).toBe(0)
    g.end() // pan, the last one
    expect(g.settles).toBe(1)
  })

  it('a stray end without a begin cannot settle', () => {
    const g = lifecycle()
    expect(g.end()).toBe(false)
    expect(g.settles).toBe(0)
    expect(g.count).toBe(0)
  })

  it('the counter never goes negative', () => {
    let count = 0
    for (let i = 0; i < 5; i++) count = onRecognizerEnd(count).count
    expect(count).toBe(0)
    expect(onRecognizerBegin(count).isFirst).toBe(true)
  })
})

describe('settle coordinator', () => {
  /** An animator the test completes by hand. */
  function manual() {
    const pending: Array<(finished: boolean) => void> = []
    return {
      animate: (done: (finished: boolean) => void) => pending.push(done),
      finish: (index = pending.length - 1) => pending[index]?.(true),
      interrupt: (index = pending.length - 1) => pending[index]?.(false),
      count: () => pending.length,
    }
  }

  it('commits when the animation completes, not when it starts', () => {
    const commit = vi.fn()
    const c = createSettleCoordinator<string>(commit)
    const a = manual()

    c.settle('target', a.animate)
    expect(commit).not.toHaveBeenCalled()
    expect(c.isSettling()).toBe(true)

    a.finish()
    expect(commit).toHaveBeenCalledExactlyOnceWith('target')
    expect(c.isSettling()).toBe(false)
  })

  it('an interrupted animation commits nothing', () => {
    const commit = vi.fn()
    const c = createSettleCoordinator<string>(commit)
    const a = manual()
    c.settle('target', a.animate)
    a.interrupt()
    expect(commit).not.toHaveBeenCalled()
    expect(c.isSettling()).toBe(false)
  })

  it('cancel prevents a pending commit', () => {
    const commit = vi.fn()
    const c = createSettleCoordinator<string>(commit)
    const a = manual()
    c.settle('target', a.animate)
    c.cancel()
    expect(c.isSettling()).toBe(false)
    // the animation completes after the tool has gone
    a.finish()
    expect(commit).not.toHaveBeenCalled()
  })

  it('a newer settle supersedes an older one', () => {
    const commit = vi.fn()
    const c = createSettleCoordinator<string>(commit)
    const a = manual()
    c.settle('first', a.animate)
    c.settle('second', a.animate)
    expect(a.count()).toBe(2)

    // the stale animation finishes late and must not write its value
    a.finish(0)
    expect(commit).not.toHaveBeenCalled()

    a.finish(1)
    expect(commit).toHaveBeenCalledExactlyOnceWith('second')
  })

  it('one settle produces exactly one commit even if completion fires twice', () => {
    const commit = vi.fn()
    const c = createSettleCoordinator<string>(commit)
    const a = manual()
    c.settle('target', a.animate)
    a.finish()
    a.finish()
    expect(commit).toHaveBeenCalledTimes(1)
  })

  it('settles can follow one another', () => {
    const commit = vi.fn()
    const c = createSettleCoordinator<string>(commit)
    const a = manual()
    c.settle('a', a.animate)
    a.finish()
    c.settle('b', a.animate)
    a.finish()
    expect(commit).toHaveBeenNthCalledWith(1, 'a')
    expect(commit).toHaveBeenNthCalledWith(2, 'b')
  })
})

describe('a new gesture interrupts a settle', () => {
  /**
   * Models the surface's ownership rules: a settle owns the transform until
   * something touches the photo, at which point the gesture takes it over and
   * the settle must never write.
   */
  function surface() {
    const commits: string[] = []
    const coordinator = createSettleCoordinator<string>((t) => commits.push(t))
    const pending: Array<{ done: (finished: boolean) => void; live: string }> = []
    let count = 0
    let active = false
    let live = 'fit'

    return {
      commits,
      get live() {
        return live
      },
      isSettling: () => coordinator.isSettling(),
      /** Start a settle toward `target`, animating from wherever we are now. */
      settle(target: string) {
        coordinator.settle(target, (done) => pending.push({ done, live: target }))
      },
      /** Advance the settle part-way, as withTiming does each frame. */
      tick(partial: string) {
        if (coordinator.isSettling()) live = partial
      },
      /** The animation reaches its target. */
      complete() {
        const p = pending[pending.length - 1]
        if (!p) return
        live = p.live
        p.done(true)
      },
      begin() {
        const started = onRecognizerBegin(count)
        count = started.count
        if (!started.isFirst) return
        active = true
        // the surface cancels the coordinator and the animations, then bases
        // the new gesture on whatever is on screen right now
        coordinator.cancel()
        const p = pending[pending.length - 1]
        if (p) p.done(false) // cancelAnimation reports an interrupted animation
      },
      drag(to: string) {
        if (active) live = to
      },
      end(target: string) {
        const ended = onRecognizerEnd(count)
        count = ended.count
        if (!ended.isLast || !active) return
        active = false
        this.settle(target)
      },
    }
  }

  it('touching the photo mid-settle cancels the settle and commits once', () => {
    const s = surface()
    // overscroll and release: a settle starts back toward the bounds
    s.begin()
    s.drag('overscrolled')
    s.end('inbounds')
    expect(s.isSettling()).toBe(true)
    s.tick('halfway')

    // the user grabs it again before the settle finishes
    s.begin()
    expect(s.isSettling()).toBe(false)
    expect(s.commits).toEqual([])

    // the old animation's completion arrives late and must not write
    s.complete()
    expect(s.commits).toEqual([])

    // the new drag continues from where the settle had got to
    s.drag('dragged')
    s.end('final')
    s.complete()
    expect(s.commits).toEqual(['final'])
  })

  it('the interrupted settle never becomes the committed value', () => {
    const s = surface()
    s.begin()
    s.end('stale')
    s.tick('halfway')
    s.begin()
    s.drag('elsewhere')
    s.end('fresh')
    s.complete()
    expect(s.commits).toEqual(['fresh'])
    expect(s.commits).not.toContain('stale')
  })

  it('the new gesture starts from what is on screen, not from the settle target', () => {
    const s = surface()
    s.begin()
    s.end('target')
    s.tick('halfway')
    s.begin()
    // no drag yet: the transform is whatever the animation had reached
    expect(s.live).toBe('halfway')
  })

  it('an uninterrupted settle still commits', () => {
    const s = surface()
    s.begin()
    s.end('settled')
    s.complete()
    expect(s.commits).toEqual(['settled'])
  })

  it('repeated grab-and-release cycles commit once each', () => {
    const s = surface()
    for (const target of ['a', 'b', 'c']) {
      s.begin()
      s.drag('moving')
      s.end(target)
      s.complete()
    }
    expect(s.commits).toEqual(['a', 'b', 'c'])
  })

  it('grabbing during a settle with two fingers still cancels only once', () => {
    const s = surface()
    s.begin()
    s.end('stale')
    s.tick('halfway')
    s.begin() // pan
    s.begin() // pinch joins
    s.begin() // rotation joins
    s.complete() // the abandoned settle's animation reports in
    expect(s.commits).toEqual([])
    s.end('x')
    s.end('x')
    expect(s.commits).toEqual([])
    s.end('fresh')
    s.complete()
    expect(s.commits).toEqual(['fresh'])
  })
})

describe('preview ownership', () => {
  /**
   * The preview is a *delta* from the committed transform. It is only valid
   * while an interaction owns the transform, and ownership has to flip on the
   * JS thread so the resync that follows a commit is never skipped.
   */
  function owner() {
    const events: string[] = []
    let owning = false
    let previewRegistered = false
    let committedBaseline = 1
    let documentScale = 1
    let live = 1
    let count = 0

    const resync = () => {
      // the effect that runs after every document change
      if (owning) return
      committedBaseline = documentScale
      live = documentScale
    }
    return {
      events,
      get rendered() {
        // what the canvas draws: document transform, times the preview delta
        return previewRegistered ? documentScale * (live / committedBaseline) : documentScale
      },
      get previewRegistered() {
        return previewRegistered
      },
      /** A recognizer activated. */
      start() {
        const started = onRecognizerBegin(count)
        count = started.count
        if (!started.isFirst) return
        owning = true
        previewRegistered = true
        events.push('own')
      },
      /** A recognizer that never activated finalizing. */
      finalizeWithoutStart() {
        events.push('ignored')
      },
      drag(to: number) {
        if (owning) live = to
      },
      end() {
        const ended = onRecognizerEnd(count)
        count = ended.count
        if (!ended.isLast) return
        // commit: ownership drops and the preview clears in the same step
        owning = false
        previewRegistered = false
        documentScale = live
        events.push('commit')
        resync()
      },
    }
  }

  it('never draws the transform twice across a commit', () => {
    const o = owner()
    o.start()
    o.drag(2)
    expect(o.rendered).toBeCloseTo(2)
    o.end()
    expect(o.rendered).toBeCloseTo(2)

    // the second interaction must start from a baseline that tracks the document
    o.start()
    expect(o.rendered).toBeCloseTo(2) // not 4
    o.drag(1)
    expect(o.rendered).toBeCloseTo(1)
    o.end()
    expect(o.rendered).toBeCloseTo(1)
  })

  it('survives repeated interactions without drifting', () => {
    const o = owner()
    for (const target of [2, 4, 2, 1, 3]) {
      o.start()
      o.drag(target)
      o.end()
      expect(o.rendered).toBeCloseTo(target)
    }
  })

  it('leaves no preview registered once an interaction ends', () => {
    const o = owner()
    o.start()
    o.drag(2)
    expect(o.previewRegistered).toBe(true)
    o.end()
    expect(o.previewRegistered).toBe(false)
  })

  it('a recognizer that never activates does not open an interaction', () => {
    const o = owner()
    // the taps of a double-tap: onBegin/onFinalize fire, onStart never does
    o.finalizeWithoutStart()
    o.finalizeWithoutStart()
    expect(o.events).toEqual(['ignored', 'ignored'])
    expect(o.previewRegistered).toBe(false)
    expect(o.rendered).toBeCloseTo(1)
  })

  it('opens exactly one interaction however many recognizers activate', () => {
    const o = owner()
    o.start()
    o.start()
    o.start()
    o.drag(2)
    o.end()
    o.end()
    expect(o.events.filter((e) => e === 'commit')).toHaveLength(0)
    o.end()
    expect(o.events).toEqual(['own', 'commit'])
  })
})

describe('settle timekeeping', () => {
  /**
   * `withTiming` from a value to itself completes in a single frame. A settle
   * that takes its completion signal from one of the transform animations is
   * therefore only as long as *that* component's journey — and a gesture
   * clamped in position but not scale leaves scale already at its target.
   */
  function timedAnimator() {
    const running: Array<{ from: number; to: number; done?: (f: boolean) => void }> = []
    return {
      /** Models withTiming: a zero-distance animation reports back immediately. */
      animate(from: number, to: number, done?: (finished: boolean) => void) {
        running.push({ from, to, done })
        if (from === to) done?.(true)
      },
      /** The timer elapses: everything still outstanding reports. */
      elapse() {
        for (const a of running) if (a.from !== a.to) a.done?.(true)
      },
    }
  }

  const START = { x: 0.71, y: 0.5, scale: 1.212, rotation: 0.08 }
  // a clamp that moves the photo back in bounds without changing its zoom
  const TARGET = { x: 0.63, y: 0.5, scale: 1.212, rotation: 0.08 }

  it('a transform component makes an unreliable timekeeper', () => {
    const a = timedAnimator()
    let committed = false
    // the old shape: scale carries the callback
    a.animate(START.x, TARGET.x)
    a.animate(START.scale, TARGET.scale, () => {
      committed = true
    })
    // scale had nowhere to go, so the settle "finished" before x moved
    expect(committed).toBe(true)
  })

  it('a dedicated 0 -> 1 progress value always runs the full duration', () => {
    const a = timedAnimator()
    let committed = false
    a.animate(START.x, TARGET.x)
    a.animate(START.y, TARGET.y)
    a.animate(START.scale, TARGET.scale)
    a.animate(START.rotation, TARGET.rotation)
    a.animate(0, 1, () => {
      committed = true
    })
    expect(committed).toBe(false)
    a.elapse()
    expect(committed).toBe(true)
  })

  it('holds even when nothing about the transform changes', () => {
    const a = timedAnimator()
    let committed = false
    for (const k of ['x', 'y', 'scale', 'rotation'] as const) a.animate(START[k], START[k])
    a.animate(0, 1, () => {
      committed = true
    })
    expect(committed).toBe(false)
    a.elapse()
    expect(committed).toBe(true)
  })
})
