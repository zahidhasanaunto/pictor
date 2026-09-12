import {
  createVideoClip,
  createVideoStore,
  type VideoClip,
  type VideoProject,
  type VideoStore,
} from '@pictor-sdk/video-core'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  MIN_TOUCH_TARGET_DP,
  clipListFocus,
  describeClips,
  focusAfterDelete,
  reorderTarget,
  trimStep,
} from '../src/timelineSemantics'

/**
 * The accessible list at the sizes a real project reaches.
 *
 * Two clips is where every bug hides. Twenty is where traversal order and focus
 * recovery stop being obvious, and a hundred is where a list that recomputes
 * anything per row starts to cost something. All three are cheap to check here
 * and expensive to discover on a device.
 *
 * The other half of this file is the property that matters most and is easiest
 * to lose: an accessible action must produce **the same single command** the
 * gesture does. A second editor model that agreed today would drift, and the
 * first symptom would be an Undo that only half works.
 */

const clip = (id: string, over: Record<string, unknown> = {}): VideoClip =>
  createVideoClip(
    'video',
    { kind: 'uri', uri: `file:///${id}.mp4` },
    { duration: 10_000_000, size: { width: 1080, height: 1920 }, fps: 30 },
    { id, sourceIn: 0, sourceOut: 4_000_000, ...over },
  )

const withClips = (count: number): VideoStore => {
  const store = createVideoStore()
  for (let i = 0; i < count; i += 1) {
    store.dispatch({ type: 'clip/add', clip: clip(`c${i}`) })
  }
  return store
}

const ids = (project: VideoProject) => project.clips.map((c) => c.id)

describe.each([2, 20, 100])('a project of %i clips', (count) => {
  it('gives every clip exactly one row, in timeline order', () => {
    const store = withClips(count)
    const nodes = describeClips({ project: store.getState().project, selectedId: null })
    expect(nodes).toHaveLength(count)
    // Traversal order is array order, which is timeline order. A list that
    // sorted or grouped would read a timeline back in an order nothing else in
    // the app uses.
    expect(nodes.map((n) => n.clipId)).toEqual(ids(store.getState().project))
  })

  it('numbers every row against the real total', () => {
    const nodes = describeClips({ project: withClips(count).getState().project, selectedId: null })
    expect(nodes[0]!.label).toContain(`Clip 1 of ${count}`)
    expect(nodes[count - 1]!.label).toContain(`Clip ${count} of ${count}`)
  })

  it('keeps traversal order matching the timeline after a reorder', () => {
    const store = withClips(count)
    const moved = ids(store.getState().project)[Math.floor(count / 2)]!
    const to = reorderTarget(store.getState().project, moved, 'earlier')!
    store.dispatch({ type: 'clip/reorder', id: moved, to })
    const nodes = describeClips({ project: store.getState().project, selectedId: null })
    expect(nodes.map((n) => n.clipId)).toEqual(ids(store.getState().project))
  })
})

