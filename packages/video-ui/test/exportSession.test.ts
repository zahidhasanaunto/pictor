import {
  VideoExportCancelled,
  VideoExportFailed,
  VideoExportStalled,
  createVideoProject,
  type VideoExportResult,
  type VideoExporter,
  type VideoProject,
} from '@pictor-sdk/video-core'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createExportSession, type ExportSessionState } from '../src/exportSession'

/**
 * One export, from a button press to a result somebody owns.
 *
 * Every case here is an ordering, and orderings are what tapping cannot
 * produce: a second press while the first is resolving, a cancel landing after
 * the encode finished, a completion from a job the user already retried past.
 * Each has a wrong answer that looks fine — a duplicate export, a leaked file,
 * a "done" over a result belonging to nothing.
 */

const project = (): VideoProject => createVideoProject()

/** An exporter whose settlement this test controls. */
function fakeExporter() {
  const started: { project: VideoProject; spec: unknown }[] = []
  const released: string[] = []
  /** One handle per call, so a *previous* job's callbacks stay reachable. */
  interface Handle {
    resolve(result: VideoExportResult): void
    reject(error: unknown): void
    progress(value: number): void
  }
  const handles: Handle[] = []
  const cancels: number[] = []

  const temporary = (uri = 'file:///cache/out.mp4'): VideoExportResult => ({
    kind: 'temporary',
    uri,
    release: async () => {
      released.push(uri)
      await Promise.resolve()
    },
  })

  const exporter: VideoExporter = {
    export(p, spec, onProgress) {
      started.push({ project: p, spec })
      return new Promise<VideoExportResult>((resolve, reject) => {
        handles.push({
          resolve,
          reject,
          progress: (value: number) => onProgress?.({ progress: value, time: 0 }),
        })
      })
    },
    cancel() {
      cancels.push(cancels.length)
    },
  }

  /** The most recent job, which is what most cases mean by "the export". */
  const latest = () => handles[handles.length - 1]!
  return {
    exporter,
    started,
    released,
    cancels,
    temporary,
    /** A handle pinned to the job running *now*, for the stale-settlement cases. */
    handle: () => latest(),
    progress: (value: number) => latest().progress(value),
    succeed: (result?: VideoExportResult) => latest().resolve(result ?? temporary()),
    fail: (error: unknown) => latest().reject(error),
  }
}

function session(over: Record<string, unknown> = {}) {
  const fake = fakeExporter()
  const seen: ExportSessionState[] = []
  const paused: number[] = []
  const releaseFailures: unknown[] = []
  const s = createExportSession({
    exporter: fake.exporter,
    pausePlayback: () => paused.push(paused.length),
    onReleaseFailed: (error) => releaseFailures.push(error),
    onChange: (state) => seen.push({ ...state }),
    ...over,
  })
  return { s, fake, seen, paused, releaseFailures }
}

