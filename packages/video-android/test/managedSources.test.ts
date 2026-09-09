import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The durable-source boundary, as seen from JS.
 *
 * Two things here can lose a person's media, and both are defaults rather than
 * features: a sweep that misreads its input and deletes everything, and a token
 * parser that fails to recognise a managed URI so its file is swept as an
 * orphan. Native owns the copying; this owns not misreading the answers.
 */

let ingestResult: Record<string, unknown> = {}
let sweepResult: unknown = {}
let releaseResult: unknown = {}
let ledgerResult: unknown = {}
const sweptWith: string[] = []

vi.mock('../src/NativePictorVideo', () => ({
  default: {
    ingestManagedSource: () => JSON.stringify(ingestResult),
    releaseManagedSource: () => JSON.stringify(releaseResult),
    sweepManagedSources: (keep: string) => {
      sweptWith.push(keep)
      return typeof sweepResult === 'string' ? sweepResult : JSON.stringify(sweepResult)
    },
    managedSourceLedger: () => JSON.stringify(ledgerResult),
  },
}))

const {
  ingestManagedSource,
  managedSourceLedger,
  managedSourceToken,
  releaseManagedSource,
  sweepManagedSources,
} = await import('../src/managedSources')

const TOKEN = 'a'.repeat(64)
const URI = `file:///data/user/0/dev.pictor.example/files/pictor-sources/${TOKEN}.bin`

beforeEach(() => {
  sweptWith.length = 0
  ingestResult = { ok: true, uri: URI, token: TOKEN, byteLength: 486052, sha256: TOKEN, created: true }
  sweepResult = { ok: true, removed: 0, kept: 1, partials: 0, skipped: 0 }
  releaseResult = { ok: true, removed: true }
  ledgerResult = { ok: true, count: 1, bytes: 486052, items: [] }
})

describe('the token in a managed URI', () => {
  it('reads the token of one of ours', () => {
    expect(managedSourceToken(URI)).toBe(TOKEN)
  })

  it('refuses anything that is not one of ours', () => {
    /*
      Null rather than a guess, in every case. A host builds its sweep keep-list
      from these, so a URI misread as "not managed" leaves its file unprotected
      and the next sweep deletes media the project is still pointing at.
    */
    expect(managedSourceToken('content://com.android.providers.media/audio/42')).toBeNull()
    expect(managedSourceToken('file:///cache/DocumentPicker/song.mp3')).toBeNull()
    expect(managedSourceToken(`file:///files/pictor-sources/${'a'.repeat(63)}.bin`)).toBeNull()
    expect(managedSourceToken(`file:///files/pictor-sources/${TOKEN}.part`)).toBeNull()
    expect(managedSourceToken('')).toBeNull()
  })

  it('does not accept uppercase, since native writes lowercase hex', () => {
    expect(managedSourceToken(`file:///files/pictor-sources/${'A'.repeat(64)}.bin`)).toBeNull()
  })
})

describe('ingesting', () => {
  it('reports where the durable copy went', () => {
    const result = ingestManagedSource('content://pick/1')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.uri).toBe(URI)
    expect(result.byteLength).toBe(486052)
    expect(result.created).toBe(true)
  })

  it('reports a refusal as an outcome rather than throwing', () => {
    ingestResult = { ok: false, reason: 'ENOSPC' }
    const result = ingestManagedSource('content://pick/1')
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reason).toBe('ENOSPC')
  })

  it('treats a missing created flag as not created', () => {
    // `created` decides whether a failed add may delete these bytes. Absent
    // must never read as "yes, this call owns them".
    ingestResult = { ok: true, uri: URI, token: TOKEN, byteLength: 1, sha256: TOKEN }
    const result = ingestManagedSource('content://pick/1')
    expect(result.ok && result.created).toBe(false)
  })
})

describe('sweeping', () => {
  it('passes the keep list as JSON', () => {
    sweepManagedSources([TOKEN])
    expect(sweptWith[0]).toBe(JSON.stringify([TOKEN]))
  })

  it('removes nothing when native could not answer', () => {
    /*
      The important default. A sweep that cannot read its result must report
      "nothing removed" rather than assume the directory is now empty — the
      opposite default deletes a project's media on a parse error.
    */
    sweepResult = 'not json at all'
    expect(sweepManagedSources([TOKEN])).toEqual({ removed: 0, kept: 0, partials: 0, skipped: 0 })

    sweepResult = { ok: false, reason: 'unparseable keep list' }
    expect(sweepManagedSources([TOKEN])).toEqual({ removed: 0, kept: 0, partials: 0, skipped: 0 })
  })

  it('reports what native did when it could answer', () => {
    sweepResult = { ok: true, removed: 2, kept: 3, partials: 1, skipped: 4 }
    expect(sweepManagedSources([TOKEN])).toEqual({ removed: 2, kept: 3, partials: 1, skipped: 4 })
  })
})

describe('releasing and counting', () => {
  it('reports whether a file went away', () => {
    expect(releaseManagedSource(TOKEN)).toBe(true)
    releaseResult = { ok: true, removed: false }
    expect(releaseManagedSource(TOKEN)).toBe(false)
  })

  it('reads the ledger, and reads nothing as empty', () => {
    expect(managedSourceLedger().count).toBe(1)
    ledgerResult = 'broken'
    expect(managedSourceLedger()).toEqual({ count: 0, bytes: 0, items: [] })
  })
})
