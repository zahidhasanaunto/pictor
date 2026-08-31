import { describe, expect, it } from 'vitest'
import { END_EPSILON_US, PLAYBACK_STATE, playIntent } from '../src/playbackRate'

/**
 * Pressing Play at the end must replay, not do nothing.
 *
 * A finished player sits on the last frame and reports `ended`; telling it to
 * play again has nothing to play from there. The transport then appears broken
 * at exactly the moment someone wants to watch their edit back, which is most
 * of the times they will press Play at all.
 */

const TEN_SECONDS = 10_000_000

describe('at the end', () => {
  it('seeks to zero first when the player says it ended', () => {
    expect(
      playIntent({ positionUs: TEN_SECONDS, durationUs: TEN_SECONDS, ended: true }),
    ).toEqual({ seekToUs: 0, play: true, reason: 'replay' })
  })

  it('seeks to zero first on Media3 ENDED, whatever the position says', () => {
    // The two signals disagree in practice: a player that ended after a seek can
    // still report a stale position. Either one meaning "the end" is enough.
    expect(
      playIntent({
        positionUs: 0,
        durationUs: TEN_SECONDS,
        playbackState: PLAYBACK_STATE.ended,
      }),
    ).toEqual({ seekToUs: 0, play: true, reason: 'replay' })
  })

  it('replays from a position parked on the final frame without an ended flag', () => {
    // A paused player on the last frame is not `ended`, and Play there must
    // still replay: there is nothing after it either way.
    expect(
      playIntent({
        positionUs: TEN_SECONDS - 1,
        durationUs: TEN_SECONDS,
        playbackState: PLAYBACK_STATE.ready,
      }).reason,
    ).toBe('replay')
  })
})

describe('near the end', () => {
  it('treats one frame short of the end as the end', () => {
    // A player stops on the last *frame*, not the last microsecond. Requiring
    // exactness would leave Play doing nothing right where it is most used.
    expect(
      playIntent({
        positionUs: TEN_SECONDS - END_EPSILON_US,
        durationUs: TEN_SECONDS,
      }).reason,
    ).toBe('replay')
  })

  it('resumes from just outside the window', () => {
    expect(
      playIntent({
        positionUs: TEN_SECONDS - END_EPSILON_US - 1,
        durationUs: TEN_SECONDS,
      }),
    ).toEqual({ seekToUs: null, play: true, reason: 'resume' })
  })

  it('is narrow enough not to swallow a deliberate pause near the end', () => {
    // 83 ms. Someone who paused a fifth of a second before the end pressed Play
    // to continue, not to start over.
    expect(playIntent({ positionUs: 9_800_000, durationUs: TEN_SECONDS }).reason).toBe('resume')
  })
})

describe('anywhere else', () => {
  it('resumes from a pause in the middle', () => {
    expect(playIntent({ positionUs: 4_000_000, durationUs: TEN_SECONDS })).toEqual({
      seekToUs: null,
      play: true,
      reason: 'resume',
    })
  })

  it('resumes from the very start without a pointless seek', () => {
    // Seeking to zero when already at zero would restart buffering for nothing.
    expect(playIntent({ positionUs: 0, durationUs: TEN_SECONDS }).seekToUs).toBeNull()
  })

  it('resumes while buffering rather than jumping to the start', () => {
    expect(
      playIntent({
        positionUs: 3_000_000,
        durationUs: TEN_SECONDS,
        playbackState: PLAYBACK_STATE.buffering,
      }),
    ).toEqual({ seekToUs: null, play: true, reason: 'resume' })
  })

  it('replays even while buffering, if the position is at the end', () => {
    expect(
      playIntent({
        positionUs: TEN_SECONDS,
        durationUs: TEN_SECONDS,
        playbackState: PLAYBACK_STATE.buffering,
      }).reason,
    ).toBe('replay')
  })
})

describe('an empty timeline', () => {
  it('plays nothing rather than seeking into a project with no clips', () => {
    expect(playIntent({ positionUs: 0, durationUs: 0 })).toEqual({
      seekToUs: null,
      play: false,
      reason: 'empty',
    })
  })

  it('refuses a negative or nonsense duration too', () => {
    expect(playIntent({ positionUs: 0, durationUs: -1 }).play).toBe(false)
    expect(playIntent({ positionUs: 0, durationUs: Number.NaN }).play).toBe(false)
  })
})

describe('replay after the final clip', () => {
  it('is the same decision whether one clip or several produced the end', () => {
    // The playhead is in project time, so a three-clip timeline that has ended
    // is indistinguishable here from a one-clip timeline that has — which is
    // the point of mapping to project time before asking.
    const oneClip = playIntent({ positionUs: 4_000_000, durationUs: 4_000_000 })
    const threeClips = playIntent({ positionUs: 30_000_000, durationUs: 30_000_000 })
    expect(oneClip.reason).toBe(threeClips.reason)
    expect(threeClips.seekToUs).toBe(0)
  })
})
