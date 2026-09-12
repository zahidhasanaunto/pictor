/**
 * The fixture's arrangement, as plain data.
 *
 * Split from the builder so it can be asserted in Node. The builder imports
 * `@pictor-sdk/video-text` for `createTextOverlay`, and that package's entry point
 * carries the renderer, which loads native Skia at import time — unreachable
 * from a test runner. The arrangement is the part worth pinning: a gate run
 * against a document arranged differently from its description would report on
 * cases nobody checked.
 */

export const FIXTURE_CLIPS = [
  // The same two files and the same measured durations the editor's own
  // fixtures button uses. A duration guessed here would put the seam somewhere
  // the media is not, and every seam gate would measure the mistake.
  { uri: 'android.resource://dev.pictor.example/raw/clipa', durationUs: 10_000_000 },
  { uri: 'android.resource://dev.pictor.example/raw/clipb', durationUs: 6_000_000 },
  // A third clip, so there are *two* seams. With two clips the "crosses
  // multiple seams" case cannot exist at all, and reporting it covered from a
  // single-seam fixture would be reporting on a case nobody ran.
  { uri: 'android.resource://dev.pictor.example/raw/provb', durationUs: 6_000_000 },
]

export const SPANS: Array<{ id: string; text: string; start: number; duration: number }> = [
  { id: 'first', text: 'Opening', start: 0, duration: 2_000_000 },
  { id: 'mid-a', text: 'Middle A', start: 3_000_000, duration: 3_000_000 },
  { id: 'mid-b', text: 'Middle B', start: 5_000_000, duration: 3_000_000 },
  { id: 'seam', text: 'Across seam', start: 9_000_000, duration: 2_000_000 },
  // Strictly across both seams: starts before 10 s, ends after 16 s.
  { id: 'multiseam', text: 'Across two seams', start: 9_500_000, duration: 7_500_000 },
  { id: 'adjacent', text: 'Adjacent', start: 11_000_000, duration: 1_000_000 },
  { id: 'last', text: 'Closing', start: 20_000_000, duration: 2_000_000 },
]