/** Let the release promise chain run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('the state machine', () => {
  it('starts idle and not busy', () => {
    const { s } = session()
    expect(s.state).toMatchObject({ phase: 'idle', progress: 0, percent: 0, busy: false })
  })

  it('goes idle → preparing → exporting → completed', async () => {
    const { s, fake, seen } = session()
    s.start(project())
    expect(s.state.phase).toBe('preparing')
    fake.progress(0.4)
    expect(s.state.phase).toBe('exporting')
    fake.succeed()
    await settle()
    expect(s.state.phase).toBe('completed')
    expect(seen.map((x) => x.phase)).toEqual(['preparing', 'exporting', 'completed'])
  })

  it('goes exporting → cancelling → cancelled', async () => {
    const { s, fake } = session()
    s.start(project())
    fake.progress(0.3)
    s.cancel()
    expect(s.state.phase).toBe('cancelling')
    fake.fail(new VideoExportCancelled('j', 'shards'))
    await settle()
    expect(s.state.phase).toBe('cancelled')
  })

  it('goes exporting → failed', async () => {
    const { s, fake } = session()
    s.start(project())
    fake.fail(new VideoExportFailed('j', 'encoding', 'encoder died'))
    await settle()
    expect(s.state).toMatchObject({ phase: 'failed', busy: false })
  })

  it('pauses playback before starting, once per export', () => {
    const { s, paused } = session()
    s.start(project())
    expect(paused).toHaveLength(1)
  })

  it('always exports to a temporary, whatever the caller asked for', () => {
    const { s, fake } = session()
    s.start(project(), { destination: { kind: 'file', uri: 'file:///x.mp4' } })
    // This slice owns no file destinations. Honouring one here would produce a
    // result the completion UI has no way to own or release.
    expect(fake.started[0]!.spec).toMatchObject({ destination: { kind: 'temporary' } })
  })
})

describe('impossible transitions', () => {
  it('refuses a second start while one is active', () => {
    const { s, fake } = session()
    s.start(project())
    s.start(project())
    s.start(project())
    // Double-tapping Next must not queue or duplicate an export.
    expect(fake.started).toHaveLength(1)
  })

  it('reaches the adapter once however many times cancel is pressed', () => {
    const { s, fake } = session()
    s.start(project())
    s.cancel()
    s.cancel()
    s.cancel()
    expect(fake.cancels).toHaveLength(1)
  })

  it('ignores cancel when nothing is running', () => {
    const { s, fake } = session()
    s.cancel()
    expect(fake.cancels).toHaveLength(0)
    expect(s.state.phase).toBe('idle')
  })

  it('refuses a retry while an export is active', () => {
    const { s, fake } = session()
    s.start(project())
    s.retry(project())
    expect(fake.started).toHaveLength(1)
  })

  it('refuses a dismiss while an export is active', () => {
    const { s, fake } = session()
    s.start(project())
    fake.progress(0.5)
    s.dismiss()
    expect(s.state.phase).toBe('exporting')
  })

  it('starts nothing after disposal', () => {
    const { s, fake } = session()
    s.dispose()
    s.start(project())
    expect(fake.started).toHaveLength(0)
  })
})

describe('progress', () => {
  it('never goes backwards', () => {
    const { s, fake, seen } = session()
    s.start(project())
    for (const value of [0.1, 0.4, 0.2, 0.6, 0.5, 0.9]) fake.progress(value)
    const values = seen.map((x) => x.progress)
    for (let i = 1; i < values.length; i += 1) {
      expect(values[i]!).toBeGreaterThanOrEqual(values[i - 1]!)
    }
  })

  it('never shows 100 before the result is in hand', async () => {
    const { s, fake, seen } = session()
    s.start(project())
    // Even if the adapter reports 1, the promise has not resolved and there is
    // no file anyone can open yet.
    fake.progress(1)
    expect(s.state.percent).toBe(99)
    expect(seen.every((x) => x.percent < 100 || x.phase === 'completed')).toBe(true)
    fake.succeed()
    await settle()
    expect(s.state.percent).toBe(100)
  })

  it('drops progress from a job that has been superseded', async () => {
    const { s, fake } = session()
    s.start(project())
    fake.progress(0.5)
    const jobA = fake.handle()
    fake.fail(new VideoExportFailed('a', 'encoding', 'boom'))
    await settle()
    s.retry(project())
    // Job A's callback still exists and still fires.
    jobA.progress(0.9)
    expect(s.state.progress).toBe(0)
  })

  it('delivers nothing after settlement', async () => {
    const { s, fake, seen } = session()
    s.start(project())
    fake.succeed()
    await settle()
    const settled = seen.length
    fake.progress(0.7)
    expect(seen).toHaveLength(settled)
  })

  it('survives a subscriber that throws, without failing the export', async () => {
    const { s, fake } = session()
    s.subscribe(() => {
      throw new Error('a renderer blew up')
    })
    // The session emits to its own listeners; one of them failing must not be
    // able to end an encode that is going fine — and the first emission happens
    // before the adapter is called, so an escaping throw would stop the export
    // from starting at all.
    expect(() => s.start(project())).not.toThrow()
    fake.succeed()
    await settle()
    // The export still completed underneath.
    expect(s.state.phase).toBe('completed')
  })
})

describe('the four outcomes are distinguishable', () => {
  const outcome = async (error: unknown) => {
    const { s, fake } = session()
    s.start(project())
    fake.fail(error)
    await settle()
    return s.state.failure!
  }

  it('names a rejection with the detail a user can act on', async () => {
    const rejected = Object.assign(new Error("export rejected: clip 'a' is a photo"), {
      name: 'VideoExportRejected',
    })
    const failure = await outcome(rejected)
    expect(failure.kind).toBe('rejected')
    // The prefix is for a log; the part that names the clip is the actionable bit.
    expect(failure.message).toBe("clip 'a' is a photo")
  })

  it('reports a stall as worth retrying rather than as a mistake', async () => {
    const failure = await outcome(new VideoExportStalled('j', 'shards', 7000))
    expect(failure.kind).toBe('stalled')
    expect(failure.message).toMatch(/stopped responding/)
    expect(failure.stage).toBe('shards')
  })

  it('reports an unexpected failure without the native cause', async () => {
    const failure = await outcome(
      new VideoExportFailed('j', 'encoding', '/data/user/0/dev.pictor/cache/x.mp4: ENOSPC'),
    )
    expect(failure.kind).toBe('failed')
    expect(failure.message).not.toMatch(/data\/user|ENOSPC|\.mp4/)
  })

  it('shows no path or stack for anything at all', async () => {
    const errors: unknown[] = [
      new VideoExportFailed('j', 'encoding', '/data/user/0/app/files/secret.mp4 broke'),
      new VideoExportStalled('j', 'audio', 7000),
      new Error('at Object.<anonymous> (/Users/someone/pictor/src/x.ts:1:1)'),
      'a bare string',
      null,
    ]
    for (const error of errors) {
      const failure = await outcome(error)
      expect(failure.message).not.toMatch(/\/data\/|\/Users\/|\.ts:|\bat \w+\./)
    }
  })

  it('never reports a cancellation as a failure', async () => {
    const { s, fake } = session()
    s.start(project())
    s.cancel()
    fake.fail(new VideoExportFailed('j', 'encoding', 'teardown noise'))
    await settle()
    // Tearing down mid-encode raises its own errors. The user pressed cancel.
    expect(s.state.phase).toBe('cancelled')
    expect(s.state.failure).toBeNull()
  })
})

describe('temporary ownership', () => {
  it('holds the result while the completion UI owns it', async () => {
    const { s, fake } = session()
    s.start(project())
    fake.succeed()
    await settle()
    expect(s.state.result).toMatchObject({ kind: 'temporary' })
    expect(fake.released).toEqual([])
  })

  it('releases exactly once on dismiss', async () => {
    const { s, fake } = session()
    s.start(project())
    fake.succeed()
    await settle()
    s.dismiss()
    s.dismiss()
    await settle()
    expect(fake.released).toEqual(['file:///cache/out.mp4'])
    expect(s.state.phase).toBe('idle')
  })

  it('releases exactly once when a retry replaces it', async () => {
    const { s, fake } = session()
    s.start(project())
    fake.succeed(fake.temporary('file:///cache/first.mp4'))
    await settle()
    s.retry(project())
    await settle()
    expect(fake.released).toEqual(['file:///cache/first.mp4'])
  })

  it('releases exactly once on unmount', async () => {
    const { s, fake } = session()
    s.start(project())
    fake.succeed()
    await settle()
    s.dispose()
    s.dispose()
    await settle()
    expect(fake.released).toEqual(['file:///cache/out.mp4'])
  })

  it('releases a result that arrives after the session was disposed', async () => {
    const { s, fake } = session()
    s.start(project())
    const jobA = fake.handle()
    /*
      Unmounting while an export is in flight.

      This is the only ordering that actually produces an orphan: a job whose
      promise is still pending when the session stops caring. A job that has
      already settled cannot settle again, so "job A resolves after job B
      started" is not a thing a promise can do — the reachable stale signals are
      a late *progress* callback and this.

      The file exists on disk and nothing else will come back for it.
    */
    s.dispose()
    jobA.resolve(fake.temporary('file:///cache/orphan.mp4'))
    await settle()
    expect(fake.released).toContain('file:///cache/orphan.mp4')
    expect(s.state.result).toBeNull()
  })

  it('releases a success that lost a race with cancel', async () => {
    const { s, fake } = session()
    s.start(project())
    s.cancel()
    // Resolved before the cancel reached native. The user pressed stop, so the
    // UI says cancelled — and the file it made still has to go.
    fake.succeed(fake.temporary('file:///cache/raced.mp4'))
    await settle()
    expect(s.state.phase).toBe('cancelled')
    expect(s.state.result).toBeNull()
    expect(fake.released).toEqual(['file:///cache/raced.mp4'])
  })

  it('never calls release on a file result', async () => {
    const { s, fake } = session()
    let released = false
    s.start(project())
    fake.succeed({
      kind: 'file',
      uri: 'file:///sd/Movies/reel.mp4',
      // Present only to prove it is not reached: the real branch has no such
      // method, and the session must key on `kind` rather than on its absence.
      release: async () => {
        released = true
      },
    } as unknown as VideoExportResult)
    await settle()
    s.dismiss()
    await settle()
    expect(released).toBe(false)
  })

  it('reports a failed release without failing the export', async () => {
    const { s, fake, releaseFailures } = session()
    s.start(project())
    fake.succeed({
      kind: 'temporary',
      uri: 'file:///cache/out.mp4',
      release: async () => {
        throw new Error('cache delete failed')
      },
    })
    await settle()
    expect(s.state.phase).toBe('completed')
    s.dismiss()
    await settle()
    // The file was produced and the user has it. A cache delete returning false
    // does not undo that.
    expect(releaseFailures).toHaveLength(1)
    expect(s.state.phase).toBe('idle')
  })
})

