import { clipDuration, formatMicros, type Micros, type VideoClip, type VideoProject } from '@pictor-sdk/video-core'

/**
 * What a screen reader is told about the timeline, and what it can do to it.
 *
 * ## Why this exists at all
 *
 * The timeline is *drawn*, not composed from views. Skia paints clips, handles
 * and the playhead into one canvas, so the accessibility tree sees a few
 * unlabelled `ViewGroup`s — the M4.2 audit found exactly that: every button had
 * a label and a state, and a screen reader could not select, trim, reorder or
 * delete a clip because there was nothing there to focus. Drawing produces no
 * semantics, and no amount of geometry testing notices.
 *
 * So the semantics are built deliberately, here, as data. Pure functions over a
 * project and a selection, with no React and no platform — which is what lets
 * the hard parts be tested rather than demonstrated: focus after a deletion, a
 * trim that clamps at its own minimum, an announcement policy that does not
 * flood.
 *
 * ## Actions, not gestures
 *
 * Every operation the timeline offers by touch has an action here: trim by a
 * fixed increment in either direction, move a clip earlier or later, zoom in or
 * out, select, delete. A precision drag on a 54 dp track is not something a
 * person using a screen reader can perform, and a pinch is not something they
 * can perform at all — so neither may be the only route to a result.
 *
 * Each action maps to **one** dispatch, the same one the gesture path ends in.
 * That is what keeps undo working the way it looks: one action, one history
 * entry, one Undo to reverse it.
 *
 * @experimental
 */

/**
 * How much one trim action moves an edge.
 *
 * 100 ms is a deliberate compromise. Small enough that a person can land on a
 * cut they can hear, large enough that trimming a second does not take ten
 * actions. It is a *fixed* step rather than a proportion of the clip, because a
 * proportional step means the same command does something different on every
 * clip, which is impossible to build a habit around.
 *
 * @experimental
 */
export const TRIM_STEP_US: Micros = 100_000

/**
 * The smallest a control may be and still be reliably hittable.
 *
 * Android's own guidance is 48 dp; 44 is the tracker's number and the stricter
 * of the two floors this has to clear, so it is the one asserted.
 *
 * @experimental
 */
export const MIN_TOUCH_TARGET_DP = 44

/** How far apart continuous announcements may be. @experimental */
export const ANNOUNCE_GAP_MS = 500

/** @experimental */
export type TimelineActionName =
  | 'select'
  | 'trimStartEarlier'
  | 'trimStartLater'
  | 'trimEndEarlier'
  | 'trimEndLater'
  | 'moveEarlier'
  | 'moveLater'
  | 'delete'

/**
 * What a control is called when it belongs to one clip among several.
 *
 * A clip list renders the same four controls on every row, and labelling them
 * by what they do alone makes them indistinguishable: a screen reader moving
 * through three clips announces "Delete clip, Delete clip, Delete clip", with
 * nothing saying which one goes, and deleting is not undone by moving on. The
 * row above each set is already named "clip 2 of 3"; this carries that into the
 * controls so each says what it acts on.
 *
 * The visible text stays short — a button reading "Delete clip 2 of 3" would
 * not fit, and sighted users have the row's position on screen already.
 *
 * It also makes the controls addressable by name, which is what lets a test ask
 * for a specific row's delete rather than the first one that matches. A
 * scenario that meant to remove the middle clip removed the first instead, and
 * the result looked exactly like a product defect until the labels were
 * noticed.
 *
 * @experimental
 */
export function describeClipAction(
  action: TimelineActionName | 'trim' | 'hideTrim',
  position: number,
  count: number,
): string {
  const clip = `clip ${position} of ${count}`
  switch (action) {
    case 'select':
      return `Select ${clip}`
    case 'moveEarlier':
      return `Move ${clip} earlier`
    case 'moveLater':
      return `Move ${clip} later`
    case 'delete':
      return `Delete ${clip}`
    case 'trim':
      return `Trim ${clip}`
    case 'hideTrim':
      return `Hide trim controls for ${clip}`
    case 'trimStartEarlier':
      return `Trim ${clip} start earlier`
    case 'trimStartLater':
      return `Trim ${clip} start later`
    case 'trimEndEarlier':
      return `Trim ${clip} end earlier`
    case 'trimEndLater':
      return `Trim ${clip} end later`
  }
}

