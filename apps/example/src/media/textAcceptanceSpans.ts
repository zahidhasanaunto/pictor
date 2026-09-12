/**
 * The Text acceptance document's arrangement, as plain data.
 *
 * Split from the builder so it can be asserted in Node — the builder reaches
 * `@pictor-sdk/video-text`, whose entry point loads native Skia. The arrangement is
 * the part worth pinning: an acceptance run against a document arranged
 * differently from its description reports on cases nobody exercised.
 *
 * ## Why these clips
 *
 * Three sources rather than three copies of one, and three different speeds, so
 * a seam is a real decoder boundary and the timeline duration of a clip is not
 * its source duration. Speed matters here beyond variety: `clipDuration` is
 * `sourceDuration / speed`, so a bug that confused the two would move every
 * seam and every overlay boundary with it.
 *
 * | clip  | source | speed | timeline span |
 * |-------|--------|-------|---------------|
 * | clipa | 10 s   | 1     | `[0, 10s)`    |
 * | clipb | 6 s    | 2     | `[10s, 13s)`  |
 * | prova | 10 s   | 0.5   | `[13s, 33s)`  |
 *
 * Seams at **10 s** and **13 s**; the project runs to **33 s**.
 *
 * ## Why these overlays
 *
 * Two, both non-blank, deliberately unalike in every dimension the renderer has
 * to carry through to the export — alignment, wrap width, size, colour,
 * decoration, and a transform that is neither centred nor upright nor unscaled.
 *
 * | overlay | span          | crosses  | overlaps |
 * |---------|---------------|----------|----------|
 * | `sunrise` | `[8s, 12s)` | 10 s seam | `hills` in `[11s, 12s)` |
 * | `hills`   | `[11s, 15s)`| 13 s seam | `sunrise` |
 *
 * Each crosses a *different* seam, and they overlap for one second — so
 * ordering and lane assignment are exercised, and the overlap window contains a
 * seam-free instant where both must be drawn.
 */

/** Durations measured with `ffprobe`, never assumed. */
export const ACCEPTANCE_CLIPS = [
  { key: 'clipa', uri: 'android.resource://dev.pictor.example/raw/clipa', durationUs: 10_000_000, speed: 1, hasAudio: true },
  { key: 'clipb', uri: 'android.resource://dev.pictor.example/raw/clipb', durationUs: 6_000_000, speed: 2, hasAudio: true },
  /*
    `prova`, which carries no audio track — and says so.

    This clip was briefly swapped for `provasnd`, an audio-bearing copy, because
    mixing a silent source into the playlist failed the whole export at the
    encoding stage. That was never a mixing hazard: `hasAudio` had been left
    undeclared, and `compileAudioMixProgram` reads only `hasAudio === false`, so
    the clip compiled as an audible span and the backend was asked to decode a
    track the file does not have. Declared, it compiles to silence and exports.

    The original source is back because the workaround hid the case rather than
    covering it. A document where every clip has audio cannot tell anyone
    whether a silent one still works.
  */
  { key: 'prova', uri: 'android.resource://dev.pictor.example/raw/prova', durationUs: 10_000_000, speed: 0.5, hasAudio: false },
] as const

/** Where each clip lands on the timeline, given its speed. */
export const ACCEPTANCE_SEAMS = (() => {
  const out: number[] = []
  let at = 0
  for (const c of ACCEPTANCE_CLIPS) {
    at += Math.round(c.durationUs / c.speed)
    out.push(at)
  }
  return out
})()

/** The project's end, which is also the last seam. */
export const ACCEPTANCE_END = ACCEPTANCE_SEAMS[ACCEPTANCE_SEAMS.length - 1]!

export interface AcceptanceSpan {
  key: string
  text: string
  start: number
  duration: number
  align: 'left' | 'center' | 'right'
  maxWidth: number
  fontSize: number
  color: string
  fontWeight: number
  /** Placement, deliberately not the identity. Applied by `placeOverlay`. */
  place: { x: number; y: number; scale: number; rotation: number }
  decoration: 'stroke' | 'fill-and-shadow'
}

export const ACCEPTANCE_SPANS: AcceptanceSpan[] = [
  {
    key: 'sunrise',
    text: 'Sunrise over the long bay',
    start: 8_000_000,
    duration: 4_000_000,
    align: 'left',
    maxWidth: 0.95,
    fontSize: 0.075,
    color: '#ffcc00',
    fontWeight: 700,
    // Off-centre, rotated and enlarged: a transform the export has to carry.
    place: { x: 0.42, y: 0.28, scale: 1.25, rotation: 0.12 },
    decoration: 'stroke',
  },
  {
    key: 'hills',
    text: 'and over the hills',
    start: 11_000_000,
    duration: 4_000_000,
    align: 'center',
    maxWidth: 0.6,
    fontSize: 0.055,
    /*
      Magenta, not white.

      White text was unmeasurable: the count in its region sat at 87 pixels
      against a source noise floor of the same order, so "absent" and "present
      but small" were indistinguishable. A saturated colour the footage does not
      contain makes the measurement a signal rather than a threshold argument.
    */
    color: '#ff00ff',
    fontWeight: 400,
    place: { x: 0.58, y: 0.72, scale: 0.9, rotation: -0.08 },
    decoration: 'fill-and-shadow',
  },
]