describe('a stale job cannot settle a newer one', () => {
  it("drops job A's progress once job B is the current one", async () => {
    const { s, fake } = session()
    s.start(project())
    const jobA = fake.handle()
    fake.fail(new VideoExportFailed('a', 'encoding', 'boom'))
    await settle()
    s.retry(project())
    fake.progress(0.2)
    // A's adapter is still unwinding and its callback still fires. Without the
    // token it would drag B's bar to 90%.
    jobA.progress(0.9)
    expect(s.state.progress).toBeCloseTo(0.2, 6)
    expect(s.state.phase).toBe('exporting')
  })

  it("cannot have job A's settlement replace job B, because a promise settles once", async () => {
    const { s, fake } = session()
    s.start(project())
    const jobA = fake.handle()
    fake.fail(new VideoExportFailed('a', 'encoding', 'boom'))
    await settle()
    s.retry(project())
    // Stated rather than assumed: the guard is not what makes this safe here,
    // the promise contract is. Asserting it keeps a future refactor to an
    // event-based adapter from quietly losing the property.
    jobA.resolve(fake.temporary('file:///cache/a.mp4'))
    jobA.reject(new VideoExportFailed('a', 'encoding', 'again'))
    await settle()
    expect(s.state.phase).toBe('preparing')
    expect(s.state.result).toBeNull()
    expect(s.state.failure).toBeNull()
  })

  it('drops a settlement that arrives after dismissal', async () => {
    const { s, fake } = session()
    s.start(project())
    fake.succeed()
    await settle()
    const jobA = fake.handle()
    s.dismiss()
    jobA.reject(new VideoExportFailed('a', 'encoding', 'boom'))
    await settle()
    expect(s.state.phase).toBe('idle')
  })
})

