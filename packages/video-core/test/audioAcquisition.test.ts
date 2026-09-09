import { describe, expect, it } from 'vitest'
import {
  acceptAudioSource,
  audioDuration,
  compileAudioMixProgram,
  createVideoClip,
  createVideoProject,
  isSupportedAudioMime,
  projectDuration,
  sequenceDuration,
  SUPPORTED_AUDIO_MIME_TYPES,
  type AudioProbe,
  type VideoProject,
} from '../src'

/**
 * What a picked file has to prove before it can become a sound.
 *
 * The rule these tests exist to hold: the *host* decides whether a file has
 * audio, and the mix compiler takes its word for it. A project that claimed
 * audio a file did not have cost a whole export, silently, at the encoding
 * stage — so an item that reaches the timeline without a probe behind it is the
 * failure, not the file.
 */

const probe = (over: Partial<AudioProbe> = {}): AudioProbe => ({
  displayName: 'Long Bay.mp3',
  mimeType: 'audio/mpeg',
  durationUs: 180_000_000,
  hasAudioTrack: true,
  seekable: true,
  ...over,
})

/** Ten seconds of picture: one 10 s source at 1x. */
const project = (): VideoProject => ({
  ...createVideoProject(),
  clips: [
    createVideoClip(
      'video',
      { kind: 'uri', uri: 'clip' },
      { duration: 10_000_000, size: { width: 100, height: 100 } },
    ),
  ],
})

const source = { kind: 'uri', uri: 'song' } as const

describe('the supported formats', () => {
  it('accepts the containers it lists, case- and parameter-insensitively', () => {
    for (const mime of SUPPORTED_AUDIO_MIME_TYPES) expect(isSupportedAudioMime(mime)).toBe(true)
    // A platform may report a parameter, and refusing `audio/mpeg; charset=x`
    // would reject a file the decoder opens without complaint.
    expect(isSupportedAudioMime('AUDIO/MPEG')).toBe(true)
    expect(isSupportedAudioMime('audio/mpeg; charset=binary')).toBe(true)
  })

  it('is an allow-list, not an audio/ prefix test', () => {
    // The refusal has to happen at the moment of choosing. Discovering an
    // unopenable container at export time costs the whole edit.
    expect(isSupportedAudioMime('audio/x-ape')).toBe(false)
    expect(isSupportedAudioMime('audio/midi')).toBe(false)
    expect(isSupportedAudioMime('video/mp4')).toBe(false)
    expect(isSupportedAudioMime('')).toBe(false)
  })
})

describe('accepting a picked sound', () => {
  it('starts it at the playhead', () => {
    const result = acceptAudioSource(project(), source, probe(), { atUs: 4_000_000 })
    expect(result.status).toBe('accepted')
    if (result.status !== 'accepted') return
    expect(result.item.start).toBe(4_000_000)
    expect(result.item.sourceIn).toBe(0)
    expect(result.item.kind).toBe('music')
  })

  it('trims to the room left rather than extending the video', () => {
    // Three minutes of song on a ten-second cut is six seconds of song from
    // the four-second mark — not a two-minute-fifty black tail.
    const result = acceptAudioSource(project(), source, probe(), { atUs: 4_000_000 })
    if (result.status !== 'accepted') throw new Error(result.reason)
    expect(audioDuration(result.item)).toBe(6_000_000)

    const after = { ...project(), audio: [result.item] }
    expect(projectDuration(after)).toBe(sequenceDuration(after))
    expect(projectDuration(after)).toBe(10_000_000)
  })

  it('takes the whole source when asked to extend', () => {
    const result = acceptAudioSource(project(), source, probe(), {
      atUs: 4_000_000,
      fit: 'extend',
    })
    if (result.status !== 'accepted') throw new Error(result.reason)
    expect(audioDuration(result.item)).toBe(180_000_000)
  })

  it('measures room against the clips, so songs cannot make room for each other', () => {
    /*
      Under the `'extend'` policy `projectDuration` includes the audio. If room
      were measured against that, each added song would lengthen the project for
      the next one and the tenth would sit in a tail built out of the first
      nine.
    */
    const first = acceptAudioSource(project(), source, probe(), { atUs: 0, fit: 'extend' })
    if (first.status !== 'accepted') throw new Error(first.reason)
    const extended: VideoProject = {
      ...project(),
      durationPolicy: 'extend',
      audio: [first.item],
    }
    expect(projectDuration(extended)).toBe(180_000_000)

    const second = acceptAudioSource(extended, source, probe(), { atUs: 20_000_000 })
    expect(second.status).toBe('rejected')
  })

  it('clamps a playhead past the end and then finds no room', () => {
    const result = acceptAudioSource(project(), source, probe(), { atUs: 99_000_000 })
    expect(result.status).toBe('rejected')
    if (result.status !== 'rejected') return
    expect(result.reason).toMatch(/no room/)
  })

  it('declares hasAudio on the item it creates', () => {
    /*
      The field the whole probe exists to fill. Left absent it reads as
      "audible" to `compileAudioMixProgram`, which is true here — but true by
      omission rather than by evidence, and the same omission on a silent source
      is what failed an export.
    */
    const result = acceptAudioSource(project(), source, probe(), { atUs: 0 })
    if (result.status !== 'accepted') throw new Error(result.reason)
    expect(result.item.metadata.hasAudio).toBe(true)
    expect(result.item.metadata.duration).toBe(180_000_000)

    // And it reaches the mix as something to decode, not as silence.
    const program = compileAudioMixProgram({ ...project(), audio: [result.item] })
    const span = program.spans.find((s) => s.id === result.item.id)!
    expect(span.silent).toBe(false)
    expect(span.source).toEqual(source)
  })
})

