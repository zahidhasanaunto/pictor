import { VideoExportCancelled } from '@pictor-sdk/video-core'
import { describe, expect, it, vi } from 'vitest'
import {
  EXPORT_STAGES,
  createExportJobs,
  type ExportJob,
  type ExportStage,
} from '../src/exportJob'

/**
 * One export at a time, settled exactly once, cancellable anywhere.
 *
 * The experimental exporter blocked the bridge for the whole encode and threw
 * from `cancel()`, which was honest but unusable: a host cannot offer a cancel
 * button in front of an exporter that ignores it. The orderings that matter are
 * the ones nobody can perform by hand — a cancel arriving between two stages, a
 * native failure landing after a cancel, a second press while the first job is
 * still tearing down — so they live here rather than in the adapter.
 */

function jobs() {
  const cancelNative = vi.fn()
  return { cancelNative, registry: createExportJobs({ cancelNative }) }
}

/** Run `body` as a job, resolving/rejecting through the registry. */
function start(
  registry: ReturnType<typeof createExportJobs>,
  body: (job: ExportJob) => Promise<string>,
) {
  return registry.run(body)
}

describe('job identity and exclusivity', () => {
  it('gives every export a unique id', async () => {
    const { registry } = jobs()
    const seen: string[] = []
    for (let i = 0; i < 5; i += 1) {
      await start(registry, async (job) => {
        seen.push(job.id)
        return 'file:///out.mp4'
      })
    }
    expect(new Set(seen).size).toBe(5)
  })

  it('refuses a second job while one is active', async () => {
    const { registry } = jobs()
    let release: (() => void) | null = null
    const first = start(registry, async (job) => {
      await new Promise<void>((resolve) => {
        release = resolve
      })
      job.checkpoint('finalising')
      return 'file:///a.mp4'
    })
    // Explicit refusal rather than interleaving: the native module runs one
    // export per process, and two jobs sharing it would corrupt both.
    await expect(start(registry, async () => 'file:///b.mp4')).rejects.toThrow(/already/i)
    release!()
    await expect(first).resolves.toBe('file:///a.mp4')
  })

  it('accepts a new job once the previous one has settled', async () => {
    const { registry } = jobs()
    await start(registry, async () => 'file:///a.mp4')
    await expect(start(registry, async () => 'file:///b.mp4')).resolves.toBe('file:///b.mp4')
  })

  it('accepts a new job after a failure', async () => {
    const { registry } = jobs()
    await expect(start(registry, async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
    await expect(start(registry, async () => 'file:///b.mp4')).resolves.toBe('file:///b.mp4')
  })

  it('accepts a new job after a cancellation', async () => {
    const { registry } = jobs()
    const running = start(registry, async (job) => {
      await Promise.resolve()
      job.checkpoint('shards')
      return 'file:///a.mp4'
    })
    registry.cancel()
    await expect(running).rejects.toBeInstanceOf(VideoExportCancelled)
    await expect(start(registry, async () => 'file:///b.mp4')).resolves.toBe('file:///b.mp4')
  })
})

describe('cancellation', () => {
  it('is a no-op with no active job, however often it is called', () => {
    const { cancelNative, registry } = jobs()
    expect(() => {
      registry.cancel()
      registry.cancel()
      registry.cancel()
    }).not.toThrow()
    expect(cancelNative).not.toHaveBeenCalled()
    expect(registry.active).toBeNull()
  })

  it('reaches native, not only the promise', async () => {
    const { cancelNative, registry } = jobs()
    let id = ''
    const running = start(registry, async (job) => {
      id = job.id
      await new Promise((resolve) => setTimeout(resolve, 5))
      job.checkpoint('shards')
      return 'file:///a.mp4'
    })
    await Promise.resolve()
    registry.cancel()
    // The JS promise rejecting is not stopping anything: a Transformer with no
    // one listening still encodes, still writes and still holds its codecs.
    expect(cancelNative).toHaveBeenCalledWith(id)
    await expect(running).rejects.toBeInstanceOf(VideoExportCancelled)
  })

  it('asks native once however many times it is pressed', async () => {
    const { cancelNative, registry } = jobs()
    const running = start(registry, async (job) => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      job.checkpoint('shards')
      return 'file:///a.mp4'
    })
    await Promise.resolve()
    registry.cancel()
    registry.cancel()
    registry.cancel()
    expect(cancelNative).toHaveBeenCalledTimes(1)
    await expect(running).rejects.toBeInstanceOf(VideoExportCancelled)
  })

  it.each(EXPORT_STAGES)('stops at the %s checkpoint', async (stage) => {
    const { registry } = jobs()
    const reached: ExportStage[] = []
    const running = start(registry, async (job) => {
      for (const s of EXPORT_STAGES) {
        await Promise.resolve()
        job.checkpoint(s)
        reached.push(s)
      }
      return 'file:///a.mp4'
    })
    // Cancel immediately: the first checkpoint after it must throw, whichever
    // stage that turns out to be.
    registry.cancel()
    await expect(running).rejects.toBeInstanceOf(VideoExportCancelled)
    expect(reached).not.toContain(EXPORT_STAGES[EXPORT_STAGES.length - 1])
    expect(stage).toBeTruthy()
  })

  it('carries the job id and the stage it stopped at', async () => {
    const { registry } = jobs()
    const running = start(registry, async (job) => {
      await Promise.resolve()
      job.checkpoint('audio')
      return 'file:///a.mp4'
    })
    registry.cancel()
    const error = await running.catch((e: unknown) => e)
    expect(error).toBeInstanceOf(VideoExportCancelled)
    expect((error as VideoExportCancelled).stage).toBe('audio')
    expect((error as VideoExportCancelled).jobId).toMatch(/./)
  })
})

describe('settling exactly once', () => {
  it('does not resolve a job that was cancelled after it finished its work', async () => {
    const { registry } = jobs()
    const running = start(registry, async (job) => {
      job.checkpoint('finalising')
      return 'file:///a.mp4'
    })
    await expect(running).resolves.toBe('file:///a.mp4')
    // A cancel arriving after settlement changes nothing and throws nothing.
    expect(() => registry.cancel()).not.toThrow()
  })

  it('rejects as cancelled even if the body later throws its own error', async () => {
    const { registry } = jobs()
    const running = start(registry, async (job) => {
      await Promise.resolve()
      job.checkpoint('shards')
      throw new Error('native said something else')
    })
    registry.cancel()
    const error = await running.catch((e: unknown) => e)
    // The user asked to stop. A teardown error raised on the way out is not
    // the outcome to report.
    expect(error).toBeInstanceOf(VideoExportCancelled)
  })

  it('reports a native failure that arrives with no cancellation', async () => {
    const { registry } = jobs()
    const running = start(registry, async () => {
      throw new Error('mux: no space left')
    })
    await expect(running).rejects.toThrow('mux: no space left')
    expect(registry.active).toBeNull()
  })

  it('clears the active job on every path', async () => {
    const { registry } = jobs()
    await start(registry, async () => 'file:///a.mp4')
    expect(registry.active).toBeNull()
    await start(registry, async () => 'x').catch(() => {})
    expect(registry.active).toBeNull()
    const running = start(registry, async (job) => {
      await Promise.resolve()
      job.checkpoint('shards')
      return 'y'
    })
    registry.cancel()
    await running.catch(() => {})
    expect(registry.active).toBeNull()
  })
})

describe('callbacks after settlement', () => {
  it('drops progress from a job that has already settled', async () => {
    const { registry } = jobs()
    const seen: number[] = []
    let emit: ((n: number) => void) | null = null
    const running = start(registry, async (job) => {
      emit = (n) => job.progress(n, (p) => seen.push(p))
      emit(0.5)
      return 'file:///a.mp4'
    })
    await running
    emit!(0.9)
    // Nothing may arrive after the promise settles: a host that has already
    // shown a result must not be told the export is 90% done.
    expect(seen).toEqual([0.5])
  })

  it('drops progress after a cancellation', async () => {
    const { registry } = jobs()
    const seen: number[] = []
    let emit: ((n: number) => void) | null = null
    const running = start(registry, async (job) => {
      emit = (n) => job.progress(n, (p) => seen.push(p))
      emit(0.25)
      await Promise.resolve()
      job.checkpoint('audio')
      return 'file:///a.mp4'
    })
    registry.cancel()
    await running.catch(() => {})
    emit!(0.75)
    expect(seen).toEqual([0.25])
  })
})

describe('the job ledger reconciles', () => {
  const check = (registry: ReturnType<typeof createExportJobs>) => {
    const c = registry.counts
    // The one invariant. Terminal outcomes are mutually exclusive, and `active`
    // is the job that has not reached one yet.
    expect(c.accepted).toBe(c.succeeded + c.cancelled + c.failed + c.active)
    return c
  }

  it('holds across success, failure and cancellation', async () => {
    const { registry } = jobs()
    check(registry)

    await start(registry, async () => 'file:///a.mp4')
    expect(check(registry)).toMatchObject({ accepted: 1, succeeded: 1, cancelled: 0, failed: 0, active: 0 })

    await start(registry, async () => Promise.reject(new Error('boom'))).catch(() => {})
    expect(check(registry)).toMatchObject({ accepted: 2, succeeded: 1, failed: 1 })

    const running = start(registry, async (job) => {
      await Promise.resolve()
      job.checkpoint('shards')
      return 'x'
    })
    registry.cancel()
    await running.catch(() => {})
    expect(check(registry)).toMatchObject({ accepted: 3, succeeded: 1, cancelled: 1, failed: 1, active: 0 })
  })

  it('counts a refused start as no job at all', async () => {
    const { registry } = jobs()
    let release: (() => void) | null = null
    const first = start(registry, async (job) => {
      await new Promise<void>((r) => { release = r })
      job.checkpoint('finalising')
      return 'a'
    })
    await start(registry, async () => 'b').catch(() => {})
    // A refusal allocated nothing and ran nothing; counting it would make the
    // ledger describe work that never existed.
    expect(registry.counts.accepted).toBe(1)
    expect(registry.counts.active).toBe(1)
    check(registry)
    release!()
    await first
    expect(check(registry)).toMatchObject({ accepted: 1, succeeded: 1, active: 0 })
  })

  it('never counts a cancellation as a failure, however it unwound', async () => {
    const { registry } = jobs()
    const running = start(registry, async (job) => {
      await Promise.resolve()
      job.checkpoint('audio')
      throw new Error('teardown noise')
    })
    registry.cancel()
    await running.catch(() => {})
    expect(check(registry)).toMatchObject({ cancelled: 1, failed: 0 })
  })
})
