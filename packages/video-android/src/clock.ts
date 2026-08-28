/**
 * The audio-mastered clock.
 *
 * `AudioTrack.getTimestamp()` reports a *point*: "frame N had been played by
 * nanoTime T". It does not report a position, and it updates far less often
 * than a video frame is due. So the playhead is that point extrapolated with
 * wall time, corrected every time the device speaks again.
 *
 * That correction is the entire meaning of "audio is the authoritative clock".
 * A wall-clock master accumulates error forever, because nothing ever tells it
 * it is wrong; this one is told, several times a second, by the device actually
 * making the sound.
 *
 * Pure and immutable, so it is tested in plain Node rather than inferred from a
 * device, and so a stale copy can never be mistaken for the live one.
 *
 * @experimental
 */

/** What `AudioTrack.getTimestamp()` gives us, unchanged. */
export interface AudioTimestamp {
  /** Frames played since the track was started or flushed. */
  framePosition: number
  /** `System.nanoTime()` at which that frame reached the output. */
  nanoTime: number
}

export interface ClockState {
  readonly sampleRate: number
  /** The last trusted device report, or null before the first one. */
  readonly anchor: { positionUs: number; nanoTime: number } | null
  readonly rate: number
  readonly paused: boolean
  /** Where the playhead sat when it was paused. */
  readonly pausedAtUs: number
  /**
   * Reports taken before this instant describe a moment the user has left.
   *
   * A seek does not take effect in the audio device immediately, so timestamps
   * already in flight would drag the playhead back to the pre-seek position for
   * a beat — visible as the old frame flashing after a scrub.
   */
  readonly ignoreBeforeNanos: number
}

/**
 * How long a device report stays usable.
 *
 * Beyond this, extrapolation is inventing a position nothing is playing at —
 * the track has probably underrun or been routed elsewhere. Holding is honest;
 * running on is not.
 */
export const AUDIO_TIMESTAMP_STALE_NANOS = 500_000_000

const NANOS_PER_MICRO = 1_000
const MICROS_PER_SECOND = 1_000_000

const usableRate = (rate: number) =>
  Number.isFinite(rate) && rate > 0 ? rate : 0

export function createClockState(sampleRate: number): ClockState {
  return {
    sampleRate: usableRate(sampleRate),
    anchor: null,
    rate: 1,
    paused: false,
    pausedAtUs: 0,
    ignoreBeforeNanos: 0,
  }
}

/** Frames → microseconds, or 0 when the track never reported a usable rate. */
function framesToMicros(state: ClockState, frames: number): number {
  if (state.sampleRate <= 0 || !Number.isFinite(frames)) return 0
  return Math.round((frames / state.sampleRate) * MICROS_PER_SECOND)
}

/**
 * Take a report from the audio device.
 *
 * `rate` is passed here rather than stored separately because extrapolation
 * from this anchor must use the rate in force *at* the anchor.
 */
export function onAudioTimestamp(
  state: ClockState,
  timestamp: AudioTimestamp,
  rate = state.rate,
): ClockState {
  // A report from before the last seek describes the position we left.
  if (timestamp.nanoTime < state.ignoreBeforeNanos) return state
  const positionUs = framesToMicros(state, timestamp.framePosition)
  return {
    ...state,
    rate: Number.isFinite(rate) && rate > 0 ? rate : state.rate,
    // The device's account replaces ours **including downwards**. That is what
    // "authoritative" means, and it is a deliberate choice: an earlier draft
    // clamped the result to a high-water mark so the playhead could never step
    // back, which is wrong twice over. It contradicts the authority this whole
    // adapter exists to establish, and it hides a real underrun rather than
    // letting the drift metric see it. A backwards step of a few milliseconds
    // re-selects the frame already on screen, which costs nothing.
    anchor: { positionUs, nanoTime: timestamp.nanoTime },
  }
}

/** Where the playhead is at `nowNanos`. */
export function clockPosition(state: ClockState, nowNanos: number): number {
  if (state.paused) return state.pausedAtUs
  if (!state.anchor) return 0
  const elapsedNanos = Math.max(0, nowNanos - state.anchor.nanoTime)
  const usable = Math.min(elapsedNanos, AUDIO_TIMESTAMP_STALE_NANOS)
  return state.anchor.positionUs + Math.round((usable / NANOS_PER_MICRO) * state.rate)
}

export function onPause(state: ClockState, nowNanos: number): ClockState {
  if (state.paused) return state
  return { ...state, paused: true, pausedAtUs: clockPosition(state, nowNanos) }
}

/**
 * Resume from where it paused.
 *
 * The anchor is re-based to now, otherwise the wall time that passed while
 * paused would be counted as playback the instant it resumed.
 */
export function onResume(state: ClockState, nowNanos: number): ClockState {
  if (!state.paused) return state
  return {
    ...state,
    paused: false,
    anchor: { positionUs: state.pausedAtUs, nanoTime: nowNanos },
  }
}

/**
 * Jump to `targetUs`, and distrust every report already in flight.
 *
 * The playhead reads as the target immediately: the caller asked for it, and
 * the UI must not lag the request while the audio device catches up.
 */
export function onSeek(state: ClockState, targetUs: number, nowNanos: number): ClockState {
  const target = Number.isFinite(targetUs) ? Math.max(0, Math.round(targetUs)) : 0
  return {
    ...state,
    anchor: { positionUs: target, nanoTime: nowNanos },
    ignoreBeforeNanos: nowNanos,
    pausedAtUs: target,
  }
}

/** Set the playback rate, re-anchoring so past time is not rescaled. */
export function onRate(state: ClockState, rate: number, nowNanos: number): ClockState {
  if (!Number.isFinite(rate) || rate <= 0 || rate === state.rate) return state
  const positionUs = clockPosition(state, nowNanos)
  return { ...state, rate, anchor: { positionUs, nanoTime: nowNanos } }
}

/**
 * How far the picture is from the sound, in microseconds.
 *
 * Positive means video is ahead. This is the number the five-minute gate
 * reports, and the reason it exists as a function rather than a subtraction at
 * the call site: it is the metric, so it gets a name and a sign convention.
 */
export function driftAgainst(shownFramePtsUs: number, audioPositionUs: number): number {
  return shownFramePtsUs - audioPositionUs
}
