import {
  createVideoClip,
  createVideoProject,
  type VideoClip,
  type VideoProject,
} from '@pictor-sdk/video-core'
import { describe, expect, it, vi } from 'vitest'
import {
  ANNOUNCE_GAP_MS,
  MIN_TOUCH_TARGET_DP,
  TRIM_STEP_US,
  announceTrim,
  clipListFocus,
  createAnnouncer,
  describeClipAction,
  describeClips,
  describeTrimHandle,
  focusAfterDelete,
  progressMilestone,
  reorderTarget,
  trimStep,
  zoomStep,
} from '../src/timelineSemantics'

/**
 * What a screen reader is told, and what it can do.
 *
 * The M4.2 audit found a timeline every geometry assertion passed and no screen
 * reader could use: the clips are *drawn*, so they had no accessibility node at
 * all. Drawing produces no semantics, and nothing that measures pixels notices.
 *
 * So the semantics are data, and this is where the parts that are easy to get
 * quietly wrong get pinned — focus after a deletion, a trim that stops at its
 * own limit, an announcement policy that does not talk over itself.
 */

const clip = (id: string, over: Record<string, unknown> = {}): VideoClip =>
  createVideoClip(
    'video',
    { kind: 'uri', uri: `file:///${id}.mp4` },
    { duration: 10_000_000, size: { width: 1080, height: 1920 }, fps: 30 },
    { id, sourceIn: 0, sourceOut: 4_000_000, ...over },
  )

const projectOf = (clips: VideoClip[]): VideoProject => ({
  ...createVideoProject(),
  clips,
})

describe('every clip is something a screen reader can find', () => {
  it('carries position, count and duration', () => {
    const nodes = describeClips({
      project: projectOf([clip('a'), clip('b'), clip('c')]),
      selectedId: null,
    })
    expect(nodes).toHaveLength(3)
    expect(nodes[1]!.label).toBe('Clip 2 of 3, 4 seconds')
    expect(nodes[1]!.position).toBe(2)
    expect(nodes[1]!.count).toBe(3)
  })

  it('speaks a duration rather than showing a timecode', () => {
    // "0:04.000" is read out character by character by most screen readers.
    const nodes = describeClips({
      project: projectOf([clip('a', { sourceOut: 4_500_000 })]),
      selectedId: null,
    })
    expect(nodes[0]!.label).toContain('4.5 seconds')
    expect(nodes[0]!.label).not.toMatch(/\d:\d\d\./)
  })

  it('says "1 second" rather than "1 seconds"', () => {
    const nodes = describeClips({
      project: projectOf([clip('a', { sourceOut: 1_000_000 })]),
      selectedId: null,
    })
    expect(nodes[0]!.label).toBe('Clip 1 of 1, 1 second')
  })

  it('adds the host’s source label when there is one', () => {
    const nodes = describeClips({
      project: projectOf([clip('a')]),
      selectedId: null,
      // Only the host knows whether a source is a file, an asset or a database
      // row, so a useful name cannot be derived here.
      labelForSource: () => 'Beach footage',
    })
    expect(nodes[0]!.label).toBe('Clip 1 of 1, 4 seconds, Beach footage')
  })

  it('still identifies a clip when the host offers no label', () => {
    const nodes = describeClips({
      project: projectOf([clip('a')]),
      selectedId: null,
      labelForSource: () => null,
    })
    expect(nodes[0]!.label).toBe('Clip 1 of 1, 4 seconds')
  })

  it('puts what identifies the clip before the state', () => {
    // A person often moves on before the end of a label, and the platform
    // conveys selection separately anyway.
    const nodes = describeClips({
      project: projectOf([clip('a'), clip('b')]),
      selectedId: 'a',
    })
    expect(nodes[0]!.label.startsWith('Clip 1 of 2')).toBe(true)
    expect(nodes[0]!.label).not.toMatch(/selected/i)
    expect(nodes[0]!.selected).toBe(true)
  })

  it('offers editing actions only on the selected clip', () => {
    const nodes = describeClips({
      project: projectOf([clip('a'), clip('b')]),
      selectedId: 'b',
    })
    // Eight actions on every clip makes the action menu useless in a long
    // timeline, and the visual UI keys them on the selection too.
    expect(nodes[0]!.actions).toEqual(['select'])
    expect(nodes[1]!.actions).toContain('delete')
    expect(nodes[1]!.actions).toContain('moveEarlier')
    expect(nodes[1]!.actions).toContain('trimStartLater')
  })

  it('offers every operation the touch UI does', () => {
    const nodes = describeClips({ project: projectOf([clip('a')]), selectedId: 'a' })
    // A precision drag on a 54 dp track is not something a screen-reader user
    // can perform; nothing may be reachable by gesture alone.
    for (const action of ['trimStartEarlier', 'trimEndLater', 'moveEarlier', 'moveLater', 'delete']) {
      expect(nodes[0]!.actions).toContain(action)
    }
  })
})

