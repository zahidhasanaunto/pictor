import { useCallback, useEffect, useRef } from 'react'
import {
  useFrameCallback,
  useSharedValue,
  type SharedValue,
} from 'react-native-reanimated'
import type { Micros } from '@pictor/video-core'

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
 * `@pictor/video-core`, where playback arithmetic otherwise lives, for one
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
  enabled?: boolean
}

/** @experimental */
export interface AnimatedPlayhead {
  /** Project time, updated every frame on the UI thread. */
  value: SharedValue<Micros>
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

  const value = useSharedValue<Micros>(0)
  const anchor = useSharedValue<PlayheadAnchor>({
    projectUs: 0,
    atMs: 0,
    rate: 1,
    playing: false,
  })
  // Mirrored on the JS side: a shared value can be read from JS, but the
  // anchor is what `read()` must compute from, and doing it from one place
  // keeps the two answers identical.
  const jsAnchor = useRef<PlayheadAnchor>({ projectUs: 0, atMs: 0, rate: 1, playing: false })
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
      const sampled = sampleRef.current()
      if (sampled === null) return
      setAnchor({ projectUs: sampled, atMs: Date.now(), rate, playing })
    }
    tick()
    if (!playing) return
    const id = setInterval(tick, pollMs)
    return () => clearInterval(id)
  }, [enabled, playing, rate, pollMs, setAnchor])

  const frame = useFrameCallback(() => {
    'worklet'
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
    read: () => advancePlayhead(jsAnchor.current, Date.now(), durationRef.current),
    set: (timeUs) => {
      const next = { projectUs: timeUs, atMs: Date.now(), rate, playing: false }
      setAnchor(next)
      value.value = advancePlayhead(next, Date.now(), durationRef.current)
    },
  }
}
