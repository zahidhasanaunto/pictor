import { describe, expect, it, vi } from 'vitest'
import {
  createAudioPicker,
  describeAudioOutcome,
  describeAudioPick,
  type AudioPickerLaunch,
} from '../src/media/pickAudio'

/**
 * The audio picker's outcome contract.
 *
 * The same rules as `pickVideos.test.ts`, because they were paid for once
 * already: nothing rejects, one pick is in flight at a time, and a result that
 * arrives after `dispose()` is dropped rather than dispatched into a screen
 * that has gone.
 */

const asset = (over: Record<string, unknown> = {}) => ({
  uri: 'file:///cache/DocumentPicker/song.mp3',
  name: 'Long Bay.mp3',
  mimeType: 'audio/mpeg',
  size: 4_200_000,
  ...over,
})

const launching = (result: unknown): AudioPickerLaunch =>
  vi.fn().mockResolvedValue(result) as unknown as AudioPickerLaunch

describe('picking a sound', () => {
  it('returns the asset with its display name and MIME', async () => {
    const picker = createAudioPicker({ launch: launching({ canceled: false, assets: [asset()] }) })
    const outcome = await picker.pick()
    expect(outcome.status).toBe('picked')
    if (outcome.status !== 'picked') return
    expect(outcome.audio.displayName).toBe('Long Bay.mp3')
    expect(outcome.audio.mimeType).toBe('audio/mpeg')
    expect(outcome.audio.sizeBytes).toBe(4_200_000)
  })

  it('asks for a cache copy, because a picker URI does not survive the process', async () => {
    /*
      The grant is to this activity result and nothing else. A project persisted
      with a raw picker URI reopens with a song that cannot be read, and the
      failure surfaces at export rather than at reopen.
    */
    const launch = launching({ canceled: false, assets: [asset()] })
    await createAudioPicker({ launch }).pick()
    expect(launch).toHaveBeenCalledWith(
      expect.objectContaining({ copyToCacheDirectory: true, multiple: false }),
    )
  })

  it('reports a cancel as a cancel, which is not an error', async () => {
    const picker = createAudioPicker({ launch: launching({ canceled: true }) })
    const outcome = await picker.pick()
    expect(outcome.status).toBe('cancelled')
    expect(describeAudioOutcome(outcome)).toBeNull()
  })

  it('treats a pick that returns nothing as a failure, not a cancel', async () => {
    // A picker that neither cancels nor produces a file is faulty, and silence
    // there looks exactly like a button that does nothing.
    const picker = createAudioPicker({ launch: launching({ canceled: false, assets: [] }) })
    const outcome = await picker.pick()
    expect(outcome.status).toBe('failed')
  })

  it('turns a rejection into an outcome rather than propagating it', async () => {
    const launch = vi.fn().mockRejectedValue(new Error('boom')) as unknown as AudioPickerLaunch
    const outcome = await createAudioPicker({ launch }).pick()
    expect(outcome.status).toBe('failed')
    if (outcome.status !== 'failed') return
    expect(outcome.message).toMatch(/boom/)
  })

  it('is unavailable, and launches nothing, when the host bound no picker', async () => {
    const outcome = await createAudioPicker({ unavailableMessage: 'no module' }).pick()
    expect(outcome.status).toBe('unavailable')
    expect(describeAudioOutcome(outcome)).toMatch(/no module/)
  })

  it('refuses a second pick while one is in flight', async () => {
    let release: (v: unknown) => void = () => {}
    const launch = vi.fn(
      () => new Promise((resolve) => (release = resolve)),
    ) as unknown as AudioPickerLaunch
    const picker = createAudioPicker({ launch })
    const first = picker.pick()
    expect((await picker.pick()).status).toBe('busy')
    expect(launch).toHaveBeenCalledTimes(1)
    release({ canceled: true })
    expect((await first).status).toBe('cancelled')
  })

  it('drops a result that lands after dispose', async () => {
    let release: (v: unknown) => void = () => {}
    const launch = vi.fn(
      () => new Promise((resolve) => (release = resolve)),
    ) as unknown as AudioPickerLaunch
    const picker = createAudioPicker({ launch })
    const pick = picker.pick()
    picker.dispose()
    release({ canceled: false, assets: [asset()] })
    expect((await pick).status).toBe('stale')
  })
})

describe('what gets logged', () => {
  it('describes the shape and never the file', () => {
    // A picker URI embeds an id, and a display name is the user's own words for
    // their own file. Neither belongs in logcat, a screenshot or a bug report.
    const line = describeAudioPick({
      uri: 'content://com.android.providers.media.documents/document/audio%3A1000000042',
      displayName: 'Wedding — first dance.mp3',
      mimeType: 'audio/mpeg',
      sizeBytes: 4_200_000,
    })
    expect(line).toBe('content: audio/mpeg · 4102KB')
    expect(line).not.toMatch(/Wedding|first dance|1000000042/)
  })

  it('says so when the size is unknown rather than inventing one', () => {
    expect(describeAudioPick({ uri: 'file:///x', displayName: 'x', mimeType: '' })).toBe(
      'file: mime? · size?',
    )
  })
})
