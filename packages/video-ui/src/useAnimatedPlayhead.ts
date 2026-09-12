import { useCallback, useEffect, useRef } from 'react'
import {
  useFrameCallback,
  useSharedValue,
  type SharedValue,
} from 'react-native-reanimated'
import type { Micros } from '@pictor-sdk/video-core'

/**
 * The playhead as a UI-thread value, advanced between measured samples.
 *
 * A player's position can only be *read*, and reading it is a JSI call from the
 * JS thread — so it happens a few times a second, not sixty. Feeding those
 * samples into React state renders the whole editor ten times a second while
 * nothing structural has changed, and feeding them straight into a shared value
 * makes the playhead advance in visible ten-hertz steps. Neither is what the
 * reference does.
 *
 * So the samples become an **anchor** — a position, the moment it was read, and
 * the rate in force — and the UI thread advances from it every frame. Each new
 * sample replaces the anchor, so the value is corrected against the player
 * roughly ten times a second and never accumulates error.
 *
 * ## One writer at a time
 *
 * A gesture also writes the playhead, and two writers to one value means the
 * faster one wins. The frame callback runs every frame; a scrub's worklet runs
 * on touch samples — so the clock overwrote every scrub update from its stale
 * anchor before the next paint, and the track barely moved and snapped back on
 * release. `held` is the ownership flag: while it is set the clock yields
 * entirely and whoever set it owns the value, and {@link AnimatedPlayhead.set}
 * hands ownership back by re-anchoring to the committed time.
 *
 * The sampler yields too. **The player owns the playhead while playing; the
 * editor owns it while paused.** Re-anchoring from a paused player would undo a
 * scrub or a trim the moment the position was next read — the player is still
 * reporting where it was before the seek landed.
 *
 * ## What this is not
 *
 * It is not a second clock, and it does not run ahead. {@link advancePlayhead}
 * refuses to advance further than {@link MAX_AHEAD_MS} past its anchor, so a
 * stalled JS thread freezes the playhead rather than letting it sail on past a
 * player that stopped. The picture is never involved: frames are presented by
 * the external texture at their own presentation times, and this value only
 * decides where a line is drawn.
 *
 * The arithmetic is exported from this module rather than from
 * `@pictor-sdk/video-core`, where playback arithmetic otherwise lives, for one
 * mechanical reason: a `'worklet'` function called across a package boundary is
 * not linked at the call site and fails at runtime. It is tested directly, from
 * the same module the worklet uses, so there is still only one implementation.
 *
 * @experimental
 */

/**
 * How far past its anchor the playhead may advance, in milliseconds.
 *
 * A little over one sample interval at the default 100 ms poll: enough to cover
 * a late sample, not enough to invent a second of playback that never happened.
 *
 * @experimental
 */
export const MAX_AHEAD_MS = 150

/** A measured position and the conditions it was measured under. @experimental */
export interface PlayheadAnchor {
  /** Project time at the moment of the sample. */
  projectUs: Micros
  /** The clock reading when it was sampled, in milliseconds. */
  atMs: number
  /** Effective rate in force: clip speed times preview rate. */
  rate: number
  /** Whether the player was advancing. A paused anchor never advances. */
  playing: boolean
}

/**
 * Where the playhead is now, given an anchor and the current time.
 *
 * Clamped to `durationUs` and to {@link MAX_AHEAD_MS} of advance. Marked
 * `'worklet'` so the frame callback in this module can call it.
 *
 * @experimental
 */
export function advancePlayhead(
  anchor: PlayheadAnchor,
  nowMs: number,
  durationUs: Micros,
): Micros {
  'worklet'
  // Self-contained, and it has to stay that way. This is called from both
  // runtimes — the frame callback below runs it on the UI thread, `read()` runs
  // it on the JS thread — and a `'worklet'` function that calls another one is
  // undefined on the JS side: the clamp used to be a helper here, and it threw
  // "undefined is not a function" the moment React asked where the playhead was.
  let timeUs = anchor.projectUs
  if (anchor.playing) {
    const rate = anchor.rate > 0 ? anchor.rate : 1
    const elapsedMs = Math.min(MAX_AHEAD_MS, Math.max(0, nowMs - anchor.atMs))
    timeUs += Math.round(elapsedMs * 1000 * rate)
  }
  if (!(timeUs > 0)) return 0
  return timeUs > durationUs ? durationUs : timeUs
}