describe('the two trim handles are told apart', () => {
  it('names the edge, because that is all that distinguishes them', () => {
    const start = describeTrimHandle(clip('a'), 'start')
    const end = describeTrimHandle(clip('a'), 'end')
    expect(start.label).toBe('Trim start')
    expect(end.label).toBe('Trim end')
    expect(start.label).not.toBe(end.label)
  })

  it('carries the point each edge sits at', () => {
    const c = clip('a', { sourceIn: 1_500_000, sourceOut: 6_000_000 })
    expect(describeTrimHandle(c, 'start').value).toContain('1.500')
    expect(describeTrimHandle(c, 'end').value).toContain('6.000')
  })

  it('is adjustable, so the platform’s own gestures reach it', () => {
    expect(describeTrimHandle(clip('a'), 'start').adjustable).toBe(true)
  })
})

describe('trimming by action', () => {
  it('moves an edge by a fixed step in both directions', () => {
    const c = clip('a', { sourceIn: 1_000_000, sourceOut: 5_000_000 })
    expect(trimStep(c, 'start', 'later', { minDurationUs: 100_000 })).toEqual({
      sourceIn: 1_000_000 + TRIM_STEP_US,
    })
    expect(trimStep(c, 'start', 'earlier', { minDurationUs: 100_000 })).toEqual({
      sourceIn: 1_000_000 - TRIM_STEP_US,
    })
    expect(trimStep(c, 'end', 'later', { minDurationUs: 100_000 })).toEqual({
      sourceOut: 5_000_000 + TRIM_STEP_US,
    })
  })

  it('is a fixed step, not a proportion of the clip', () => {
    // A proportional step makes the same command do something different on
    // every clip, which is impossible to build a habit around.
    const short = trimStep(clip('a', { sourceOut: 1_000_000 }), 'end', 'earlier', {
      minDurationUs: 100_000,
    })
    const long = trimStep(clip('b', { sourceOut: 9_000_000 }), 'end', 'earlier', {
      minDurationUs: 100_000,
    })
    expect(1_000_000 - short!.sourceOut!).toBe(9_000_000 - long!.sourceOut!)
  })

  it('clamps at the minimum length rather than refusing', () => {
    const c = clip('a', { sourceIn: 0, sourceOut: 150_000 })
    // Holding the action walks the edge to its limit and stops, instead of
    // failing silently partway.
    const patch = trimStep(c, 'end', 'earlier', { minDurationUs: 100_000 })
    expect(patch).toEqual({ sourceOut: 100_000 })
  })

  it('clamps at the start of the media', () => {
    const c = clip('a', { sourceIn: 50_000, sourceOut: 4_000_000 })
    expect(trimStep(c, 'start', 'earlier', { minDurationUs: 100_000 })).toEqual({ sourceIn: 0 })
  })

  it('clamps at the end of the media', () => {
    const c = clip('a', { sourceIn: 0, sourceOut: 9_950_000 })
    expect(trimStep(c, 'end', 'later', { minDurationUs: 100_000 })).toEqual({
      sourceOut: 10_000_000,
    })
  })

  it('returns null at a limit, so "already at the start" can be said', () => {
    const c = clip('a', { sourceIn: 0, sourceOut: 4_000_000 })
    // Announcing an unchanged value is worse than saying nothing moved.
    expect(trimStep(c, 'start', 'earlier', { minDurationUs: 100_000 })).toBeNull()
    const full = clip('b', { sourceIn: 0, sourceOut: 10_000_000 })
    expect(trimStep(full, 'end', 'later', { minDurationUs: 100_000 })).toBeNull()
  })

  it('produces a bounds patch, which is one command', () => {
    const patch = trimStep(clip('a'), 'end', 'earlier', { minDurationUs: 100_000 })
    // The same `clip/trim` the drag path ends in: one action, one history
    // entry, one Undo to reverse it.
    expect(Object.keys(patch!)).toEqual(['sourceOut'])
  })
})

