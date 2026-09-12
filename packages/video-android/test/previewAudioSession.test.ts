import { describe, expect, it } from 'vitest'
import { decidePreviewAudio, previewAudioNeeded } from '../src/previewAudioSession'
import { createAudioItem, createVideoClip, createVideoProject, type Micros } from '@pictor-sdk/video-core'

/**
 * The rules that decide what a person hears.
 *
 * Two failures here are worse than silence and both are easy to write. Playing
 * source audio while a mix is active plays the whole timeline twice; playing a
 * mix prepared for an earlier document plays the previous edit's sound, which
 * is the most convincing kind of wrong because nothing looks broken.
 */

const KEY_A = 'a'.repeat(64)
const KEY_B = 'b'.repeat(64)

const inputs = (over: Partial<Parameters<typeof decidePreviewAudio>[0]> = {}) =>
  decidePreviewAudio({
    wantedKey: KEY_A,
    readyKey: null,
    preparingKey: null,
    failedKey: null,
    ...over,
  })

describe('whether a project needs a mix', () => {
  it('does not when there is no music', () => {
    const project = {
      ...createVideoProject(),
      clips: [
        createVideoClip(
          'video',
          { kind: 'uri', uri: 'c' },
          { duration: (10_000_000) as Micros, size: { width: 1, height: 1 }, hasAudio: true },
        ),
      ],
    }
    expect(previewAudioNeeded(project)).toBe(false)
  })

  it('does as soon as one sound exists', () => {
    const project = {
      ...createVideoProject(),
      audio: [
        createAudioItem('music', { kind: 'uri', uri: 's' }, { duration: (1_000_000) as Micros }),
      ],
    }
    expect(previewAudioNeeded(project)).toBe(true)
  })
})

describe('with no music', () => {
  it('leaves the existing source-audio path exactly as it was', () => {
    const decision = inputs({ wantedKey: '' })
    expect(decision.status).toBe('source')
    expect(decision.muteSourceAudio).toBe(false)
    expect(decision.canPlay).toBe(true)
    expect(decision.shouldPrepare).toBe(false)
  })
})

describe('with music', () => {
  it('prepares when nothing is on hand, and will not play meanwhile', () => {
    const decision = inputs()
    expect(decision.status).toBe('preparing')
    expect(decision.shouldPrepare).toBe(true)
    expect(decision.canPlay).toBe(false)
  })

  it('does not start a second job for a key already preparing', () => {
    expect(inputs({ preparingKey: KEY_A }).shouldPrepare).toBe(false)
  })

  it('plays once the mix on hand is the one the document describes', () => {
    const decision = inputs({ readyKey: KEY_A })
    expect(decision.status).toBe('ready')
    expect(decision.canPlay).toBe(true)
    // The mix contains the clips' audio too.
    expect(decision.muteSourceAudio).toBe(true)
  })

  it('refuses to play a mix prepared for an earlier document', () => {
    /*
      The worst available failure. A stale mix sounds like a finished edit and
      nothing on screen contradicts it, so this must be a refusal rather than a
      near-enough.
    */
    const decision = inputs({ wantedKey: KEY_B, readyKey: KEY_A })
    expect(decision.status).toBe('preparing')
    expect(decision.canPlay).toBe(false)
    expect(decision.shouldPrepare).toBe(true)
  })

  it('keeps source audio muted while preparing, so the gap is silence', () => {
    // Unmuting between mixes would give a burst of un-mixed clip audio at
    // full volume every time someone edited.
    expect(inputs().muteSourceAudio).toBe(true)
    expect(inputs({ wantedKey: KEY_B, readyKey: KEY_A }).muteSourceAudio).toBe(true)
  })

  it('names a failure rather than falling back to source-only audio', () => {
    /*
      The fallback would be a preview missing its music, indistinguishable from
      a project whose music happens to be silent.
    */
    const decision = inputs({ failedKey: KEY_A })
    expect(decision.status).toBe('failed')
    expect(decision.canPlay).toBe(false)
    expect(decision.muteSourceAudio).toBe(true)
    expect(decision.shouldPrepare).toBe(false)
  })

  it('retries after a failure once the document changes', () => {
    // The failure belongs to a key, not to the session: editing away from it
    // must be able to prepare again in the same process.
    const decision = inputs({ wantedKey: KEY_B, failedKey: KEY_A })
    expect(decision.status).toBe('preparing')
    expect(decision.shouldPrepare).toBe(true)
  })
})

/*
  There are no drift tests here any more.

  The comparison moved into native, where both players publish anchors on one
  monotonic clock. A test of a JavaScript reimplementation would pass against
  arithmetic nobody runs, which is the failure mode this whole file exists to
  avoid — the behaviour is measured on the device instead, and the numbers are
  in the commit that moved it.
*/
