import { clipDuration, createVideoClip, type VideoClip } from '@pictor-sdk/video-core'
import { describe, expect, it } from 'vitest'
import { IDLE_TRIM, badgeText, type TrimVisual } from '../src/trimVisual'

/**
 * The duration badge, which showed the wrong number for a measured reason.
 *
 * The old rule returned an empty props object when no draft was active, and an
 * empty props object updates nothing — so a `TextInput` that had been driven to
 * a drafted length kept it. On a Pixel 7 the clamped minimum draft put
 * `0:00.001` on the badge and clearing the draft left it there, while every
 * number the presentation was handed said `0:10.000`.
 *
 * These tests are about the branch that was missing, so most of them are about
 * *not* drafting.
 */

const MEDIA_US = 10_000_000

const clip = (id: string, over: Partial<VideoClip> = {}): VideoClip =>
  createVideoClip(
    'video',
    { kind: 'uri', uri: `file:///${id}.mp4` },
    { duration: MEDIA_US, size: { width: 1080, height: 1920 }, fps: 30 },
    { id, sourceIn: 0, sourceOut: 10_000_000, ...over },
  )

const drafting = (clipId: string, durationUs: number, over: Partial<TrimVisual> = {}): TrimVisual => ({
  active: true,
  clipId,
  index: 0,
  edge: 'end',
  deltaPx: -400,
  durationUs,
  sourceInUs: 0,
  ...over,
})

describe('what the duration badge reads', () => {
  const a = clip('a')

  it('shows the committed duration when nothing is drafted', () => {
    expect(badgeText(null, 'a', clipDuration(a))).toBe('0:10.000')
    expect(badgeText(IDLE_TRIM, 'a', clipDuration(a))).toBe('0:10.000')
  })

  it('shows the exact drafted duration while a draft is active', () => {
    expect(badgeText(drafting('a', 6_000_000), 'a', clipDuration(a))).toBe('0:06.000')
  })

  it('returns to the committed duration the moment the draft is cleared', () => {
    // The measured failure, as one assertion: this used to keep reading
    // 0:00.001 because the rule returned nothing rather than the fallback.
    const clamped = drafting('a', 1_000)
    expect(badgeText(clamped, 'a', clipDuration(a))).toBe('0:00.001')
    expect(badgeText({ ...clamped, active: false }, 'a', clipDuration(a))).toBe('0:10.000')
    expect(badgeText(IDLE_TRIM, 'a', clipDuration(a))).toBe('0:10.000')
  })

  it('shows the committed duration for the minimum and the source clamp alike', () => {
    for (const durationUs of [1_000, 10_000_000]) {
      const draft = drafting('a', durationUs)
      expect(badgeText({ ...draft, active: false }, 'a', clipDuration(a))).toBe('0:10.000')
    }
  })

  it('reads the anchor again after a reversal back to zero delta', () => {
    // A drag that goes out and comes back is still a draft, and its length is
    // the anchor's — the badge must not remember the excursion.
    const there = drafting('a', 4_000_000)
    const back = { ...there, deltaPx: 0, durationUs: clipDuration(a) }
    expect(badgeText(there, 'a', clipDuration(a))).toBe('0:04.000')
    expect(badgeText(back, 'a', clipDuration(a))).toBe('0:10.000')
  })

  it('follows a newly committed duration without any draft involved', () => {
    // Commit, undo and redo are all the same case: the committed number changed
    // and the badge is passed the new one.
    const trimmed = clip('a', { sourceOut: 3_500_000 })
    expect(badgeText(IDLE_TRIM, 'a', clipDuration(trimmed))).toBe('0:03.500')
    expect(badgeText(IDLE_TRIM, 'a', clipDuration(a))).toBe('0:10.000')
  })

  it('never lets one clip show another clip’s drafted length', () => {
    /*
      A draft names the clip it belongs to. Every other clip reads its own
      committed duration, which is what stops a selection change from carrying
      the previous clip's number across.
    */
    const b = clip('b', { sourceOut: 6_000_000 })
    const draft = drafting('a', 1_000)
    expect(badgeText(draft, 'b', clipDuration(b))).toBe('0:06.000')
    expect(badgeText({ ...draft, active: false }, 'a', clipDuration(b))).toBe('0:06.000')
  })

  it('spells drafted and committed durations the same way', () => {
    // One formatter for both branches: a badge that said 0:6.0 while drafting
    // and 0:06.000 committed would be a difference nobody meant.
    const same = 6_000_000
    expect(badgeText(drafting('a', same), 'a', 0)).toBe(badgeText(null, 'a', same))
  })

  it('is a pure function of the draft, the clip and the committed length', () => {
    // No closure to go stale: the committed value is an argument, so a commit
    // that changes it changes the answer on the very next evaluation.
    const committed = [10_000_000, 3_500_000, 1_000]
    expect(committed.map((us) => badgeText(IDLE_TRIM, 'a', us)))
      .toEqual(['0:10.000', '0:03.500', '0:00.001'])
  })
})