describe('what is said after an adjustment', () => {
  it('gives the point and the resulting duration', () => {
    const c = clip('a', { sourceIn: 1_000_000, sourceOut: 5_000_000 })
    // The point alone leaves a person doing arithmetic; the duration alone
    // hides which edge moved.
    expect(announceTrim(c, 'start')).toBe('Start 0:01.000, 4 seconds')
    expect(announceTrim(c, 'end')).toBe('End 0:05.000, 4 seconds')
  })
})

describe('reordering without a drag', () => {
  it('moves a clip one place in either direction', () => {
    const p = projectOf([clip('a'), clip('b'), clip('c')])
    expect(reorderTarget(p, 'b', 'earlier')).toBe(0)
    expect(reorderTarget(p, 'b', 'later')).toBe(2)
  })

  it('refuses to move past either end', () => {
    const p = projectOf([clip('a'), clip('b')])
    expect(reorderTarget(p, 'a', 'earlier')).toBeNull()
    expect(reorderTarget(p, 'b', 'later')).toBeNull()
  })

  it('returns null for a clip that is not there', () => {
    expect(reorderTarget(projectOf([clip('a')]), 'ghost', 'later')).toBeNull()
  })
})

describe('focus after a deletion', () => {
  it('moves to the next clip', () => {
    const p = projectOf([clip('a'), clip('b'), clip('c')])
    expect(focusAfterDelete(p, 'b')).toBe('c')
  })

  it('moves to the previous one when the last is deleted', () => {
    const p = projectOf([clip('a'), clip('b'), clip('c')])
    expect(focusAfterDelete(p, 'c')).toBe('b')
  })

  it('is null when nothing is left', () => {
    // Android drops focus to the window root otherwise, returning a person to
    // the top of the screen having deleted something in the middle.
    expect(focusAfterDelete(projectOf([clip('a')]), 'a')).toBeNull()
  })

  it('never names the clip being deleted', () => {
    const p = projectOf([clip('a'), clip('b'), clip('c')])
    for (const id of ['a', 'b', 'c']) {
      expect(focusAfterDelete(p, id)).not.toBe(id)
    }
  })
})

describe('zoom without a pinch', () => {
  it('steps by a fixed ratio in both directions', () => {
    // A pinch is two simultaneous pointers, which a screen-reader user cannot
    // produce — so without a control, zoom is unreachable rather than awkward.
    expect(zoomStep(1, 'in')).toBeCloseTo(1.5, 6)
    expect(zoomStep(1.5, 'out')).toBeCloseTo(1, 6)
  })

  it('stops at its bounds instead of running away', () => {
    expect(zoomStep(8, 'in', { min: 0.25, max: 8 })).toBe(8)
    expect(zoomStep(0.25, 'out', { min: 0.25, max: 8 })).toBe(0.25)
  })

  it('is reversible, so a person can get back to where they were', () => {
    const start = 2
    expect(zoomStep(zoomStep(start, 'in'), 'out')).toBeCloseTo(start, 6)
  })
})