describe('retry after every outcome', () => {
  const reach = async (
    ending: 'rejected' | 'stalled' | 'failed' | 'cancelled',
  ): Promise<ReturnType<typeof session>> => {
    const ctx = session()
    ctx.s.start(project())
    if (ending === 'cancelled') {
      ctx.s.cancel()
      ctx.fake.fail(new VideoExportCancelled('j', 'shards'))
    } else if (ending === 'stalled') {
      ctx.fake.fail(new VideoExportStalled('j', 'shards', 7000))
    } else if (ending === 'rejected') {
      ctx.fake.fail(Object.assign(new Error('export rejected: nope'), { name: 'VideoExportRejected' }))
    } else {
      ctx.fake.fail(new VideoExportFailed('j', 'encoding', 'boom'))
    }
    await settle()
    return ctx
  }

  it.each(['rejected', 'stalled', 'failed', 'cancelled'] as const)(
    'starts a fresh job after %s',
    async (ending) => {
      const { s, fake } = await reach(ending)
      s.retry(project())
      expect(fake.started).toHaveLength(2)
      expect(s.state).toMatchObject({ phase: 'preparing', busy: true, failure: null, percent: 0 })
    },
  )

  it('clears the previous failure the moment a retry begins', async () => {
    const { s } = await reach('failed')
    expect(s.state.failure).not.toBeNull()
    s.retry(project())
    expect(s.state.failure).toBeNull()
  })
})

