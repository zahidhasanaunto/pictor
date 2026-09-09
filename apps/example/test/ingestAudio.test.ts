import { describe, expect, it, vi } from 'vitest'
import { ingestPickedAudio, unwindManagedAudio } from '../src/media/ingestAudio'
import type { PickedAudio } from '../src/media/pickAudio'

/**
 * Copy, then probe, then offer — and never persist what a picker returned.
 *
 * A `content://` grant belongs to the activity result that produced it, and
 * `copyToCacheDirectory` writes into cache, which Android reclaims when it
 * wants storage back. A project persisted with either reopens with the song
 * gone and says nothing until an export fails. These tests pin the order that
 * prevents it, and the release rule that stops a refusal deleting somebody
 * else's media.
 */

const PICK_URI = 'file:///data/user/0/dev.pictor.example/cache/DocumentPicker/song.mp3'
const DURABLE = 'file:///data/user/0/dev.pictor.example/files/pictor-sources/' + 'a'.repeat(64) + '.bin'

const picked: PickedAudio = {
  uri: PICK_URI,
  displayName: 'Long Bay.mp3',
  mimeType: 'audio/mpeg',
  sizeBytes: 4_200_000,
}

const ingested = (over: Record<string, unknown> = {}) =>
  vi.fn().mockReturnValue({
    ok: true,
    uri: DURABLE,
    token: 'a'.repeat(64),
    byteLength: 4_200_000,
    sha256: 'a'.repeat(64),
    created: true,
    ...over,
  })

const probed = (over: Record<string, unknown> = {}) =>
  vi.fn().mockReturnValue({
    ok: true,
    durationUs: 180_000_000,
    hasAudioTrack: true,
    seekable: true,
    mimeType: 'audio/mpeg',
    ...over,
  })

// The two native calls, injected. Typed loosely on purpose: these stand in for
// functions whose real signatures reach the adapter, and pinning them here
// would test the mock rather than the ordering.
type Injected = Parameters<typeof ingestPickedAudio>[1]
const deps = (ingest: unknown, probe: unknown) =>
  ({ ingest, probe }) as unknown as Injected

describe('ingesting a picked sound', () => {
  it('copies before it probes, and probes the copy', () => {
    /*
      The whole point. Probing the pick and copying afterwards would describe a
      file the project may never see, and would answer questions about bytes
      that are about to be replaced by a copy nobody has checked.
    */
    const ingest = ingested()
    const probe = probed()
    const out = ingestPickedAudio(picked, deps(ingest, probe))

    expect(ingest).toHaveBeenCalledWith(PICK_URI)
    expect(probe).toHaveBeenCalledWith(DURABLE)
    expect(probe).not.toHaveBeenCalledWith(PICK_URI)
    expect(ingest.mock.invocationCallOrder[0]).toBeLessThan(probe.mock.invocationCallOrder[0]!)
    expect(out.status).toBe('ready')
  })

  it('offers the durable URI, never the pick', () => {
    const out = ingestPickedAudio(picked, deps(ingested(), probed()))
    if (out.status !== 'ready') throw new Error(out.message)
    expect(out.source).toEqual({ kind: 'uri', uri: DURABLE })
    expect(JSON.stringify(out.source)).not.toContain('cache')
    expect(JSON.stringify(out.source)).not.toContain('DocumentPicker')
  })

  it('prefers the MIME read from the file over the one read from its name', () => {
    const out = ingestPickedAudio(
      { ...picked, mimeType: 'audio/mpeg' },
      deps(ingested(), probed({ mimeType: 'audio/mp4a-latm' })),
    )
    if (out.status !== 'ready') throw new Error(out.message)
    expect(out.probe.mimeType).toBe('audio/mp4a-latm')
  })

  it('falls back to the picker MIME when the probe reports none', () => {
    const out = ingestPickedAudio(picked, deps(ingested(), probed({ mimeType: '' })))
    if (out.status !== 'ready') throw new Error(out.message)
    expect(out.probe.mimeType).toBe('audio/mpeg')
  })

  it('never probes when the copy failed', () => {
    const probe = probed()
    const out = ingestPickedAudio(
      picked,
      deps(vi.fn().mockReturnValue({ ok: false, reason: 'ENOSPC' }), probe),
    )
    expect(probe).not.toHaveBeenCalled()
    expect(out.status).toBe('failed')
    if (out.status !== 'failed') return
    // Nothing was written, so there is nothing to unwind.
    expect(out.managed).toBeUndefined()
    expect(out.message).toBe('ENOSPC')
  })

  it('hands the copy back when the probe refuses, so the caller can unwind', () => {
    const out = ingestPickedAudio(
      picked,
      deps(ingested(), vi.fn().mockReturnValue({ ok: false, reason: 'no extractor' })),
    )
    expect(out.status).toBe('failed')
    if (out.status !== 'failed') return
    // The copy exists by then — the probe reads the durable file — so it must
    // reach the caller rather than being released here or leaked.
    expect(out.managed?.token).toBe('a'.repeat(64))
    expect(out.managed?.created).toBe(true)
  })
})

describe('what a person is told', () => {
  it('names the file and never a path', () => {
    for (const failing of [
      deps(vi.fn().mockReturnValue({ ok: false, reason: `EACCES ${DURABLE}` }), probed()),
      deps(ingested(), vi.fn().mockReturnValue({ ok: false, reason: `cannot open ${DURABLE}` })),
    ]) {
      const out = ingestPickedAudio(picked, failing)
      if (out.status !== 'failed') throw new Error('expected a failure')
      expect(out.userMessage).toBe('“Long Bay.mp3” could not be read.')
      // The diagnostic may carry a path; what reaches a screen must not.
      expect(out.userMessage).not.toMatch(/data\/user|files|cache|pictor-sources/)
    }
  })
})

describe('unwinding a copy', () => {
  it('releases one this pick created', () => {
    const release = vi.fn().mockReturnValue(true)
    expect(unwindManagedAudio({ token: 'x', byteLength: 1, created: true }, release)).toBe(true)
    expect(release).toHaveBeenCalledWith('x')
  })

  it('leaves a deduplicated copy alone', () => {
    /*
      The rule that stops a refusal deleting somebody else's media. Adding a
      song already in the project returns `created: false` and points at bytes
      an existing item depends on; releasing those because *this* pick was
      refused would break an item nobody touched.
    */
    const release = vi.fn()
    expect(unwindManagedAudio({ token: 'x', byteLength: 1, created: false }, release)).toBe(false)
    expect(release).not.toHaveBeenCalled()
  })

  it('does nothing when there is no copy', () => {
    const release = vi.fn()
    expect(unwindManagedAudio(null, release)).toBe(false)
    expect(release).not.toHaveBeenCalled()
  })
})
