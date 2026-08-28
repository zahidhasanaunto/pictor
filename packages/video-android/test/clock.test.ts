import { describe, expect, it } from 'vitest'
import {
  AUDIO_TIMESTAMP_STALE_NANOS,
  clockPosition,
  createClockState,
  driftAgainst,
  onAudioTimestamp,
  onPause,
  onResume,
  onSeek,
  type AudioTimestamp,
  type ClockState,
} from '../src/clock'

/**
 * The audio clock is the whole point of the Android adapter.
 *
 * `AudioTrack.getTimestamp()` reports "frame N was heard at nanoTime T" — a
 * point on a line, not a position now. Everything here is the arithmetic that
 * turns that into "where is the playhead this instant", which is what video
 * frames get selected against. It is pure, so it is tested in Node rather than
 * inferred from a device.
 */

const SAMPLE_RATE = 44_100
const NS = 1_000_000

/** Frame index for a whole number of seconds, so expectations read plainly. */
const framesAt = (seconds: number) => Math.round(seconds * SAMPLE_RATE)

const stamp = (seconds: number, atNanos: number): AudioTimestamp => ({
  framePosition: framesAt(seconds),
  nanoTime: atNanos,
})

describe('clockPosition — where the playhead is, from the audio device', () => {
  it('is zero before the first timestamp arrives', () => {
    const state = createClockState(SAMPLE_RATE)
    expect(clockPosition(state, 5_000 * NS)).toBe(0)
  })

  it('reports the timestamped position at the instant it was taken', () => {
    let state = createClockState(SAMPLE_RATE)
    state = onAudioTimestamp(state, stamp(2, 1_000 * NS))
    expect(clockPosition(state, 1_000 * NS)).toBe(2_000_000)
  })

  it('extrapolates forward from the timestamp using wall time', () => {
    // The device reports rarely; between reports the clock must still advance,
    // or video would freeze between updates and lurch on each one.
    let state = createClockState(SAMPLE_RATE)
    state = onAudioTimestamp(state, stamp(2, 1_000 * NS))
    expect(clockPosition(state, 1_100 * NS)).toBe(2_100_000)
    expect(clockPosition(state, 1_250 * NS)).toBe(2_250_000)
  })

  it('follows the device when it disagrees with extrapolation', () => {
    // This is what "audio is authoritative" means in practice: the audio
    // device's own account of what has been heard wins over our estimate.
    let state = createClockState(SAMPLE_RATE)
    state = onAudioTimestamp(state, stamp(2, 1_000 * NS))
    expect(clockPosition(state, 1_500 * NS)).toBe(2_500_000)
    // The device says only 2.4s was actually heard by then — it underran.
    state = onAudioTimestamp(state, stamp(2.4, 1_500 * NS))
    expect(clockPosition(state, 1_500 * NS)).toBe(2_400_000)
    // …and keeps extrapolating from the corrected anchor, not the old one.
    expect(clockPosition(state, 1_600 * NS)).toBe(2_500_000)
  })

  it('scales extrapolation by the playback rate', () => {
    let state = createClockState(SAMPLE_RATE)
    state = onAudioTimestamp(state, stamp(2, 1_000 * NS), 2)
    expect(clockPosition(state, 1_100 * NS)).toBe(2_200_000)
  })

  it('steps back when the device says playback actually fell behind', () => {
    // Pinned exactly, not as a range. An earlier draft clamped this to a
    // high-water mark so the playhead could never retreat — which reads like
    // protection but contradicts the authority the adapter exists to give
    // audio, and hides an underrun the drift metric should see. It was also
    // algebraically a no-op, and this assertion was too loose to catch that.
    let state = createClockState(SAMPLE_RATE)
    state = onAudioTimestamp(state, stamp(2, 1_000 * NS))
    expect(clockPosition(state, 1_400 * NS)).toBe(2_400_000)
    state = onAudioTimestamp(state, stamp(1.9, 1_400 * NS))
    expect(clockPosition(state, 1_400 * NS)).toBe(1_900_000)
  })

  it('stops extrapolating once a timestamp is too old to trust', () => {
    // If the device stops reporting, extrapolating indefinitely invents a
    // position nothing is playing at. Hold instead, and say so.
    let state = createClockState(SAMPLE_RATE)
    state = onAudioTimestamp(state, stamp(2, 1_000 * NS))
    const far = 1_000 * NS + AUDIO_TIMESTAMP_STALE_NANOS + 50 * NS
    expect(clockPosition(state, far)).toBe(2_000_000 + AUDIO_TIMESTAMP_STALE_NANOS / 1_000)
  })
})