/** One clip, as a screen reader meets it. @experimental */
export interface ClipSemantics {
  clipId: string
  /** 1-based: "clip 2 of 3" is what a person hears, not "index 1". */
  position: number
  count: number
  label: string
  hint: string
  selected: boolean
  /**
   * What can be done from here.
   *
   * Trim and move actions appear only on the selected clip: offering eight
   * actions on every clip in a long timeline makes the action menu useless, and
   * the selection is what the visual UI keys them on too.
   */
  actions: TimelineActionName[]
}

/** @experimental */
export interface ClipSemanticsOptions {
  project: VideoProject
  selectedId: string | null
  /**
   * A name for the clip's media, if the host has one.
   *
   * Only the host knows whether a source is a file, a library asset or a row in
   * a database, so a useful label cannot be derived here. Without one the label
   * still carries position and duration, which is the part that is always true.
   */
  labelForSource?: (clip: VideoClip) => string | null
}

/** Speech-shaped, not display-shaped: "4.5 seconds", never "0:04.500". */
function spokenDuration(micros: Micros): string {
  const seconds = Math.round(micros / 100_000) / 10
  return seconds === 1 ? '1 second' : `${seconds} seconds`
}

/** @experimental */
export function describeClips(options: ClipSemanticsOptions): ClipSemantics[] {
  const clips = options.project.clips
  return clips.map((clip, index) => {
    const selected = clip.id === options.selectedId
    const source = options.labelForSource?.(clip) ?? null
    /*
      Position, duration, source, state — in that order.

      A screen reader reads a label from the start and a person often moves on
      before the end, so what identifies the clip comes first and the state that
      the platform also conveys comes last.
    */
    const parts = [
      `Clip ${index + 1} of ${clips.length}`,
      spokenDuration(clipDuration(clip)),
    ]
    if (source !== null && source.length > 0) parts.push(source)
    return {
      clipId: clip.id,
      position: index + 1,
      count: clips.length,
      selected,
      label: parts.join(', '),
      hint: selected ? 'Selected. Use actions to trim, move or delete' : 'Double tap to select',
      actions: selected
        ? [
            'trimStartEarlier',
            'trimStartLater',
            'trimEndEarlier',
            'trimEndLater',
            'moveEarlier',
            'moveLater',
            'delete',
          ]
        : ['select'],
    }
  })
}

/** A trim handle, focusable in its own right. @experimental */
export interface HandleSemantics {
  edge: 'start' | 'end'
  label: string
  hint: string
  /** The source position this edge currently sits at, spoken. */
  value: string
  /** Increment and decrement, so the platform's own adjust gestures work. */
  adjustable: true
}

/**
 * Independently focusable, and named for what they do.
 *
 * "Handle" twice is what a drawn timeline would give if it labelled anything at
 * all: two identically-named stops with no way to tell which edge moves. The
 * edge is in the name because that is the only thing distinguishing them.
 *
 * @experimental
 */
export function describeTrimHandle(clip: VideoClip, edge: 'start' | 'end'): HandleSemantics {
  const at = edge === 'start' ? clip.sourceIn : clip.sourceOut
  return {
    edge,
    label: edge === 'start' ? 'Trim start' : 'Trim end',
    hint: 'Swipe up or down to adjust by 0.1 seconds',
    value: formatMicros(at),
    adjustable: true,
  }
}

/**
 * Where an edge lands after one action, or `null` if it cannot move.
 *
 * Returns the *bounds patch*, not a new clip, so the caller dispatches the same
 * `clip/trim` command the drag path does — one command, one history entry, one
 * Undo. A step that would cross the minimum length or run past the media is
 * clamped rather than refused, so holding the action walks an edge to its limit
 * and stops there instead of failing silently partway.
 *
 * `null` means the edge is already at that limit, which is what lets the caller
 * announce "already at the start" rather than a value that did not change.
 *
 * @experimental
 */
