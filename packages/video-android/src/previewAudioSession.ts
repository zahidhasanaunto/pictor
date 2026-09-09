import { compileAudioMixProgram, type VideoProject } from '@pictor/video-core'

/**
 * Deciding what a preview should be doing about audio.
 *
 * Pure, and separate from the hook that acts on it, because every rule worth
 * getting right here is a rule about state rather than about React: whether a
 * project needs a mix at all, whether the mix on hand is the one the document
 * describes, whether a result that just arrived is still wanted, and whether
 * two players have drifted far enough to be worth correcting.
 *
 * ## Two sources of sound, never both
 *
 * Without music, the video player's own audio is the preview and nothing here
 * applies. With music, the mix covers the *whole* timeline — including the
 * audio of the clips themselves — so playing the clips' audio as well would
 * play everything twice. There is no state in which both are audible, and the
 * transition between them is the thing this file exists to sequence.
 *
 * @experimental
 */

/** What a preview's audio is doing. @experimental */
export type PreviewAudioStatus =
  /** No music in the project. The video player's own audio is the preview. */
  | 'source'
  /** Music exists and the mix for *this* document is not ready. */
  | 'preparing'
  /** The mix on hand matches the document. Source audio is muted. */
  | 'ready'
  /** The mix could not be prepared. Nothing is played rather than the wrong thing. */
  | 'failed'

/** @experimental */
export interface PreviewAudioDecision {
  status: PreviewAudioStatus
  /** The key the document wants. Empty when there is no music. */
  wantedKey: string
  /** Whether a job should be started for `wantedKey`. */
  shouldPrepare: boolean
  /** Whether the video player's own audio must be silenced. */
  muteSourceAudio: boolean
  /** Whether playback may run right now. */
  canPlay: boolean
}

/** @experimental */
export interface PreviewAudioInputs {
  /** The key the current document compiles to, or '' when it has no music. */
  wantedKey: string
  /** The key of the mix already prepared and loaded, if any. */
  readyKey: string | null
  /** The key a job is currently preparing, if any. */
  preparingKey: string | null
  /** The key whose preparation failed, if any. */
  failedKey: string | null
}

/**
 * Whether a project needs a mixed preview at all.
 *
 * True when anything in the compiled program is audible *and comes from an
 * audio item* — a project whose only sound is clip audio does not need a mix,
 * because the video player already plays exactly that and does it in realtime.
 *
 * @experimental
 */
export function previewAudioNeeded(project: VideoProject): boolean {
  return project.audio.length > 0
}

/**
 * What to do, given what is wanted and what is on hand.
 *
 * @experimental
 */
export function decidePreviewAudio(inputs: PreviewAudioInputs): PreviewAudioDecision {
  const { wantedKey, readyKey, preparingKey, failedKey } = inputs

  if (wantedKey === '') {
    // No music. The video player's audio is the preview, exactly as it was
    // before any of this existed.
    return {
      status: 'source',
      wantedKey,
      shouldPrepare: false,
      muteSourceAudio: false,
      canPlay: true,
    }
  }

  if (readyKey === wantedKey) {
    return {
      status: 'ready',
      wantedKey,
      shouldPrepare: false,
      // The mix contains the clips' audio too. Leaving the source audible
      // would play the whole timeline twice.
      muteSourceAudio: true,
      canPlay: true,
    }
  }

  if (failedKey === wantedKey) {
    /*
      Refusing rather than falling back.

      The tempting fallback is "play the clip audio instead", and it is wrong:
      the person would hear a preview missing its music, with no reliable way to
      tell that from a project whose music is silent. A named failure is worse
      to look at and better to act on.
    */
    return {
      status: 'failed',
      wantedKey,
      shouldPrepare: false,
      muteSourceAudio: true,
      canPlay: false,
    }
  }

  /*
    Preparing. A mix for an older document may still be loaded, and it must not
    play: it is the previous edit's sound, which is the most convincing kind of
    wrong. Source audio stays muted throughout, so the transition is silence
    rather than a burst of un-mixed clip audio.
  */
  return {
    status: 'preparing',
    wantedKey,
    shouldPrepare: preparingKey !== wantedKey,
    muteSourceAudio: true,
    canPlay: false,
  }
}

/** The key a project's audio compiles to, given resolved sources. @experimental */
export function previewProgramJson(project: VideoProject): string {
  return JSON.stringify(compileAudioMixProgram(project))
}

/**
 * How far apart two players are, and whether that is worth a correction.
 *
 * ## Timestamps, not accumulated deltas
 *
 * Both positions are paired with the monotonic clock they were sampled at, and
 * the newer one is projected back to the older one's instant before they are
 * compared. Reading two positions at unknown times and subtracting them
 * measures scheduling jitter as much as drift, and a monitor built that way
 * corrects constantly and calls it synchronisation.
 *
 * ## A tolerance, declared in advance
 *
 * Below it, nothing happens. Seeking on every tick is audible — each correction
 * is a discontinuity in the sound — so a monitor that nudges continuously
 * produces exactly the artefact it exists to prevent.
 *
 * @experimental
 */
export function driftCorrection(input: {
  videoUs: number
  videoAtNs: number
  audioUs: number
  audioAtNs: number
  /** Playback rate, so the projection is right when not at 1x. */
  rate?: number
  toleranceUs: number
}): { driftUs: number; correctToUs: number | null } {
  const rate = input.rate && input.rate > 0 ? input.rate : 1
  // Project the earlier sample forward to the later one's instant, so both
  // describe the same moment.
  const laterNs = Math.max(input.videoAtNs, input.audioAtNs)
  const videoUs = input.videoUs + ((laterNs - input.videoAtNs) / 1000) * rate
  const audioUs = input.audioUs + ((laterNs - input.audioAtNs) / 1000) * rate

  const driftUs = Math.round(audioUs - videoUs)
  if (!Number.isFinite(driftUs)) return { driftUs: 0, correctToUs: null }
  if (Math.abs(driftUs) <= input.toleranceUs) return { driftUs, correctToUs: null }
  // The picture is authoritative: the composed-frame clock is what the rest of
  // the editor already follows, so audio moves to meet it.
  return { driftUs, correctToUs: Math.round(videoUs) }
}

/** The default tolerance. @experimental */
export const PREVIEW_DRIFT_TOLERANCE_US = 60_000