describe('export progress does not become a firehose', () => {
  it('announces quarters, not every update', () => {
    expect(progressMilestone(20, 26)).toBe('Exporting, 25 percent')
    expect(progressMilestone(26, 30)).toBeNull()
    expect(progressMilestone(49, 51)).toBe('Exporting, 50 percent')
  })

  it('never announces the same milestone twice', () => {
    let previous = 0
    const said: string[] = []
    for (const percent of [10, 25, 26, 40, 50, 51, 74, 75, 99]) {
      const text = progressMilestone(previous, percent)
      if (text !== null) said.push(text)
      previous = percent
    }
    expect(said).toEqual([
      'Exporting, 25 percent',
      'Exporting, 50 percent',
      'Exporting, 75 percent',
    ])
  })

  it('says nothing at 100', () => {
    // Completion is its own message, made when the file exists rather than when
    // the encoder says so.
    expect(progressMilestone(99, 100)).toBeNull()
  })

  it('survives a jump that crosses several milestones', () => {
    expect(progressMilestone(0, 80)).toBe('Exporting, 25 percent')
  })
})

describe('the announcer does not talk over itself', () => {
  const announcer = () => {
    const said: string[] = []
    return { said, a: createAnnouncer({ speak: (t) => said.push(t) }) }
  }

  it('says the first of a burst immediately', () => {
    const { said, a } = announcer()
    a.offer('Start 0:01.000', 0)
    expect(said).toEqual(['Start 0:01.000'])
  })

  it('holds the rest, and delivers only where the person stopped', () => {
    const { said, a } = announcer()
    a.offer('Start 0:01.000', 0)
    for (let i = 1; i <= 8; i += 1) a.offer(`Start 0:0${i}.000`, i * 50)
    // Still inside the gap: nothing more has been said.
    expect(said).toEqual(['Start 0:01.000'])
    a.flush(ANNOUNCE_GAP_MS + 1)
    // The last value, not a queue of stale ones — a screen reader still
    // speaking after the change finished is worse than silence.
    expect(said).toEqual(['Start 0:01.000', 'Start 0:08.000'])
  })

  it('says nothing on a flush with nothing held', () => {
    const { said, a } = announcer()
    a.offer('one', 0)
    a.flush(5000)
    a.flush(9000)
    expect(said).toEqual(['one'])
  })

  it('speaks again once the gap has passed', () => {
    const { said, a } = announcer()
    a.offer('one', 0)
    a.offer('two', ANNOUNCE_GAP_MS)
    expect(said).toEqual(['one', 'two'])
  })

  it('delivers completion and errors immediately, clearing anything held', () => {
    const { said, a } = announcer()
    a.offer('Start 0:01.000', 0)
    a.offer('Start 0:02.000', 100)
    a.now('Export complete')
    a.flush(10_000)
    // The held trim value is stale the moment the export finishes, and
    // announcing it after "complete" would be nonsense.
    expect(said).toEqual(['Start 0:01.000', 'Export complete'])
  })

  it('announces a single event once', () => {
    const speak = vi.fn()
    const a = createAnnouncer({ speak })
    a.now('Export failed')
    expect(speak).toHaveBeenCalledTimes(1)
  })
})

describe('the constants the layout has to honour', () => {
  it('clears the stricter of the two touch-target floors', () => {
    // Android's own guidance is 48 dp; 44 is the tracker's number and the
    // stricter floor, so it is the one asserted.
    expect(MIN_TOUCH_TARGET_DP).toBeGreaterThanOrEqual(44)
  })

  it('uses a trim step a person can both hear and repeat', () => {
    expect(TRIM_STEP_US).toBe(100_000)
  })
})