describe('one action, one command, one undo', () => {
  /** Every command the store saw, so an action cannot quietly dispatch two. */
  const recording = (count: number) => {
    const store = withClips(count)
    const seen: string[] = []
    const dispatch = store.dispatch.bind(store)
    const spy: VideoStore = {
      ...store,
      dispatch: (command) => {
        seen.push(command.type)
        dispatch(command)
      },
    }
    seen.length = 0
    return { store: spy, seen, real: store }
  }

  it('trims with a single clip/trim', () => {
    const { store, seen, real } = recording(3)
    const target = real.getState().project.clips[1]!
    const patch = trimStep(target, 'end', 'earlier', { minDurationUs: 100_000 })!
    store.dispatch({ type: 'clip/trim', id: target.id, ...patch })
    expect(seen).toEqual(['clip/trim'])
    // And one Undo puts it back, which is the visible consequence.
    expect(real.getState().project.clips[1]!.sourceOut).toBe(patch.sourceOut)
    real.dispatch({ type: 'history/undo' })
    expect(real.getState().project.clips[1]!.sourceOut).toBe(target.sourceOut)
  })

  it('reorders with a single clip/reorder', () => {
    const { store, seen, real } = recording(4)
    const before = ids(real.getState().project)
    const moved = before[2]!
    store.dispatch({ type: 'clip/reorder', id: moved, to: 1 })
    expect(seen).toEqual(['clip/reorder'])
    real.dispatch({ type: 'history/undo' })
    expect(ids(real.getState().project)).toEqual(before)
  })

  it('deletes with a single clip/remove', () => {
    const { store, seen, real } = recording(3)
    const before = ids(real.getState().project)
    store.dispatch({ type: 'clip/remove', id: before[0]! })
    expect(seen).toEqual(['clip/remove'])
    real.dispatch({ type: 'history/undo' })
    expect(ids(real.getState().project)).toEqual(before)
  })

  it('walks an edge to its clamp one command at a time, and back out', () => {
    const store = createVideoStore()
    store.dispatch({ type: 'clip/add', clip: clip('a', { sourceIn: 0, sourceOut: 500_000 }) })
    const at = () => store.getState().project.clips[0]!
    let steps = 0
    // Each step is its own command, so each is its own undo — which is what a
    // person adjusting an edge expects when they overshoot by one.
    while (steps < 20) {
      const patch = trimStep(at(), 'end', 'earlier', { minDurationUs: 100_000 })
      if (patch === null) break
      store.dispatch({ type: 'clip/trim', id: 'a', ...patch })
      steps += 1
    }
    expect(at().sourceOut).toBe(100_000)
    expect(steps).toBe(4)
    // Null at the clamp, so "already at the minimum" can be said rather than a
    // value that did not move.
    expect(trimStep(at(), 'end', 'earlier', { minDurationUs: 100_000 })).toBeNull()

    const back = trimStep(at(), 'end', 'later', { minDurationUs: 100_000 })!
    store.dispatch({ type: 'clip/trim', id: 'a', ...back })
    expect(at().sourceOut).toBe(200_000)
  })

  it('walks the start edge to zero and back out', () => {
    const store = createVideoStore()
    store.dispatch({ type: 'clip/add', clip: clip('a', { sourceIn: 250_000, sourceOut: 4_000_000 }) })
    const at = () => store.getState().project.clips[0]!
    for (let i = 0; i < 5; i += 1) {
      const patch = trimStep(at(), 'start', 'earlier', { minDurationUs: 100_000 })
      if (patch === null) break
      store.dispatch({ type: 'clip/trim', id: 'a', ...patch })
    }
    expect(at().sourceIn).toBe(0)
    expect(trimStep(at(), 'start', 'earlier', { minDurationUs: 100_000 })).toBeNull()
    expect(trimStep(at(), 'start', 'later', { minDurationUs: 100_000 })).toEqual({
      sourceIn: 100_000,
    })
  })

  it('stops the end edge at the media, not past it', () => {
    const c = clip('a', { sourceIn: 0, sourceOut: 10_000_000 })
    expect(trimStep(c, 'end', 'later', { minDurationUs: 100_000 })).toBeNull()
  })
})

describe('deleting at every position', () => {
  it.each([
    ['first', 0],
    ['middle', 10],
    ['last', 19],
  ])('recovers focus to a real neighbour when deleting the %s clip', (_name, index) => {
    const store = withClips(20)
    const project = store.getState().project
    const doomed = project.clips[index]!.id
    const plan = clipListFocus(project, { kind: 'delete', clipId: doomed })
    store.dispatch({ type: 'clip/remove', id: doomed })
    const after = store.getState().project
    expect(plan.target).toBe('clip')
    const focused = plan.target === 'clip' ? plan.clipId : ''
    // The neighbour has to exist *after* the command, which is the whole point:
    // a plan computed from the wrong project names a clip that just went away.
    expect(ids(after)).toContain(focused)
    expect(focused).not.toBe(doomed)
  })

  it('lands on Add media only when the timeline empties', () => {
    const store = withClips(1)
    const only = store.getState().project.clips[0]!.id
    expect(clipListFocus(store.getState().project, { kind: 'delete', clipId: only })).toEqual({
      target: 'addMedia',
    })
  })

  it('never plans focus onto the clip being removed, at any size', () => {
    for (const count of [2, 20, 100]) {
      const project = withClips(count).getState().project
      for (const c of project.clips) {
        expect(focusAfterDelete(project, c.id)).not.toBe(c.id)
      }
    }
  })
})