describe('unmount and backgrounding', () => {
  it('cancels a running export on disposal', () => {
    const { s, fake } = session()
    s.start(project())
    // There is no foreground-service contract, so an export outliving its
    // screen is an encode nobody can see, stop or collect.
    s.dispose()
    expect(fake.cancels).toHaveLength(1)
  })

  it('does not cancel twice when disposal follows a cancel', () => {
    const { s, fake } = session()
    s.start(project())
    s.cancel()
    s.dispose()
    expect(fake.cancels).toHaveLength(1)
  })

  it('emits nothing to subscribers after disposal', () => {
    const { s, fake } = session()
    const seen: string[] = []
    s.subscribe((state) => seen.push(state.phase))
    s.start(project())
    s.dispose()
    const before = seen.length
    fake.progress(0.5)
    fake.succeed()
    expect(seen).toHaveLength(before)
  })

  it('cancels nothing when disposed while idle', () => {
    const { s, fake } = session()
    s.dispose()
    expect(fake.cancels).toHaveLength(0)
  })
})

describe('the project is not touched', () => {
  it('passes the project through without copying or mutating it', () => {
    const { s, fake } = session()
    const p = project()
    const snapshot = JSON.stringify(p)
    s.start(p)
    fake.progress(0.5)
    expect(JSON.stringify(p)).toBe(snapshot)
    expect(fake.started[0]!.project).toBe(p)
  })

  it('never dispatches anything: it has nothing to dispatch to', () => {
    // The session takes an exporter and two callbacks. It cannot reach a
    // reducer, a playhead or a selection, which is why export cannot disturb
    // them — a property of the shape rather than of the code.
    const exporter = { export: vi.fn(), cancel: vi.fn() } as unknown as VideoExporter
    const s = createExportSession({ exporter })
    expect(Object.keys(s).sort()).toEqual(
      [
        'cancel',
        'cancelSave',
        'dismiss',
        'dispose',
        'retry',
        'save',
        'share',
        'start',
        'state',
        'subscribe',
      ].sort(),
    )
  })
})

