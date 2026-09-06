import { describe, expect, it, vi } from 'vitest'

/**
 * Saving into the device's collection, at the boundary.
 *
 * The insert / stream / verify / publish sequence is native — that is where the
 * descriptors and the cancellation are. What is testable here is the contract
 * around it: a failure produces a typed error and no uri, a cancellation is not
 * a failure, and two saves of one export cannot both run.
 */

let nativeResult: Record<string, unknown> = { ok: true, uri: 'content://media/1', displayName: 'a.mp4', location: 'Movies/Pictor' }
const calls: { jobId: string; source: string }[] = []
const cancels: string[] = []
let sweepResult: Record<string, unknown> = { ok: true, swept: 0, inspected: 0 }
let hold: (() => void) | null = null

vi.mock('../src/NativePictorVideo', () => ({
  default: {
    mediaSaveAsync: async (jobId: string, source: string) => {
      calls.push({ jobId, source })
      if (hold) await new Promise<void>((resolve) => { hold = resolve })
      return JSON.stringify(nativeResult)
    },
    mediaSaveCancel: (jobId: string) => {
      cancels.push(jobId)
      return JSON.stringify({ ok: true, stopped: true })
    },
    mediaSaveSweepPending: () => JSON.stringify(sweepResult),
  },
}))

const { createMediaStoreSaver, sweepPendingMediaSaves, MediaSaveCancelled, MediaSaveFailed } =
  await import('../src/mediaStore')

describe('a successful save', () => {
  it('returns a durable uri, a name and a place', async () => {
    const saved = await createMediaStoreSaver().save('/cache/out.mp4')
    expect(saved).toEqual({
      uri: 'content://media/1',
      displayName: 'a.mp4',
      location: 'Movies/Pictor',
    })
  })
})

describe('failure and cancellation are different things', () => {
  it('reports a cancellation as its own type, not as a failure', async () => {
    nativeResult = { ok: false, cancelled: true, error: 'cancelled' }
    const error = await createMediaStoreSaver()
      .save('/cache/out.mp4')
      .catch((e: unknown) => e)
    // A user who stopped a save has not hit a problem.
    expect(error).toBeInstanceOf(MediaSaveCancelled)
  })

  it('reports a failure with the safe reason and no uri', async () => {
    nativeResult = { ok: false, error: 'the file could not be written; the device may be out of space' }
    const error = (await createMediaStoreSaver()
      .save('/cache/out.mp4')
      .catch((e: unknown) => e)) as InstanceType<typeof MediaSaveFailed>
    expect(error).toBeInstanceOf(MediaSaveFailed)
    expect(error.reason).toMatch(/out of space/)
    expect(error.message).not.toMatch(/\/cache|\/data|content:/)
  })

  it('refuses a result that claims success without a uri', async () => {
    // A malformed payload must not become a `SavedMedia` with an empty uri that
    // a host would then try to open.
    nativeResult = { ok: true }
    await expect(createMediaStoreSaver().save('/cache/out.mp4')).rejects.toBeInstanceOf(MediaSaveFailed)
  })
})

describe('one item per export', () => {
  it('refuses a concurrent save rather than inserting twice', async () => {
    nativeResult = { ok: true, uri: 'content://media/2', displayName: 'b.mp4', location: 'Movies/Pictor' }
    const saver = createMediaStoreSaver()
    hold = () => {}
    const first = saver.save('/cache/out.mp4')
    // Double-tapping Save must not produce two rows in the user's gallery.
    await expect(saver.save('/cache/out.mp4')).rejects.toThrow(/already running/)
    hold?.()
    hold = null
    await first
    expect(calls.filter((c) => c.source === '/cache/out.mp4').length).toBeGreaterThan(0)
  })

  it('accepts a retry once the first has settled', async () => {
    nativeResult = { ok: false, error: 'nope' }
    const saver = createMediaStoreSaver()
    await saver.save('/cache/out.mp4').catch(() => {})
    nativeResult = { ok: true, uri: 'content://media/3', displayName: 'c.mp4', location: 'Movies/Pictor' }
    await expect(saver.save('/cache/out.mp4')).resolves.toMatchObject({ uri: 'content://media/3' })
  })
})

describe('cancel', () => {
  it('is a no-op when nothing is saving', () => {
    const before = cancels.length
    createMediaStoreSaver().cancel()
    // A stray press must not reach a save that has already settled, or a
    // different one that started since.
    expect(cancels).toHaveLength(before)
  })
})

describe('the startup sweep', () => {
  it('reports what it removed', () => {
    sweepResult = { ok: true, swept: 2, inspected: 5, skipped: 3 }
    // `skipped` is what shows the predicate discriminates rather than matching
    // everything it is shown.
    expect(sweepPendingMediaSaves()).toEqual({ swept: 2, inspected: 5, skipped: 3 })
  })
})