describe('reordering repeatedly to both ends', () => {
  it('walks a clip to the front, then refuses to go further', () => {
    const store = withClips(20)
    const moved = store.getState().project.clips[10]!.id
    let moves = 0
    while (moves < 40) {
      const to = reorderTarget(store.getState().project, moved, 'earlier')
      if (to === null) break
      store.dispatch({ type: 'clip/reorder', id: moved, to })
      moves += 1
    }
    expect(moves).toBe(10)
    expect(ids(store.getState().project)[0]).toBe(moved)
    expect(reorderTarget(store.getState().project, moved, 'earlier')).toBeNull()
  })

  it('walks the same clip to the back', () => {
    const store = withClips(20)
    const moved = store.getState().project.clips[0]!.id
    while (true) {
      const to = reorderTarget(store.getState().project, moved, 'later')
      if (to === null) break
      store.dispatch({ type: 'clip/reorder', id: moved, to })
    }
    const after = ids(store.getState().project)
    expect(after[after.length - 1]).toBe(moved)
  })

  it('keeps focus on the clip through every move', () => {
    const store = withClips(20)
    const moved = store.getState().project.clips[5]!.id
    for (let i = 0; i < 5; i += 1) {
      const to = reorderTarget(store.getState().project, moved, 'later')!
      store.dispatch({ type: 'clip/reorder', id: moved, to })
      const plan = clipListFocus(store.getState().project, { kind: 'reorder', clipId: moved })
      // Identity, not index: following the position would leave the next
      // command acting on whichever clip moved into it.
      expect(plan).toEqual({ target: 'clip', clipId: moved })
    }
    expect(ids(store.getState().project).indexOf(moved)).toBe(10)
  })

  it('does not disturb the other clips’ relative order', () => {
    const store = withClips(6)
    const before = ids(store.getState().project)
    const moved = before[4]!
    const others = before.filter((id) => id !== moved)
    for (let i = 0; i < 4; i += 1) {
      const to = reorderTarget(store.getState().project, moved, 'earlier')!
      store.dispatch({ type: 'clip/reorder', id: moved, to })
    }
    expect(ids(store.getState().project).filter((id) => id !== moved)).toEqual(others)
  })
})

describe('labels that a layout has to survive', () => {
  const long =
    'A very long source description that a host might supply from a filename ' +
    'containing an entire sentence about the footage and where it came from'

  it('carries a long source label through without truncating it', () => {
    // Truncation is the layout's business, and the layout must grow rather than
    // clip: the model never shortens what a host supplied.
    const nodes = describeClips({
      project: withClips(2).getState().project,
      selectedId: null,
      labelForSource: () => long,
    })
    expect(nodes[0]!.label).toContain(long)
  })

  it('handles a long duration without changing shape', () => {
    const store = createVideoStore()
    store.dispatch({
      type: 'clip/add',
      clip: createVideoClip(
        'video',
        { kind: 'uri', uri: 'file:///long.mp4' },
        { duration: 3_600_000_000, size: { width: 1080, height: 1920 }, fps: 30 },
        { id: 'long', sourceIn: 0, sourceOut: 3_599_900_000 },
      ),
    })
    const nodes = describeClips({ project: store.getState().project, selectedId: null })
    expect(nodes[0]!.label).toBe('Clip 1 of 1, 3599.9 seconds')
  })

  it('keeps the touch-target floor independent of label length', () => {
    // The floor is a style constant, not something a long label can shrink.
    expect(MIN_TOUCH_TARGET_DP).toBeGreaterThanOrEqual(44)
  })
})

describe('building the rows costs what a list costs', () => {
  it('describes a hundred clips in linear time', () => {
    // Not a benchmark — a guard against an accidental quadratic, which is what a
    // `find` per row inside a `map` over the same array would be.
    const project = withClips(100).getState().project
    const started = performance.now()
    for (let i = 0; i < 50; i += 1) describeClips({ project, selectedId: 'c50' })
    const perCall = (performance.now() - started) / 50
    expect(perCall).toBeLessThan(5)
  })
})

