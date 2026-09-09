import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Reading the preview mixer's answers without misreading them.
 *
 * Two of these decide whether a person hears the wrong thing. A `superseded`
 * result is not a failure and must never be published — publishing it plays the
 * answer to a question nobody is asking. And a sweep that cannot read its own
 * result must remove nothing, rather than assume the cache should be empty.
 */

let prepareResult: unknown = {}
let sweepResult: unknown = {}
let keyResult = ''
const preparedWith: string[] = []

vi.mock('../src/NativePictorVideo', () => ({
  default: {
    previewMixPrepare: async (jobId: string) => {
      preparedWith.push(jobId)
      return typeof prepareResult === 'string' ? prepareResult : JSON.stringify(prepareResult)
    },
    previewMixCancel: () => JSON.stringify({ ok: true }),
    previewMixKey: () => keyResult,
    previewMixRelease: () => JSON.stringify({ ok: true, removed: true }),
    previewMixSweep: () =>
      typeof sweepResult === 'string' ? sweepResult : JSON.stringify(sweepResult),
    previewMixLedger: () => JSON.stringify({ ok: true, count: 1, bytes: 10, items: [] }),
  },
}))

const {
  preparePreviewMix,
  previewMixKey,
  previewMixLedger,
  releasePreviewMix,
  sweepPreviewMixes,
} = await import('../src/previewMix')

const KEY = 'a'.repeat(64)

beforeEach(() => {
  preparedWith.length = 0
  prepareResult = { ok: true, uri: `file:///files/pictor-preview/${KEY}.m4a`, key: KEY, cached: false, byteLength: 5000 }
  sweepResult = { ok: true, removed: 0, kept: 1, partials: 0, skipped: 0 }
  keyResult = KEY
})

describe('preparing', () => {
  it('reports where the mix went', async () => {
    const result = await preparePreviewMix('job-1', '{}', '{}')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.key).toBe(KEY)
    expect(result.cached).toBe(false)
    expect(preparedWith).toEqual(['job-1'])
  })

  it('distinguishes a cached mix from one it had to encode', async () => {
    // The difference between instant and seconds. A caller that could not tell
    // them apart would show "Preparing audio" for a file already on disk.
    prepareResult = { ok: true, uri: 'file:///x', key: KEY, cached: true, byteLength: 1 }
    const result = await preparePreviewMix('job-1', '{}', '{}')
    expect(result.ok && result.cached).toBe(true)
  })

  it('marks a superseded job as superseded rather than failed', async () => {
    /*
      The distinction a caller depends on. A superseded result means a newer
      request replaced this one — there is nothing wrong, nothing to report to a
      person, and nothing to publish. Treating it as a failure would put an
      error on screen every time someone edited twice quickly.
    */
    prepareResult = { ok: false, superseded: true, key: KEY }
    const result = await preparePreviewMix('job-1', '{}', '{}')
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.superseded).toBe(true)
    expect('reason' in result).toBe(false)
  })

  it('reports a real failure with its reason', async () => {
    prepareResult = { ok: false, error: 'span song could not be resolved' }
    const result = await preparePreviewMix('job-1', '{}', '{}')
    expect(result.ok).toBe(false)
    if (result.ok || result.superseded) return
    expect(result.reason).toMatch(/could not be resolved/)
  })

  it('turns unparseable output into an outcome rather than throwing', async () => {
    prepareResult = 'not json'
    const result = await preparePreviewMix('job-1', '{}', '{}')
    expect(result.ok).toBe(false)
  })
})

describe('the cache', () => {
  it('answers what key a program would produce without preparing it', () => {
    // How a caller asks "is this the mix I am already playing?" before starting
    // work — the check that stops a selection change rebuilding anything.
    expect(previewMixKey('{}', '{}')).toBe(KEY)
  })

  it('removes nothing when a sweep could not be read', () => {
    sweepResult = 'not json'
    expect(sweepPreviewMixes([KEY])).toEqual({ removed: 0, kept: 0, partials: 0, skipped: 0 })
    sweepResult = { ok: false, error: 'unparseable keep list' }
    expect(sweepPreviewMixes([KEY])).toEqual({ removed: 0, kept: 0, partials: 0, skipped: 0 })
  })

  it('reports what a sweep did when it could be read', () => {
    sweepResult = { ok: true, removed: 3, kept: 1, partials: 2, skipped: 1 }
    expect(sweepPreviewMixes([KEY])).toEqual({ removed: 3, kept: 1, partials: 2, skipped: 1 })
  })

  it('releases and counts', () => {
    expect(releasePreviewMix(KEY)).toBe(true)
    expect(previewMixLedger().count).toBe(1)
  })
})