describe('where focus goes in the clip list', () => {
  const p = projectOf([clip('a'), clip('b'), clip('c')])

  it('opens on the selected clip', () => {
    // Continuing where the canvas was, rather than starting a person at the top
    // of a hundred rows.
    expect(clipListFocus(p, { kind: 'open', selectedId: 'b' })).toEqual({
      target: 'clip',
      clipId: 'b',
    })
  })

  it('opens on the first clip when nothing is selected', () => {
    expect(clipListFocus(p, { kind: 'open', selectedId: null })).toEqual({
      target: 'clip',
      clipId: 'a',
    })
  })

  it('opens on Add media when there are no clips', () => {
    expect(clipListFocus(projectOf([]), { kind: 'open', selectedId: null })).toEqual({
      target: 'addMedia',
    })
  })

  it('stays on the same trim control after an adjustment', () => {
    // So a person can adjust repeatedly without hunting for the control again
    // between every step.
    expect(clipListFocus(p, { kind: 'trim', clipId: 'b', edge: 'end' })).toEqual({
      target: 'trim',
      clipId: 'b',
      edge: 'end',
    })
  })

  it('follows the moved clip, not the position it left', () => {
    // Following the position would leave the next command acting on whichever
    // clip moved into it.
    expect(clipListFocus(p, { kind: 'reorder', clipId: 'a' })).toEqual({
      target: 'clip',
      clipId: 'a',
    })
  })

  it.each([
    ['a', 'b'],
    ['b', 'c'],
    ['c', 'b'],
  ])('moves to a neighbour after deleting %s', (deleted, expected) => {
    expect(clipListFocus(p, { kind: 'delete', clipId: deleted })).toEqual({
      target: 'clip',
      clipId: expected,
    })
  })

  it('falls back to Add media when the last clip is deleted', () => {
    expect(clipListFocus(projectOf([clip('a')]), { kind: 'delete', clipId: 'a' })).toEqual({
      target: 'addMedia',
    })
  })

  it('closes onto the selected clip when it is visible on the canvas', () => {
    expect(
      clipListFocus(p, { kind: 'close', selectedId: 'b', visibleIds: ['a', 'b'] }),
    ).toEqual({ target: 'clip', clipId: 'b' })
  })

  it('closes onto the opening control when the selection is scrolled away', () => {
    // That control is on screen by definition, and is where the person was.
    expect(clipListFocus(p, { kind: 'close', selectedId: 'c', visibleIds: ['a'] })).toEqual({
      target: 'openList',
    })
    expect(clipListFocus(p, { kind: 'close', selectedId: null, visibleIds: ['a'] })).toEqual({
      target: 'openList',
    })
  })
})

describe('describeClipAction', () => {
  it('names the clip a row control acts on', () => {
    expect(describeClipAction('delete', 2, 3)).toBe('Delete clip 2 of 3')
    expect(describeClipAction('moveEarlier', 1, 3)).toBe('Move clip 1 of 3 earlier')
    expect(describeClipAction('moveLater', 3, 3)).toBe('Move clip 3 of 3 later')
  })

  it('distinguishes every row, which is the whole point', () => {
    /*
      Three rows used to offer three controls all called "Delete clip". A screen
      reader announced the same thing three times with nothing to say which clip
      went, and a scenario asking for the middle one deleted the first — a
      result that looked exactly like a product defect.
    */
    const spoken = [1, 2, 3].map((position) => describeClipAction('delete', position, 3))
    expect(new Set(spoken).size).toBe(3)
  })

  it('says which clip the trim toggle belongs to, in both states', () => {
    expect(describeClipAction('trim', 2, 3)).toBe('Trim clip 2 of 3')
    expect(describeClipAction('hideTrim', 2, 3)).toBe('Hide trim controls for clip 2 of 3')
  })

  it('covers the actions a row can carry', () => {
    const actions = [
      'select', 'trimStartEarlier', 'trimStartLater', 'trimEndEarlier',
      'trimEndLater', 'moveEarlier', 'moveLater', 'delete',
    ] as const
    for (const action of actions) {
      const label = describeClipAction(action, 1, 2)
      expect(label).toContain('clip 1 of 2')
      expect(label[0]).toBe(label[0]?.toUpperCase())
    }
  })
})
