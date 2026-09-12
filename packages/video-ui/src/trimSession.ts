import { clipDuration, trimTo, type Micros, type VideoClip, type VideoStore } from '@pictor-sdk/video-core'

/**
 * One trim drag, from touch-down to release.
 *
 * The gesture used to dispatch a `clip/trim` on every movement. Measured on a
 * Pixel 7, one 1.2 second drag produced **103 store commands and 672 React
 * renders** — every frame of the drag crossed to the JS runtime, reduced the
 * project, and re-rendered the timeline, to move a handle by one pixel.
 *
 * So the drag no longer edits anything. It computes a **draft** from an
 * immutable touch-down anchor, the UI paints from that draft, and the model
 * hears once, on release.
 *
 * ## Why an anchor rather than the live clip
 *
 * Every draft is a pure function of the clip **as it was when the finger
 * landed** and the gesture's total translation. Nothing reads the clip as it is
 * becoming. That is not only tidier — it is the difference between a handle
 * that tracks the finger and one that creeps away from it. An implementation
 * that applies each movement to the previous result loses whatever a clamp
 * discarded, so a drag that runs past the minimum and comes back returns short,
 * by exactly the amount it was over. Deriving from the anchor cannot do that,
 * and `trimSession.test.ts` states it as a counter-example.
 *
 * It is also what makes direction reversals within one gesture correct for free,
 * and what stops a selection change mid-drag from moving the edit to another
 * clip.
 *
 * ## What is deliberately not here
 *
 * **Preview seeking.** Drawing a handle is cheap and must happen at display
 * cadence; decoding a frame is not and cannot. Throttling them together would
 * make the handle step visibly, which is the thing a person actually notices, so
 * the seek is the caller's business and is throttled separately.
 *
 * **The minimum clip length.** `trimTo` owns the clamps, and `MIN_CLIP_MICROS`
 * is a product decision rather than part of a performance repair.
 *
 * Plain logic over the store, so every ordering is testable in Node — including
 * the ones a person cannot reliably perform, like releasing during a clamp or
 * changing the selection mid-drag.
 *
 * @experimental
 */

/** What the finger landed on. Never mutated for the life of the gesture. @experimental */
export interface TrimAnchor {
  /** The clip exactly as it was at touch-down. */
  readonly clip: VideoClip
  readonly edge: 'start' | 'end'
  /** The scale at touch-down, in dp per second. */
  readonly pxPerSecond: number
}

/** Where the edge is right now. Geometry only; nothing is committed. @experimental */
export interface TrimDraft {
  readonly sourceIn: Micros
  readonly sourceOut: Micros
  /** The clip's length on the timeline, which is source length over speed. */
  readonly durationUs: Micros
}

/**
 * The furthest the edge may go, in source time.
 *
 * Derived by asking `trimTo` itself for an unreachable target in each
 * direction, so the bounds cannot drift from the clamps they describe. That
 * matters because the UI runtime needs these as plain numbers — a worklet
 * cannot call into `@pictor-sdk/video-core` — and two hand-written copies of a
 * clamp are two chances to disagree about where a clip ends.
 *
 * @experimental
 */
export function trimBounds(clip: VideoClip, edge: 'start' | 'end'): { lo: Micros; hi: Micros } {
  const FAR = Number.MAX_SAFE_INTEGER
  if (edge === 'start') {
    return {
      lo: trimTo(clip, 'left', -FAR).sourceIn ?? clip.sourceIn,
      hi: trimTo(clip, 'left', FAR).sourceIn ?? clip.sourceIn,
    }
  }
  return {
    lo: trimTo(clip, 'right', -FAR).sourceOut ?? clip.sourceOut,
    hi: trimTo(clip, 'right', FAR).sourceOut ?? clip.sourceOut,
  }
}

/**
 * The draft for a total translation — the one expression the handle, the clip
 * body and the live readout all reduce to.
 *
 * `translationDp` is the gesture's translation since touch-down, in the same dp
 * the published handle rects use. Physical pixels never enter: a drag of 110
 * physical pixels on a 2.625-density screen is 42 dp, and mixing the two gives a
 * plausible number that is wrong by the density.
 *
 * @experimental
 */
