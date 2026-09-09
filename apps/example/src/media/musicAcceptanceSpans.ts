/**
 * The Music acceptance document's arrangement, as plain data.
 *
 * Split from the builder so it can be asserted in Node, exactly as
 * `textAcceptanceSpans.ts` is: an acceptance run against a document arranged
 * differently from its description reports on cases nobody exercised.
 *
 * ## Why these clips
 *
 * One audible, one silent, one at a speed that is neither 1 nor a whole number
 * — the three cases the audio path has to keep straight at once. `prova` has no
 * audio track and says so, so the mix must carry it as silence that still
 * occupies its span; `clipb` runs at 2×, so its timeline length is not its
 * source length.
 *
 * | clip  | source | audio | speed | timeline span |
 * |-------|--------|-------|-------|---------------|
 * | clipa | 10 s   | yes   | 1     | `[0, 10s)`    |
 * | clipb | 6 s    | yes   | 2     | `[10s, 13s)`  |
 * | prova | 10 s   | none  | 0.5   | `[13s, 33s)`  |
 *
 * Seams at **10 s** and **13 s**; the project runs to **33 s**.
 *
 * ## Why these sounds
 *
 * `bed` spans both seams, at a volume that is not 1 and with both fades set, so
 * a seam that reset gain or restarted a ramp would be audible and measurable.
 * `accent` overlaps it for six seconds, which is what makes summation and
 * saturation observable at all — one sound can never demonstrate either.
 *
 * | sound  | source  | span         | volume | fades      |
 * |--------|---------|--------------|--------|------------|
 * | `bed`    | music_a | `[0, 30s)`   | 60%    | 1 s / 2 s  |
 * | `accent` | music_b | `[8s, 14s)`  | 80%    | 0.5 s each |
 *
 * The overlap is `[8s, 14s)` and it contains the 10 s seam, so the frame where
 * both sound at once is also a frame where the picture changes decoder.
 */

/** Durations measured with `ffprobe`, never assumed. */
export const MUSIC_CLIPS = [
  { key: 'clipa', uri: 'android.resource://dev.pictor.example/raw/clipa', durationUs: 10_000_000, speed: 1, hasAudio: true },
  { key: 'clipb', uri: 'android.resource://dev.pictor.example/raw/clipb', durationUs: 6_000_000, speed: 2, hasAudio: true },
  /*
    `prova` carries no audio track, and the document says so.

    An undeclared `hasAudio` reads as "audible" to the mix compiler, which once
    failed a whole export at the encoding stage with nothing on screen to
    explain it. Declared, this clip compiles to silence that still occupies its
    span — which is the case the music has to play across without drifting.
  */
  { key: 'prova', uri: 'android.resource://dev.pictor.example/raw/prova', durationUs: 10_000_000, speed: 0.5, hasAudio: false },
] as const

/** Where each clip lands, given its speed. */
export const MUSIC_SEAMS = (() => {
  const out: number[] = []
  let at = 0
  for (const c of MUSIC_CLIPS) {
    at += Math.round(c.durationUs / c.speed)
    out.push(at)
  }
  return out
})()

/** The project's end, which is also the last seam. */
export const MUSIC_END = MUSIC_SEAMS[MUSIC_SEAMS.length - 1]!

export interface MusicSpan {
  key: string
  uri: string
  /** The source's own length, from `ffprobe`. */
  sourceDurationUs: number
  start: number
  sourceIn: number
  sourceOut: number
  gain: number
  fadeIn: number
  fadeOut: number
}

export const MUSIC_SPANS: MusicSpan[] = [
  {
    key: 'bed',
    uri: 'android.resource://dev.pictor.example/raw/music_a',
    sourceDurationUs: 30_000_000,
    start: 0,
    sourceIn: 0,
    sourceOut: 30_000_000,
    // Not 1, so a stage that dropped the gain would be measurable rather than
    // merely different.
    gain: 0.6,
    fadeIn: 1_000_000,
    fadeOut: 2_000_000,
  },
  {
    key: 'accent',
    uri: 'android.resource://dev.pictor.example/raw/music_b',
    sourceDurationUs: 20_036_000,
    start: 8_000_000,
    sourceIn: 0,
    sourceOut: 6_000_000,
    gain: 0.8,
    fadeIn: 500_000,
    fadeOut: 500_000,
  },
]

/** Where both sounds are audible at once. */
export const MUSIC_OVERLAP = { fromUs: 8_000_000, toUs: 14_000_000 }
