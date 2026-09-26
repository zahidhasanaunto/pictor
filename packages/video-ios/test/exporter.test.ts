import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  VideoExportCancelled,
  VideoExportFailed,
  VideoExportStalled,
  createVideoClip,
  createVideoProject,
} from '@pictor-sdk/video-core'

/**
 * The native module, faked.
 *
 * Mocked at `react-native` rather than at `./native` so the real
 * `nativeVideoIos()` — including its `TurboModuleRegistry.get` lookup and its
 * "not installed" branch — is the code under test.
 */
const native = {
  openComposition: vi.fn(),
  startExport: vi.fn(),
  exportStatus: vi.fn(),
  cancelExport: vi.fn(),
  disposeExport: vi.fn(),
  close: vi.fn(),
}
vi.mock('react-native', () => ({
  TurboModuleRegistry: { get: () => native },
}))

const { createIosVideoExporter, VideoExportRejected } = await import('../src/exporter')

const project = () =>
  createVideoProject({
    clips: [
      createVideoClip('video', '/a.mp4', { duration: 2_000_000 }, { id: 'a' }),
      createVideoClip('video', '/b.mp4', { duration: 2_000_000 }, { id: 'b', speed: 2 }),
    ],
  })

const exporter = () =>
  createIosVideoExporter({
    resolveSource: (source) => (typeof source === 'string' ? source : null),
    progressPollMs: 1,
    stallGraceMs: 40,
  })

/** Statuses the fake returns, in order; the last one repeats. */
function statuses(...rows: Record<string, unknown>[]) {
  let index = 0
  native.exportStatus.mockImplementation(() => {
    const row = rows[Math.min(index++, rows.length - 1)]
    return JSON.stringify({
      state: 'exporting',
      progress: 0,
      error: '',
      path: '/out.mp4',
      bytes: 0,
      ...row,
    })
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  native.openComposition.mockReturnValue(
    JSON.stringify({ ok: true, handle: 'h1', durationUs: 3_000_000 }),
  )
  native.startExport.mockReturnValue(JSON.stringify({ ok: true, exportId: 'e1', path: '/out.mp4' }))
})

describe('createIosVideoExporter', () => {
  it('reports progress against the composition duration and returns a temporary', async () => {
    statuses({ progress: 0.5, bytes: 10 }, { state: 'completed', progress: 1 })
    const seen: number[] = []
    const result = await exporter().export(project(), {}, (p) => seen.push(p.time))

    expect(result).toMatchObject({ kind: 'temporary', uri: 'file:///out.mp4' })
    expect(seen).toEqual([1_500_000, 3_000_000])
    // Still registered: a temporary is the adapter's until the host releases it.
    expect(native.disposeExport).not.toHaveBeenCalled()
    expect(native.close).toHaveBeenCalledWith('h1')
  })

  it('releases a temporary by disposing its own export, and only that', async () => {
    statuses({ state: 'completed', progress: 1 })
    const result = await exporter().export(project(), {})
    if (result.kind !== 'temporary') throw new Error('expected a temporary')

    await result.release()
    expect(native.disposeExport).toHaveBeenCalledWith('e1', false)
    await result.release()
    expect(native.disposeExport).toHaveBeenCalledTimes(2)
  })

  it('hands a file destination straight to the caller and keeps nothing', async () => {
    statuses({ state: 'completed', progress: 1, path: '/Docs/out.mp4' })
    const result = await exporter().export(project(), {
      destination: { kind: 'file', uri: 'file:///Docs/out.mp4', overwrite: true },
    })

    expect(result).toEqual({ kind: 'file', uri: 'file:///Docs/out.mp4' })
    expect(native.disposeExport).toHaveBeenCalledWith('e1', true)
    expect(JSON.parse(String(native.startExport.mock.calls[0]?.[1]))).toMatchObject({
      path: '/Docs/out.mp4',
      overwrite: true,
    })
  })

  it('refuses a project before touching native when a clip cannot be opened', async () => {
    const broken = createVideoProject({ clips: [createVideoClip('photo', '/p.jpg')] })
    await expect(exporter().export(broken, {})).rejects.toBeInstanceOf(VideoExportRejected)
    expect(native.openComposition).not.toHaveBeenCalled()
  })

  it("carries the platform's own reason, not just that it failed", async () => {
    statuses({ state: 'failed', error: "could not write (disk full; code -11800)" })
    await expect(exporter().export(project(), {})).rejects.toMatchObject({
      name: 'VideoExportFailed',
      cause: "could not write (disk full; code -11800)",
      // It never got past waiting, so that is where it failed.
      stage: 'waiting',
    })
    // Nothing is left that a caller could mistake for a result.
    expect(native.disposeExport).toHaveBeenCalledWith('e1', false)
  })

  it('reports the stage it was interrupted at, not the state it ended in', async () => {
    statuses(
      { state: 'exporting', progress: 0.4, bytes: 10 },
      { state: 'failed', error: 'the encoder stopped' },
    )
    // "failed during failed" and "cancelled during cancelled" say nothing; the
    // contract's stage is the lifecycle point the work had reached.
    await expect(exporter().export(project(), {})).rejects.toMatchObject({
      stage: 'exporting',
    })
  })

  it('rejects a cancellation as a cancellation, not as a failure', async () => {
    statuses({ state: 'cancelled' })
    const error = await exporter().export(project(), {}).catch((e) => e)
    expect(error).toBeInstanceOf(VideoExportCancelled)
    expect(error).not.toBeInstanceOf(VideoExportFailed)
    expect(String(error)).not.toMatch(/during cancelled/)
  })

  it('stops a running export when the host cancels between polls', async () => {
    statuses({ progress: 0.2, bytes: 1 }, { progress: 0.4, bytes: 2 })
    const job = exporter()
    const promise = job.export(project(), {}, (p) => {
      if (p.progress >= 0.4) job.cancel()
    })
    await expect(promise).rejects.toBeInstanceOf(VideoExportCancelled)
    expect(native.cancelExport).toHaveBeenCalledWith('e1')
  })

  it('calls a silent encoder stalled once neither counter has moved', async () => {
    statuses({ progress: 0.3, bytes: 99 })
    const error = await exporter().export(project(), {}).catch((e) => e)
    expect(error).toBeInstanceOf(VideoExportStalled)
    expect((error as VideoExportStalled).idleMs).toBeGreaterThanOrEqual(40)
    expect(native.cancelExport).toHaveBeenCalledWith('e1')
  })

  it('does not call a slow segment stalled while the file is still growing', async () => {
    let bytes = 0
    native.exportStatus.mockImplementation(() => {
      bytes += 512
      const done = bytes > 8_000
      return JSON.stringify({
        state: done ? 'completed' : 'exporting',
        // Frozen the whole way: the file's size is the only sign of life.
        progress: 0.3,
        error: '',
        path: '/out.mp4',
        bytes,
      })
    })
    await expect(exporter().export(project(), {})).resolves.toMatchObject({ kind: 'temporary' })
  })

  it('fails the export when the composition itself cannot be built', async () => {
    native.openComposition.mockReturnValue(
      JSON.stringify({ ok: false, error: 'no video track in /a.mp4' }),
    )
    await expect(exporter().export(project(), {})).rejects.toMatchObject({
      name: 'VideoExportFailed',
      stage: 'composition',
      cause: 'no video track in /a.mp4',
    })
    expect(native.close).not.toHaveBeenCalled()
  })
})