describe('pause, resume and seek', () => {
  it('holds position while paused, however long wall time runs on', () => {
    let state = createClockState(SAMPLE_RATE)
    state = onAudioTimestamp(state, stamp(2, 1_000 * NS))
    state = onPause(state, 1_200 * NS)
    expect(clockPosition(state, 1_200 * NS)).toBe(2_200_000)
    expect(clockPosition(state, 9_000 * NS)).toBe(2_200_000)
  })

  it('resumes from where it paused, not from where wall time reached', () => {
    let state = createClockState(SAMPLE_RATE)
    state = onAudioTimestamp(state, stamp(2, 1_000 * NS))
    state = onPause(state, 1_200 * NS)
    state = onResume(state, 9_000 * NS)
    expect(clockPosition(state, 9_000 * NS)).toBe(2_200_000)
    expect(clockPosition(state, 9_100 * NS)).toBe(2_300_000)
  })

  it('jumps to the seek target and holds it until audio confirms', () => {
    // After a seek the old timestamps describe a position that no longer
    // exists. Trusting them would show the pre-seek moment for a beat.
    let state = createClockState(SAMPLE_RATE)
    state = onAudioTimestamp(state, stamp(2, 1_000 * NS))
    state = onSeek(state, 8_000_000, 1_200 * NS)
    expect(clockPosition(state, 1_200 * NS)).toBe(8_000_000)
    expect(clockPosition(state, 1_400 * NS)).toBe(8_200_000)
  })

  it('ignores an audio timestamp from before the seek', () => {
    let state = createClockState(SAMPLE_RATE)
    state = onSeek(state, 8_000_000, 1_200 * NS)
    state = onAudioTimestamp(state, stamp(2, 1_100 * NS))
    expect(clockPosition(state, 1_200 * NS)).toBe(8_000_000)
  })

  it('accepts the first timestamp issued after the seek', () => {
    let state = createClockState(SAMPLE_RATE)
    state = onSeek(state, 8_000_000, 1_200 * NS)
    state = onAudioTimestamp(state, stamp(8.05, 1_300 * NS))
    expect(clockPosition(state, 1_300 * NS)).toBe(8_050_000)
  })

  it('seeking backwards is allowed to move the playhead backwards', () => {
    // A seek is the user moving the playhead; nothing should resist it.
    let state = createClockState(SAMPLE_RATE)
    state = onAudioTimestamp(state, stamp(8, 1_000 * NS))
    state = onSeek(state, 1_000_000, 1_100 * NS)
    expect(clockPosition(state, 1_100 * NS)).toBe(1_000_000)
  })
})

describe('driftAgainst — the number the five-minute gate reports', () => {
  it('is zero when the frame shown matches the audio position', () => {
    expect(driftAgainst(2_000_000, 2_000_000)).toBe(0)
  })

  it('is positive when video runs ahead of audio', () => {
    expect(driftAgainst(2_040_000, 2_000_000)).toBe(40_000)
  })

  it('is negative when video lags audio', () => {
    expect(driftAgainst(1_950_000, 2_000_000)).toBe(-50_000)
  })
})

describe('the state is a value, so a stale copy cannot be mistaken for live', () => {
  it('never mutates what it is given', () => {
    const state = createClockState(SAMPLE_RATE)
    const next = onAudioTimestamp(state, stamp(1, NS))
    expect(next).not.toBe(state)
    expect(clockPosition(state, NS)).toBe(0)
  })

  it('rejects a nonsense sample rate rather than dividing by it', () => {
    for (const rate of [0, -44_100, Number.NaN]) {
      const state: ClockState = createClockState(rate)
      const next = onAudioTimestamp(state, stamp(1, NS))
      expect(Number.isFinite(clockPosition(next, NS))).toBe(true)
      expect(clockPosition(next, NS)).toBe(0)
    }
  })
})