describe('refusing a picked file', () => {
  /** Every refusal names the file. A bare "unsupported" reads as a bug. */
  const reasonFor = (over: Partial<AudioProbe>) => {
    const result = acceptAudioSource(project(), source, probe(over), { atUs: 0 })
    if (result.status !== 'rejected') throw new Error('expected a refusal')
    return result.reason
  }

  it('refuses an unsupported container by name', () => {
    expect(reasonFor({ mimeType: 'audio/x-ape', displayName: 'weird.ape' })).toBe(
      '“weird.ape” is not a supported audio format.',
    )
  })

  it('refuses a file with no audio track by name', () => {
    // A .m4a carrying only cover art is a real thing, and it reaches the
    // encoder as silence with nothing to explain it.
    expect(reasonFor({ hasAudioTrack: false, displayName: 'cover.m4a' })).toBe(
      '“cover.m4a” has no audio track to play.',
    )
  })

  it('refuses an unreadable duration by name', () => {
    expect(reasonFor({ durationUs: 0, displayName: 'truncated.mp3' })).toMatch(
      /“truncated\.mp3” could not be read/,
    )
    expect(reasonFor({ durationUs: Number.NaN })).toMatch(/could not be read/)
  })

  it('refuses a source that cannot seek', () => {
    // It would accept trims, fades and scrubs, and honour none of them.
    expect(reasonFor({ seekable: false, displayName: 'stream.mp3' })).toBe(
      '“stream.mp3” cannot be trimmed or seeked.',
    )
  })

  it('falls back to a neutral subject when there is no display name', () => {
    expect(reasonFor({ displayName: '   ', mimeType: 'audio/x-ape' })).toMatch(/^“That file”/)
  })

  it('blames the missing track, not the format, when there is no track', () => {
    /*
      Found on the device. A probe reports the *track's* MIME, so a file with no
      audio track has no audio MIME either — and checking the format first told
      a person their ordinary `.m4a` was "not a supported audio format" when it
      was an `.m4a` containing nothing but cover art. Both orderings refuse it;
      only this one says something they can act on.
    */
    expect(reasonFor({ mimeType: '', hasAudioTrack: false, displayName: 'cover.m4a' })).toBe(
      '“cover.m4a” has no audio track to play.',
    )
  })

  it('still blames the format when there is a track it cannot open', () => {
    expect(reasonFor({ mimeType: 'audio/x-ape', hasAudioTrack: true })).toMatch(/not a supported/)
  })

  it('creates nothing when it refuses', () => {
    const before = project()
    const result = acceptAudioSource(before, source, probe({ hasAudioTrack: false }), { atUs: 0 })
    expect(result.status).toBe('rejected')
    expect(before.audio).toEqual([])
  })
})
