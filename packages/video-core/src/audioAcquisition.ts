import type { AudioItem, MediaMetadata, MediaSource, VideoProject } from './types'
import type { Micros } from './time'
import { createAudioItem } from './project'
import { sequenceDuration } from './timeline'

/**
 * Turning a file someone chose into an audio item, or refusing to.
 *
 * Pure, like everything else here: no picker, no decoder, no filesystem. The
 * host does the acquiring and the probing and brings the answers; this decides
 * what they mean.
 *
 * ## The host decides whether there is audio, not the mixer
 *
 * `compileAudioMixProgram` reads `metadata.hasAudio === false` and asks no
 * questions, because it cannot: it runs in plain Node with no decoder. A
 * project that claimed audio a file does not have already cost one export
 * failure with nothing on screen to explain it — the encoder was asked to
 * decode a track that was not there.
 *
 * So the probe is not advisory. {@link acceptAudioSource} will not produce an
 * item without one, and it writes what the probe found into the metadata rather
 * than leaving the field absent, because an absent field means "audible" to
 * every reader downstream.
 *
 * @experimental
 */

/**
 * What a host must establish about a file before it can be added.
 *
 * Every field is something only native code can answer, which is why they
 * arrive together: a partial probe is the shape that lets an unreadable file
 * halfway into a project.
 *
 * @experimental
 */
export interface AudioProbe {
  /**
   * What to show a person when this file is the problem.
   *
   * A display name, never a path or a picker URI — those carry an id and
   * sometimes a user's own folder names, and neither belongs in an error
   * message, a screenshot or a bug report.
   */
  displayName: string
  /** The MIME type the platform reported. Checked, not trusted. */
  mimeType: string
  /** Full source length. Zero or negative means nothing readable was found. */
  durationUs: Micros
  /**
   * Whether the container actually carries an audio track.
   *
   * Not "is this an audio file" — a `.m4a` with only a cover image is a real
   * thing, and it reaches the encoder as silence with no explanation.
   */
  hasAudioTrack: boolean
  /**
   * Whether the source can be seeked.
   *
   * Trimming, fades and preview scrubbing are all seeks. A source that cannot
   * be seeked can be played from the beginning and nothing else, so it cannot
   * become an item that the rest of Music is allowed to edit.
   */
  seekable: boolean
}

/**
 * The audio containers this accepts.
 *
 * An allow-list rather than a `startsWith('audio/')` test. The picker will hand
 * back whatever the user managed to select, and a container Media3 cannot open
 * is better refused by name at the moment of choosing than discovered at export
 * time — the point where a refusal costs the whole edit.
 *
 * @experimental
 */
export const SUPPORTED_AUDIO_MIME_TYPES: readonly string[] = [
  'audio/mpeg',
  'audio/mp4',
  'audio/mp4a-latm',
  'audio/aac',
  'audio/m4a',
  'audio/x-m4a',
  'audio/ogg',
  'audio/opus',
  'audio/wav',
  'audio/x-wav',
  'audio/flac',
  'audio/x-flac',
]

/** Whether a MIME type is one of {@link SUPPORTED_AUDIO_MIME_TYPES}. @experimental */
export function isSupportedAudioMime(mimeType: string): boolean {
  // Parameters are stripped: a platform may report `audio/mpeg; charset=...`,
  // and refusing that would reject a file the decoder handles perfectly.
  const bare = mimeType.split(';')[0]!.trim().toLowerCase()
  return SUPPORTED_AUDIO_MIME_TYPES.includes(bare)
}

/** What adding a picked file came to. @experimental */
export type AudioAcceptance =
  | { status: 'accepted'; item: AudioItem }
  /** Refused, with a sentence naming the file that can be shown as-is. */
  | { status: 'rejected'; reason: string }

/** @experimental */
export interface AcceptAudioOptions {
  /** Where the playhead is. The item starts here. */
  atUs: Micros
  /** What kind of sound this is. Defaults to `'music'`. */
  kind?: AudioItem['kind']
  /**
   * Whether the sound may run past the end of the clip sequence.
   *
   * `'trim'`, the default, is the Reels behaviour and the one the product
   * asks for: a three-minute song added to a ten-second cut is ten seconds of
   * song, not a long black tail. `'extend'` exists so the choice can be offered
   * later without this becoming two functions.
   */
  fit?: 'trim' | 'extend'
}

/**
 * Accept a probed source at the playhead, or say why not.
 *
 * The refusals name the file, because a message that says "this file is not
 * supported" after a picker closes is indistinguishable from a bug.
 *
 * @experimental
 */
export function acceptAudioSource(
  project: VideoProject,
  source: MediaSource,
  probe: AudioProbe,
  options: AcceptAudioOptions,
): AudioAcceptance {
  const name = probe.displayName.trim() || 'That file'
  const quoted = `“${name}”`

  /*
    Track first, then format.

    A probe reports the *track's* MIME, so a file with no audio track has no
    audio MIME either — and checking the format first told a person that their
    perfectly ordinary `.m4a` was "not a supported audio format" when the truth
    was that it contained nothing but cover art. Both orderings refuse the file;
    only this one says something they can act on.

    With a track present, the format refusal is the accurate one: an audio
    stream in a codec nothing here can open really is an unsupported format.
  */
  if (!probe.hasAudioTrack) {
    return { status: 'rejected', reason: `${quoted} has no audio track to play.` }
  }
  if (!isSupportedAudioMime(probe.mimeType)) {
    return { status: 'rejected', reason: `${quoted} is not a supported audio format.` }
  }
  if (!Number.isFinite(probe.durationUs) || probe.durationUs <= 0) {
    return { status: 'rejected', reason: `${quoted} could not be read.` }
  }
  if (!probe.seekable) {
    /*
      Refused as unreadable, deliberately.

      A source that cannot seek can be played from its start and nothing else.
      Trimming it, fading it, or scrubbing preview across it are all seeks, so
      an item made from one would accept every edit Music offers and honour
      none of them.
    */
    return { status: 'rejected', reason: `${quoted} cannot be trimmed or seeked.` }
  }

  /*
    The sequence, not the project.

    `projectDuration` already resolves the duration policy, and under `'extend'`
    it includes the audio — so measuring room against it would let each added
    song make room for the next, and the tenth would sit in a tail built
    entirely out of the previous nine.
  */
  const end = sequenceDuration(project)
  const start = Math.max(0, Math.min(end, Math.round(options.atUs)))
  const remaining = end - start
  if (remaining <= 0) {
    return {
      status: 'rejected',
      reason: `There is no room for ${quoted} at the playhead.`,
    }
  }

  const fit = options.fit ?? 'trim'
  const sourceOut = fit === 'extend' ? probe.durationUs : Math.min(probe.durationUs, remaining)

  const metadata: MediaMetadata = {
    duration: probe.durationUs,
    // Written, never omitted. An absent `hasAudio` reads as "audible" to the
    // mix compiler, which is the whole reason this function insists on a probe.
    hasAudio: true,
  }

  return {
    status: 'accepted',
    item: createAudioItem(options.kind ?? 'music', source, metadata, {
      start,
      sourceIn: 0,
      sourceOut,
    }),
  }
}