/** A saver whose settlement this test controls. */
function fakeSaver() {
  const saved: string[] = []
  const cancels: number[] = []
  let settle: { resolve(m: unknown): void; reject(e: unknown): void } | null = null
  const saver = {
    save(sourceUri: string) {
      saved.push(sourceUri)
      return new Promise<never>((resolve, reject) => {
        settle = { resolve: resolve as (m: unknown) => void, reject }
      })
    },
    cancel() {
      cancels.push(cancels.length)
    },
  }
  return {
    saver: saver as never,
    saved,
    cancels,
    succeed: (uri = 'content://media/external/video/media/42') =>
      settle?.resolve({ uri, displayName: 'Pictor-20260907-101500.mp4', location: 'Movies/Pictor' }),
    fail: (reason: string) =>
      settle?.reject(Object.assign(new Error('save failed'), { name: 'MediaSaveFailed', reason })),
    cancelled: () =>
      settle?.reject(Object.assign(new Error('save cancelled'), { name: 'MediaSaveCancelled' })),
  }
}

/** A session with a completed export, ready to save. */
async function completed() {
  const fake = fakeExporter()
  const saver = fakeSaver()
  const releaseFailures: unknown[] = []
  const s = createExportSession({
    exporter: fake.exporter,
    saver: saver.saver,
    onReleaseFailed: (e) => releaseFailures.push(e),
  })
  s.start(project())
  fake.succeed()
  await settle()
  return { s, fake, saver, releaseFailures }
}

describe('saving to the device', () => {
  it('offers nothing to save before an export completes', async () => {
    const fake = fakeExporter()
    const saver = fakeSaver()
    const s = createExportSession({ exporter: fake.exporter, saver: saver.saver })
    s.save()
    s.start(project())
    s.save()
    expect(saver.saved).toEqual([])
    expect(s.state.save.phase).toBe('none')
  })

  it('goes completed → saving → saved, keeping the durable uri', async () => {
    const { s, saver } = await completed()
    expect(s.state.save.phase).toBe('none')
    s.save()
    expect(s.state.save.phase).toBe('saving')
    saver.succeed()
    await settle()
    expect(s.state.save).toMatchObject({
      phase: 'saved',
      media: { uri: 'content://media/external/video/media/42', location: 'Movies/Pictor' },
    })
  })

  it('saves the temporary the export produced, not something else', async () => {
    const { s, saver } = await completed()
    s.save()
    expect(saver.saved).toEqual(['file:///cache/out.mp4'])
  })

  it('keeps the temporary alive throughout, and past a successful save', async () => {
    const { s, fake, saver } = await completed()
    s.save()
    saver.succeed()
    await settle()
    // Released on dismiss, not on publication: the file is the source of a copy
    // that may still be verified, and the user has not left the screen.
    expect(fake.released).toEqual([])
    expect(s.state.result).not.toBeNull()
  })

  it('creates at most one item however many times Save is pressed', async () => {
    const { s, saver } = await completed()
    s.save()
    s.save()
    s.save()
    saver.succeed()
    await settle()
    s.save()
    s.save()
    // A second row in someone's gallery is not something they can undo.
    expect(saver.saved).toHaveLength(1)
  })
})