export function trimStep(
  clip: VideoClip,
  edge: 'start' | 'end',
  direction: 'earlier' | 'later',
  options: { stepUs?: Micros; minDurationUs: Micros } = { minDurationUs: 100_000 },
): { sourceIn?: Micros; sourceOut?: Micros } | null {
  const step = options.stepUs ?? TRIM_STEP_US
  const delta = direction === 'earlier' ? -step : step
  const mediaEnd = clip.metadata.duration ?? clip.sourceOut

  if (edge === 'start') {
    const lo = 0
    const hi = clip.sourceOut - options.minDurationUs
    const next = Math.max(lo, Math.min(hi, clip.sourceIn + delta))
    return next === clip.sourceIn ? null : { sourceIn: next }
  }
  const lo = clip.sourceIn + options.minDurationUs
  const hi = mediaEnd
  const next = Math.max(lo, Math.min(hi, clip.sourceOut + delta))
  return next === clip.sourceOut ? null : { sourceOut: next }
}

/**
 * What to say after an edge moved.
 *
 * The new in- or out-point *and* the resulting duration: the point alone leaves
 * a person doing arithmetic to find out how long the clip now is, and the
 * duration alone hides which edge moved.
 *
 * @experimental
 */
export function announceTrim(clip: VideoClip, edge: 'start' | 'end'): string {
  const point = edge === 'start' ? clip.sourceIn : clip.sourceOut
  const name = edge === 'start' ? 'Start' : 'End'
  return `${name} ${formatMicros(point)}, ${spokenDuration(clipDuration(clip))}`
}

/**
 * The index a clip moves to, or `null` at the ends.
 *
 * Named for the timeline rather than the array: "move earlier" is what the
 * action says and what a person means, and it happens to be a smaller index.
 *
 * @experimental
 */
export function reorderTarget(
  project: VideoProject,
  clipId: string,
  direction: 'earlier' | 'later',
): number | null {
  const index = project.clips.findIndex((clip) => clip.id === clipId)
  if (index < 0) return null
  const to = direction === 'earlier' ? index - 1 : index + 1
  if (to < 0 || to >= project.clips.length) return null
  return to
}

/**
 * Which clip should hold focus once this one is gone.
 *
 * The next clip, or the previous one when the deleted clip was last. Focus
 * landing nowhere is the failure this prevents: Android drops it to the window
 * root, and a person is returned to the top of the screen having deleted
 * something in the middle of a timeline.
 *
 * `null` means the timeline is now empty and focus belongs to whatever the empty
 * state offers.
 *
 * @experimental
 */
export function focusAfterDelete(project: VideoProject, clipId: string): string | null {
  const index = project.clips.findIndex((clip) => clip.id === clipId)
  if (index < 0) return null
  const remaining = project.clips.filter((clip) => clip.id !== clipId)
  if (remaining.length === 0) return null
  return (remaining[index] ?? remaining[remaining.length - 1]!).id
}

/**
 * Zoom, as a control rather than a pinch.
 *
 * A pinch is two simultaneous pointers, which is not something a screen-reader
 * user can produce — so without this, zoom is unreachable rather than merely
 * awkward. Steps by a fixed ratio so each command is the same size to a person.
 *
 * @experimental
 */
export function zoomStep(
  current: number,
  direction: 'in' | 'out',
  bounds: { min: number; max: number; ratio?: number } = { min: 0.25, max: 8 },
): number {
  const ratio = bounds.ratio ?? 1.5
  const next = direction === 'in' ? current * ratio : current / ratio
  return Math.max(bounds.min, Math.min(bounds.max, next))
}

/**
 * Which export percentages are worth saying out loud.
 *
 * Progress arrives at up to 8 Hz. Announcing each one produces a screen reader
 * that says nothing but numbers for the length of an export and cannot be
 * interrupted to say anything else — the reason the platform has a polite live
 * region rather than a firehose. Quarters are enough to know it is moving.
 *
 * Returns the phrase to announce, or `null`. Never announces the same milestone
 * twice, and never announces 100: completion is its own message, made when the
 * file exists rather than when the encoder says so.
 *
 * @experimental
 */
export function progressMilestone(previousPercent: number, percent: number): string | null {
  const milestones = [25, 50, 75]
  for (const milestone of milestones) {
    if (previousPercent < milestone && percent >= milestone) return `Exporting, ${milestone} percent`
  }
  return null
}