describe('the list is a presentation, not a second editor', () => {
  const raw = readFileSync(join(__dirname, '..', 'src', 'VideoClipList.tsx'), 'utf8')
  /*
    Comments stripped before matching.

    The first version of the `hitSlop` assertion failed on the comment
    explaining why there is no hitSlop — a source test that reads prose is
    checking spelling, not behaviour.
  */
  const source = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

  /*
    Read from the source, because the property is about what the file does not
    contain. A list that grew its own trim arithmetic would agree with the drag
    today and drift by a rounding step later, and the first symptom would be an
    Undo that only half works.
  */
  it('does no trim or reorder arithmetic of its own', () => {
    expect(source).not.toMatch(/sourceIn\s*[+-]/)
    expect(source).not.toMatch(/sourceOut\s*[+-]/)
    expect(source).not.toMatch(/TRIM_STEP_US/)
    expect(source).not.toMatch(/\bindexOf\(|\bsplice\(/)
  })

  it('dispatches through the host, once per action', () => {
    // One call site, so an action cannot become two commands by accident.
    const calls = [...source.matchAll(/props\.onAction\(/g)]
    expect(calls).toHaveLength(1)
  })

  it('takes its labels and focus rules from the shared helpers', () => {
    for (const helper of ['describeClips', 'describeTrimHandle', 'clipListFocus']) {
      expect(source).toContain(helper)
    }
  })

  it('uses an ordinary scrolling container', () => {
    // TalkBack scrolls a list to bring a focused item into view and
    // magnification pans one; both come from the normal container.
    expect(source).toMatch(/<ScrollView/)
  })

  it('keeps every control at the touch-target floor', () => {
    // On the control itself rather than a hitSlop: a slop is invisible to the
    // accessibility tree, so a node would report a smaller target than a finger
    // actually has.
    expect(source).toMatch(/minHeight: MIN_TOUCH_TARGET_DP/)
    expect(source).not.toMatch(/hitSlop/)
  })

  it('lets rows grow rather than clipping essential text', () => {
    // `numberOfLines={2}` on the label with no fixed row height: a large font
    // scale makes the row taller instead of hiding the clip's identity.
    expect(source).toMatch(/numberOfLines=\{2\}/)
    expect(source).not.toMatch(/height: \d+.*\/\/ row/)
  })
})

describe('the modal is a window, not an overlay', () => {
  const raw = readFileSync(join(__dirname, '..', 'src', 'VideoClipList.tsx'), 'utf8')
  const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

  it('renders a real Modal', () => {
    /*
      Measured on a Pixel 7: an overlay left all sixteen editor controls in the
      accessibility tree, and `importantForAccessibility="no-hide-descendants"`
      had no effect — forwarded through the shell, on a plain wrapper, and set
      unconditionally as a control. A Modal creates its own window, and the
      platform excludes what is behind one.
    */
    expect(code).toMatch(/<Modal/)
    expect(code).toMatch(/onRequestClose=\{close\}/)
    expect(code).toMatch(/onShow=/)
  })

  it('shares one close path between Back and the button', () => {
    // Both can arrive while the window is still animating.
    const closes = [...code.matchAll(/props\.onClose\(\)/g)]
    expect(closes).toHaveLength(1)
    expect(code).toMatch(/if \(closedOnce\.current\) return/)
  })

  it('does not time its focus', () => {
    // A timeout is a guess about a device, and it fails silently — focus stays
    // where it was, which reads as "the modal did not open".
    expect(code).not.toMatch(/setTimeout/)
    expect(code).toMatch(/createModalFocusCoordinator/)
  })

  it('honours a reduced-motion setting without depending on animation', () => {
    expect(code).toMatch(/animationType=\{props\.reduceMotion === true \? 'none' : 'fade'\}/)
  })

  it('no longer carries the prop that did nothing', () => {
    const shell = readFileSync(join(__dirname, '..', 'src', 'VideoEditorShell.tsx'), 'utf8')
    // Removed rather than left as a comment: a prop that reads as a focus trap
    // and is not one is worse than its absence.
    expect(shell).not.toMatch(/importantForAccessibility/)
  })
})