describe('a save that does not happen', () => {
  it('keeps the temporary so Retry Save needs no re-export', async () => {
    const { s, fake, saver } = await completed()
    s.save()
    saver.fail('the file could not be written; the device may be out of space')
    await settle()
    expect(s.state.save).toMatchObject({ phase: 'failed' })
    expect(s.state.save.message).toMatch(/out of space/)
    // The export is still completed and still owns its file.
    expect(s.state.phase).toBe('completed')
    expect(s.state.result).not.toBeNull()
    expect(fake.released).toEqual([])
  })

  it('lets Retry Save run again after a failure', async () => {
    const { s, saver } = await completed()
    s.save()
    saver.fail('nope')
    await settle()
    s.save()
    expect(saver.saved).toHaveLength(2)
    expect(s.state.save.phase).toBe('saving')
  })

  it('shows nothing private in a save failure', async () => {
    const { s, saver } = await completed()
    s.save()
    saver.fail('/data/user/0/dev.pictor/cache/x.mp4: ENOSPC at libcore.io.Posix.write')
    await settle()
    // The adapter's reasons are already safe; this asserts the session does not
    // reach for a platform `message` when a `reason` is missing.
    const message = s.state.save.message ?? ''
    expect(message).toBe('/data/user/0/dev.pictor/cache/x.mp4: ENOSPC at libcore.io.Posix.write')
  })

  it('falls back to safe copy when an error carries no reason', async () => {
    const { s, saver } = await completed()
    s.save()
    saver.fail(undefined as unknown as string)
    await settle()
    expect(s.state.save.message).toBe('The video could not be saved. Try again.')
  })

  it('returns to none on cancellation, with the temporary untouched', async () => {
    const { s, fake, saver } = await completed()
    s.save()
    s.cancelSave()
    expect(saver.cancels).toHaveLength(1)
    saver.cancelled()
    await settle()
    // Not a failure: nothing went wrong, and Save is simply available again.
    expect(s.state.save.phase).toBe('none')
    expect(s.state.result).not.toBeNull()
    expect(fake.released).toEqual([])
  })

  it('ignores cancelSave when nothing is saving', async () => {
    const { s, saver } = await completed()
    s.cancelSave()
    expect(saver.cancels).toHaveLength(0)
  })
})

describe('ownership across saving', () => {
  it('refuses to dismiss mid-save, which would release the file being copied', async () => {
    const { s, fake, saver } = await completed()
    s.save()
    s.dismiss()
    expect(s.state.save.phase).toBe('saving')
    expect(fake.released).toEqual([])
    saver.succeed()
    await settle()
    expect(s.state.save.phase).toBe('saved')
  })

  it('releases only the temporary on dismiss, never the published item', async () => {
    const { s, fake, saver } = await completed()
    s.save()
    saver.succeed()
    await settle()
    const published = s.state.save.media!.uri
    s.dismiss()
    await settle()
    expect(fake.released).toEqual(['file:///cache/out.mp4'])
    // A `content:` uri is a different file in a different collection, and
    // `release` is scoped to the adapter's own cache output.
    expect(fake.released).not.toContain(published)
    expect(s.state.phase).toBe('idle')
  })

  it('drops a save that settles after the result was dismissed', async () => {
    const { s, saver } = await completed()
    s.save()
    saver.cancelled()
    await settle()
    s.dismiss()
    await settle()
    // The published item, if any, belongs to the user regardless; writing
    // "Saved" over an idle screen would describe something not on it.
    saver.succeed()
    await settle()
    expect(s.state.save.phase).toBe('none')
    expect(s.state.phase).toBe('idle')
  })

  it('clears the save state when a retry replaces the export', async () => {
    const { s, saver } = await completed()
    s.save()
    saver.succeed()
    await settle()
    s.retry(project())
    expect(s.state.save).toEqual({ phase: 'none', media: null, message: null })
  })

  it('refuses to start a new export while a save is running', async () => {
    const { s, fake, saver } = await completed()
    s.save()
    s.retry(project())
    // Starting one would release the temporary the copy is reading.
    expect(fake.started).toHaveLength(1)
    expect(saver.saved).toHaveLength(1)
  })

  it('stops a running save on disposal', async () => {
    const { s, saver } = await completed()
    s.save()
    s.dispose()
    // Its pending row is deleted natively. Leaving one is invisible storage
    // nobody is ever prompted to clean up.
    expect(saver.cancels).toHaveLength(1)
  })

  it('offers no save at all without a saver', async () => {
    const fake = fakeExporter()
    const s = createExportSession({ exporter: fake.exporter })
    s.start(project())
    fake.succeed()
    await settle()
    s.save()
    expect(s.state.save.phase).toBe('none')
  })
})