/** @experimental */
export interface AnimatedPlayheadOptions {
  /**
   * Read the player's project time, or `null` when it has none.
   *
   * Called on the JS thread at `pollMs`. An adapter's own mapping — never the
   * host's — so the anchor is in the same coordinates the timeline draws in.
   */
  sample: () => Micros | null
  /** Whether the player is advancing. */
  playing: boolean
  /** Effective rate: clip speed times preview rate, already composed. */
  rate?: number
  /** Timeline length, to clamp against. */
  durationUs: Micros
  /** How often to re-anchor, in milliseconds. */
  pollMs?: number
  /**
   * Where the playhead already is, at mount.
   *
   * Without it a remounted editor starts its clock at zero and immediately
   * reports zero to whoever is listening — so a store that correctly survived
   * the remount is overwritten by a clock that did not. The document was right
   * and the position was lost, which reads as the store failing.
   *
   * The store's playhead is the truth at mount; this hook is the truth from
   * then on.
   */
  initialUs?: Micros
  enabled?: boolean
}

/** @experimental */
export interface AnimatedPlayhead {
  /** Project time, updated every frame on the UI thread. */
  value: SharedValue<Micros>
  /**
   * While true, this hook writes nothing: something else owns the playhead.
   *
   * A `SharedValue` rather than a function so a gesture worklet can claim
   * ownership on the UI thread, in the same frame it starts writing, without a
   * round trip to JS that the next frame callback would win.
   */
  held: SharedValue<boolean>
  /**
   * The current time, on the JS thread.
   *
   * For the moments React genuinely needs the number — committing the position
   * to the store when playback stops, or when a gesture starts from wherever
   * the playhead had got to.
   */
  read(): Micros
  /** Put the playhead somewhere, without waiting for the next sample. */
  set(timeUs: Micros): void
}

/** @experimental */
export function useAnimatedPlayhead(options: AnimatedPlayheadOptions): AnimatedPlayhead {
  const { playing, durationUs, enabled = true } = options
  const pollMs = options.pollMs ?? 100
  const rate = options.rate ?? 1

  const initialUs = options.initialUs ?? 0
  const value = useSharedValue<Micros>(initialUs)
  const held = useSharedValue(false)
  const anchor = useSharedValue<PlayheadAnchor>({
    projectUs: initialUs,
    atMs: 0,
    rate: 1,
    playing: false,
  })
  // Mirrored on the JS side: a shared value can be read from JS, but the
  // anchor is what `read()` must compute from, and doing it from one place
  // keeps the two answers identical.
  const jsAnchor = useRef<PlayheadAnchor>({
    projectUs: initialUs,
    atMs: 0,
    rate: 1,
    playing: false,
  })
  const durationRef = useRef(durationUs)
  durationRef.current = durationUs
  // Also a shared value, because the frame callback's closure is captured once
  // and never re-created: reading `durationUs` from it directly would clamp
  // every frame against whatever the timeline's length was on first render,
  // which is zero before any clip is added.
  const duration = useSharedValue(durationUs)
  duration.value = durationUs

  const sampleRef = useRef(options.sample)
  sampleRef.current = options.sample

  const setAnchor = useCallback(
    (next: PlayheadAnchor) => {
      jsAnchor.current = next
      anchor.value = next
    },
    [anchor],
  )

  useEffect(() => {
    if (!enabled) return
    const tick = () => {
      // Held means a gesture owns the playhead. Sampling the player then would
      // re-anchor to where playback was before the seek landed, and the next
      // frame would drag the line back to it.
      if (held.value) return
      const sampled = sampleRef.current()
      if (sampled === null) return
      setAnchor({ projectUs: sampled, atMs: Date.now(), rate, playing })
    }
    // While paused the editor owns the position: a scrub, a trim commit or a
    // replay-from-end put it there deliberately, and the player is not the
    // authority on any of them.
    if (!playing) return
    tick()
    const id = setInterval(tick, pollMs)
    return () => clearInterval(id)
  }, [enabled, playing, rate, pollMs, setAnchor, held])

  const frame = useFrameCallback(() => {
    'worklet'
    if (held.value) return
    value.value = advancePlayhead(anchor.value, Date.now(), duration.value)
  }, false)

  // Running only while there is something to advance. A frame callback that
  // writes the same number sixty times a second is work the editor does not owe
  // anyone.
  useEffect(() => {
    frame.setActive(enabled)
    return () => frame.setActive(false)
  }, [frame, enabled])

  return {
    value,
    held,
    read: () => {
      // While held, the shared value *is* the truth — a gesture is writing it
      // every frame and the anchor is deliberately stale.
      if (held.value) return value.value
      return advancePlayhead(jsAnchor.current, Date.now(), durationRef.current)
    },
    set: (timeUs) => {
      const next = { projectUs: timeUs, atMs: Date.now(), rate, playing: false }
      setAnchor(next)
      const resolved = advancePlayhead(next, Date.now(), durationRef.current)
      value.value = resolved
      // Ownership returns here, and only after the value agrees with the anchor.
      // Clearing it first would let one frame render from the old anchor.
      held.value = false
    },
  }
}