/**
 * Which control should hold focus after an operation in the clip list.
 *
 * Focus is the part a screen reader user cannot recover from by looking. Android
 * drops it to the window root whenever the view holding it disappears, so a
 * deletion mid-list returns a person to the top of the screen — and a reorder
 * that leaves focus on a *position* rather than on the moved clip silently
 * changes which clip the next command acts on.
 *
 * Returned as a description rather than a node, because the rules are the part
 * worth testing and a `reactTag` is not something a pure function can hold.
 *
 * @experimental
 */
export type ClipListFocus =
  | { target: 'clip'; clipId: string }
  | { target: 'trim'; clipId: string; edge: 'start' | 'end' }
  | { target: 'addMedia' }
  | { target: 'openList' }

/** @experimental */
export type ClipListEvent =
  | { kind: 'open'; selectedId: string | null }
  | { kind: 'trim'; clipId: string; edge: 'start' | 'end' }
  | { kind: 'reorder'; clipId: string }
  | { kind: 'delete'; clipId: string }
  | { kind: 'close'; selectedId: string | null; visibleIds: readonly string[] }

/**
 * The focus rules, in one place.
 *
 * Every one of these has a wrong answer that is invisible in a screenshot and
 * obvious to someone using the list: focus landing on the row that took the
 * deleted clip's index rather than the next clip, or on the trim control's
 * position rather than the control itself after an adjustment.
 *
 * @experimental
 */
export function clipListFocus(project: VideoProject, event: ClipListEvent): ClipListFocus {
  switch (event.kind) {
    case 'open': {
      // The selected clip, so opening the list continues where the canvas was
      // rather than starting a person at the top of a hundred rows.
      const id = event.selectedId ?? project.clips[0]?.id ?? null
      return id === null ? { target: 'addMedia' } : { target: 'clip', clipId: id }
    }
    case 'trim':
      // The same control, so a person can adjust repeatedly without hunting for
      // it again between every step.
      return { target: 'trim', clipId: event.clipId, edge: event.edge }
    case 'reorder':
      // The clip, not the index. Following the position would leave the next
      // command acting on whichever clip moved into it.
      return { target: 'clip', clipId: event.clipId }
    case 'delete': {
      const next = focusAfterDelete(project, event.clipId)
      return next === null ? { target: 'addMedia' } : { target: 'clip', clipId: next }
    }
    case 'close': {
      /*
        Back to the canvas, if the selected clip is visible there.

        Otherwise the control that opened the list — which is on screen by
        definition, and is where the person was before.
      */
      const id = event.selectedId
      if (id !== null && event.visibleIds.includes(id)) return { target: 'clip', clipId: id }
      return { target: 'openList' }
    }
  }
}

/** @experimental */
export interface Announcer {
  /**
   * Offer text to announce.
   *
   * Continuous changes collapse: while they keep arriving, only the first
   * crosses immediately, and the **last** one is delivered when they stop. A
   * person adjusting an edge repeatedly wants to hear where they ended up, not
   * every step on the way — and a queue of stale values is worse than silence,
   * because it is still speaking after the change finished.
   */
  offer(text: string, atMs: number): void
  /** Deliver anything held, if enough time has passed. Call on a tick. */
  flush(atMs: number): void
  /** Say this now, regardless. For completion and errors, which happen once. */
  now(text: string): void
}

/** @experimental */
export function createAnnouncer(options: {
  speak: (text: string) => void
  gapMs?: number
}): Announcer {
  const gapMs = options.gapMs ?? ANNOUNCE_GAP_MS
  let lastSpokenAtMs = Number.NEGATIVE_INFINITY
  let pending: string | null = null

  return {
    offer(text, atMs) {
      if (atMs - lastSpokenAtMs >= gapMs) {
        pending = null
        lastSpokenAtMs = atMs
        options.speak(text)
        return
      }
      // Held, and overwritten by anything newer: only the value the person
      // stopped on is worth hearing.
      pending = text
    },
    flush(atMs) {
      if (pending === null || atMs - lastSpokenAtMs < gapMs) return
      const text = pending
      pending = null
      lastSpokenAtMs = atMs
      options.speak(text)
    },
    now(text) {
      // Completion and errors are single events with nothing following them, so
      // they are never held — and they clear anything that was.
      pending = null
      lastSpokenAtMs = Number.NEGATIVE_INFINITY
      options.speak(text)
    },
  }
}