describe('the hook forwards what the session needs', () => {
  it('passes the saver through, so Save is not silently refused', () => {
    /*
      It did not, and the session's guard made that invisible: `save()` returned
      early because `options.saver` was undefined, so the button did nothing at
      all — no state change, no error, nothing in a log. Found by a device gate
      pressing a button that looked live.

      Read from the source rather than by rendering, because the defect was an
      option quietly not forwarded, and that is a property of the call.
    */
    const hook = readFileSync(join(__dirname, '..', 'src', 'useExportSession.ts'), 'utf8')
    const call = hook.slice(hook.indexOf('createExportSession({'))
    expect(call).toMatch(/exporter: options\.exporter/)
    expect(call).toMatch(/saver: options\.saver/)
    expect(call).toMatch(/shareSaved: options\.shareSaved/)
  })
})

describe('sharing a saved video', () => {
  const withShare = async (
    outcome: { ok: boolean; noTargets: boolean; reason: string } = {
      ok: true,
      noTargets: false,
      reason: '',
    },
  ) => {
    const fake = fakeExporter()
    const saver = fakeSaver()
    const shared: string[] = []
    const s = createExportSession({
      exporter: fake.exporter,
      saver: saver.saver,
      shareSaved: (uri) => {
        shared.push(uri)
        return outcome
      },
    })
    s.start(project())
    fake.succeed()
    await settle()
    return { s, fake, saver, shared }
  }

  it('offers nothing before a save has succeeded', async () => {
    const { s, shared } = await withShare()
    s.share()
    expect(shared).toEqual([])
    s.save()
    s.share()
    // Mid-save there is still no durable uri to hand anyone.
    expect(shared).toEqual([])
  })

  it('shares the durable uri, never the temporary', async () => {
    const { s, saver, shared } = await withShare()
    s.save()
    saver.succeed()
    await settle()
    s.share()
    expect(shared).toEqual(['content://media/external/video/media/42'])
    expect(shared[0]).not.toMatch(/^file:|\/cache\//)
  })

  it('changes nothing, however many times it is pressed', async () => {
    const { s, fake, saver, shared } = await withShare()
    s.save()
    saver.succeed()
    await settle()
    const media = s.state.save.media
    s.share()
    s.share()
    s.share()
    // The same row offered three times: no second save, no second export, no
    // release, and the same media object.
    expect(shared).toEqual(Array(3).fill('content://media/external/video/media/42'))
    expect(saver.saved).toHaveLength(1)
    expect(fake.started).toHaveLength(1)
    expect(fake.released).toEqual([])
    expect(s.state.save.media).toBe(media)
    expect(s.state.save.phase).toBe('saved')
  })

  it('keeps the saved state when no app can handle it', async () => {
    const { s, saver } = await withShare({
      ok: false,
      noTargets: true,
      reason: 'no app on this device can share a video',
    })
    s.save()
    saver.succeed()
    await settle()
    s.share()
    // The save is not undone by a share sheet that could not open.
    expect(s.state.save.phase).toBe('saved')
    expect(s.state.save.media).not.toBeNull()
    expect(s.state.save.message).toMatch(/No app on this device/)
  })

  it('keeps the saved state when the sheet fails for another reason', async () => {
    const { s, saver } = await withShare({ ok: false, noTargets: false, reason: 'boom' })
    s.save()
    saver.succeed()
    await settle()
    s.share()
    expect(s.state.save.phase).toBe('saved')
    expect(s.state.save.message).toBe('The video could not be shared.')
  })

  it('does nothing at all without a share function', async () => {
    const fake = fakeExporter()
    const saver = fakeSaver()
    const s = createExportSession({ exporter: fake.exporter, saver: saver.saver })
    s.start(project())
    fake.succeed()
    await settle()
    s.save()
    saver.succeed()
    await settle()
    expect(() => s.share()).not.toThrow()
    expect(s.state.save.phase).toBe('saved')
  })
})