export function trimDraftAt(anchor: TrimAnchor, translationDp: number): TrimDraft {
  const clip = anchor.clip
  const speed = clip.speed > 0 ? clip.speed : 1
  const scale = anchor.pxPerSecond > 0 ? anchor.pxPerSecond : 1
  /*
    Screen distance to source time, in one step.

    Divided by the scale it is timeline seconds; multiplied by the speed it is
    source seconds, because a 2x clip covers twice the source in the same
    distance. Dividing by the speed again on the way out is what puts the edge
    back under the finger at every rate.
  */
  const deltaUs = Math.round((translationDp / scale) * 1_000_000 * speed)
  const bounds = trimBounds(clip, anchor.edge)
  const moved = Math.min(
    bounds.hi,
    Math.max(bounds.lo, (anchor.edge === 'start' ? clip.sourceIn : clip.sourceOut) + deltaUs),
  )
  const sourceIn = anchor.edge === 'start' ? moved : clip.sourceIn
  const sourceOut = anchor.edge === 'start' ? clip.sourceOut : moved
  return { sourceIn, sourceOut, durationUs: Math.round((sourceOut - sourceIn) / speed) }
}

/** @experimental */
export interface TrimSession {
  readonly anchor: TrimAnchor | null
  readonly draft: TrimDraft | null
  /**
   * Take the anchor. Returns `false` for a clip that is not there, so a stale
   * published handle cannot open a drag that nothing closes.
   */
  begin(clipId: string, edge: 'start' | 'end', pxPerSecond: number): boolean
  /**
   * Begin from a clip already in hand.
   *
   * The same anchor, without the store lookup — the caller prepared it when the
   * clip was selected, and touch-down is not where that work belongs.
   */
  beginWith(clip: VideoClip, edge: 'start' | 'end', pxPerSecond: number): boolean
  /** Recompute the draft. Safe every frame: it touches no store and no React. */
  move(translationDp: number): TrimDraft | null
  /** Release: one command, one history entry, or nothing if the edge never moved. */
  commit(): void
  /** Abandon. The project was never edited, so there is nothing to restore. */
  cancel(): void
}

/** @experimental */
export function createTrimSession(store: VideoStore): TrimSession {
  let anchor: TrimAnchor | null = null
  let draft: TrimDraft | null = null

  const clear = () => {
    anchor = null
    draft = null
  }

  return {
    get anchor() {
      return anchor
    },
    get draft() {
      return draft
    },

    begin(clipId, edge, pxPerSecond) {
      const clip = store.getState().project.clips.find((c) => c.id === clipId)
      if (!clip) return false
      return this.beginWith(clip, edge, pxPerSecond)
    },

    beginWith(clip, edge, pxPerSecond) {
      anchor = { clip, edge, pxPerSecond }
      draft = trimDraftAt(anchor, 0)
      return true
    },

    move(translationDp) {
      if (!anchor) return null
      draft = trimDraftAt(anchor, translationDp)
      return draft
    },

    commit() {
      const held = anchor
      const final = draft
      clear()
      if (!held || !final) return
      /*
        Committed from the draft, never by re-applying the translation.

        Re-deriving here would be a second chance to disagree with what the
        handle has been showing for the whole drag, and any disagreement lands
        as a visible jump at the exact moment the finger lifts.
      */
      if (held.edge === 'start') {
        if (final.sourceIn === held.clip.sourceIn) return
        store.dispatch({ type: 'clip/trim', id: held.clip.id, sourceIn: final.sourceIn })
        return
      }
      if (final.sourceOut === held.clip.sourceOut) return
      store.dispatch({ type: 'clip/trim', id: held.clip.id, sourceOut: final.sourceOut })
    },

    cancel() {
      // Nothing to undo: no command was ever dispatched. An interrupted drag
      // costs the project nothing, which is why there is no batch here.
      clear()
    },
  }
}

/** The live length a caller should show while dragging. @experimental */
export function trimDraftDuration(anchor: TrimAnchor | null, draft: TrimDraft | null): Micros {
  if (draft) return draft.durationUs
  return anchor ? clipDuration(anchor.clip) : 0
}
