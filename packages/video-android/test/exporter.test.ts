import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createVideoClip, createVideoProject, type VideoProject } from '@pictor/video-core'

/**
 * What the exporter refuses, and what it hands to native.
 *
 * The two things worth pinning. Everything this slice cannot encode must fail
 * **naming** the clip or the field — a photo silently skipped or a bitrate
 * silently ignored produces a file that is plausible and wrong, which nothing
 * downstream can tell from a correct one. And what crosses the boundary must be
 * shards, a program and descriptors: never a project.
 */

const calls: {
  shards: string
  program: string
  overlays: string
  audio: string
  mixUris: string
  destination: string
}[] = []
let nativeResult = { ok: true, uri: '/tmp/out.mp4', error: '' }
let released = 0
let probeResult: { readable: boolean; error?: string } = { readable: true }
let snapshot = {
  shards: [] as number[],
  audioSamples: 0,
  audioPlanned: 0,
  muxed: false,
  beats: 0,
}
/** Native counters read while the run is in flight, script-driven per test. */
let duringRun: (() => void) | null = null
/** A run that only ends when something stops it, for the wedge tests. */
let nativeStall: { hold: Promise<void> } | null = null
let stallRelease: (() => void) | null = null

vi.mock('../src/NativePictorVideo', () => ({
  default: {
    // Asynchronous now, so a running export can be cancelled: a blocking call
    // holds the JS thread for the whole encode, which makes the message asking
    // it to stop undeliverable until the thing it would stop has finished.
    exportRunProjectAsync: async (
      _jobId: string,
      shards: string,
      program: string,
      overlays: string,
      mixProgram: string,
      mixUris: string,
      _t: number,
      destination: string,
    ) => {
      calls.push({ shards, program, overlays, audio: mixProgram, mixUris, destination })
      duringRun?.()
      if (nativeStall) {
        await nativeStall.hold
        return JSON.stringify({ ok: false, uri: '', error: 'cancelled during shards' })
      }
      return JSON.stringify(nativeResult)
    },
    exportProgressSnapshot: () => JSON.stringify(snapshot),
    exportProbeOutput: () => JSON.stringify(probeResult),
    exportCancelJob: () => {
      stallRelease?.()
      return JSON.stringify({ ok: true, stopped: true })
    },
    exportGateBeatEpoch: () => JSON.stringify({ epoch: 1 }),
    exportGateReleaseTemporary: () => {
      released += 1
      return 0
    },
  },
}))

const { createMedia3VideoExporter } = await import('../src/exporter')

const clip = (id: string, over: Record<string, unknown> = {}) =>
  createVideoClip(
    'video',
    { id },
    { duration: 10_000_000, size: { width: 1080, height: 1920 }, fps: 30 },
    { id, sourceIn: 0, sourceOut: 4_000_000, ...over },
  )

const projectOf = (clips: ReturnType<typeof clip>[], over: Partial<VideoProject> = {}): VideoProject => ({
  ...createVideoProject(),
  clips,
  ...over,
})

const exporter = (over: Record<string, unknown> = {}) =>
  createMedia3VideoExporter({
    resolveSource: () => 'file:///a.mp4',
    ...over,
  })

beforeEach(() => {
  calls.length = 0
  released = 0
  nativeResult = { ok: true, uri: '/tmp/out.mp4', error: '' }
  probeResult = { readable: true }
  snapshot = { shards: [], audioSamples: 0, audioPlanned: 0, muxed: false, beats: 0 }
  duringRun = null
  nativeStall = null
  stallRelease = null
})

describe('what it refuses, by name', () => {
  it('refuses a photo clip rather than skipping it', async () => {
    const photo = createVideoClip('photo', { id: 'p' }, { size: { width: 10, height: 10 } }, {
      id: 'p',
      sourceIn: 0,
      sourceOut: 2_000_000,
    })
    await expect(exporter().export(projectOf([clip('a'), photo]), {})).rejects.toThrow(/'p' is a photo/)
  })

  it('exports a muted clip as an exact-duration silent span', async () => {
    await expect(
      exporter().export(projectOf([clip('a', { muted: true })]), {}),
    ).resolves.toEqual({ uri: '/tmp/out.mp4' })
    const plan = JSON.parse(calls[0]!.audio) as { spans: { silent: boolean; endUs: number; startUs: number }[] }
    // A span of the clip's compiled length, so later clips keep their positions.
    expect(plan.spans[0]!.silent).toBe(true)
    expect(plan.spans[0]!.endUs).toBeGreaterThan(plan.spans[0]!.startUs)
  })

  it('keeps an unmuted clip audible in the audio timeline', async () => {
    await exporter().export(projectOf([clip('a')]), {})
    const plan = JSON.parse(calls[0]!.audio) as { spans: { silent: boolean }[] }
    expect(plan.spans[0]!.silent).toBe(false)
  })

  it('keeps the source audio out of the video shards', async () => {
    await exporter().export(projectOf([clip('a'), clip('b')]), {})
    const shards = JSON.parse(calls[0]!.shards) as { removeAudio: boolean; forceAudioTrack: boolean }[]
    /*
      The source's audio never enters the video pipeline. A generated silent
      track does, because Media3's speed path stalls without one, and the mux
      discards it.
    */
    for (const shard of shards) {
      expect(shard.removeAudio).toBe(true)
      expect(shard.forceAudioTrack).toBe(true)
    }
  })

  it('gives the mix plan one span per clip, in order', async () => {
    await exporter().export(projectOf([clip('a'), clip('b'), clip('c')]), {})
    const plan = JSON.parse(calls[0]!.audio) as { spans: { id: string }[]; rule: string }
    expect(plan.spans.map((s) => s.id)).toEqual(['a', 'b', 'c'])
    // The mixing rule travels with the plan rather than being a backend default.
    expect(plan.rule).toBe('sum-then-saturate')
  })

  it('resolves an audio span through the same host resolver', async () => {
    await exporter().export(projectOf([clip('a')]), {})
    const uris = JSON.parse(calls[0]!.mixUris) as Record<string, string>
    expect(uris['a']).toBe('file:///a.mp4')
  })

  it('mixes project audio rather than refusing it', async () => {
    const project = projectOf([clip('a')])
    const withAudio = {
      ...project,
      audio: [
        {
          id: 'm',
          kind: 'audio' as const,
          source: {},
          metadata: {},
          start: 0,
          duration: 1_000_000,
          sourceIn: 0,
          sourceOut: 1_000_000,
          gain: 1,
        },
      ],
    }
    await expect(
      exporter().export(withAudio as unknown as VideoProject, {}),
    ).resolves.toEqual({ uri: '/tmp/out.mp4' })
    const plan = JSON.parse(calls[0]!.audio) as { spans: { id: string }[] }
    // The clip and the music item are in one plan, because a backend given two
    // would have to decide how they relate.
    expect(plan.spans.map((s) => s.id)).toEqual(['a', 'm'])
  })

  it('refuses spec fields it cannot honour, one message each', async () => {
    const project = projectOf([clip('a')])
    await expect(exporter().export(project, { format: 'webm' })).rejects.toThrow(/format 'webm'/)
    await expect(exporter().export(project, { scale: 2 })).rejects.toThrow(/scale 2/)
    await expect(exporter().export(project, { fps: 60 })).rejects.toThrow(/fps 60/)
    await expect(exporter().export(project, { bitrate: 8_000_000 })).rejects.toThrow(/bitrate/)
  })

  it('accepts the spec fields it does honour', async () => {
    await expect(
      exporter().export(projectOf([clip('a')]), { format: 'mp4', scale: 1, fps: 30 }),
    ).resolves.toEqual({ uri: '/tmp/out.mp4' })
  })

  it('refuses a source the host cannot resolve, naming the clip', async () => {
    await expect(
      exporter({ resolveSource: () => null }).export(projectOf([clip('a')]), {}),
    ).rejects.toThrow(/'a' could not be resolved/)
    // Nothing native ran.
    expect(calls).toHaveLength(0)
  })

  it('refuses an empty project', async () => {
    await expect(exporter().export(projectOf([]), {})).rejects.toThrow(/no playable clips/)
  })

  it('refuses an overlay when no preparer was supplied, naming it', async () => {
    const project = projectOf([clip('a')], {
      overlays: [
        {
          id: 'o1',
          type: 'confetti',
          start: 0,
          duration: 1_000_000,
          transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0, flipX: false, flipY: false },
          opacity: 1,
          data: {},
        },
      ],
    })
    await expect(exporter().export(project, {})).rejects.toThrow(/overlay 'o1'/)
    expect(calls).toHaveLength(0)
  })

  it('refuses a pending overlay rather than exporting without it', async () => {
    const project = projectOf([clip('a')], {
      overlays: [
        {
          id: 'o1',
          type: 'text',
          start: 0,
          duration: 1_000_000,
          transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0, flipX: false, flipY: false },
          opacity: 1,
          data: {},
        },
      ],
    })
    const pending = exporter({
      prepareOverlays: () => ({ resources: [], pending: ['o1'], invalid: [] }),
    })
    await expect(pending.export(project, {})).rejects.toThrow(/still preparing/)
    expect(calls).toHaveLength(0)
  })
})

describe('what crosses to native', () => {
  it('sends shards, a program and descriptors — never a project', async () => {
    await exporter().export(projectOf([clip('a'), clip('b')]), {})
    expect(calls).toHaveLength(1)
    const sent = calls[0]!
    const shards = JSON.parse(sent.shards) as Record<string, unknown>[]
    expect(shards).toHaveLength(2)
    for (const shard of shards) {
      // A URI, a source window, a rate, an offset and a cadence. No clip id, no
      // transform, no opacity: those live in the program's commands.
      expect(Object.keys(shard).sort()).toEqual(
        [
          'emitsPerInput',
          'endMs',
          'forceAudioTrack',
          'outputPtsUs',
          'removeAudio',
          'spanUs',
          'speed',
          'startMs',
          'timelineOffsetUs',
          'uri',
        ].sort(),
      )
    }
    const program = JSON.parse(sent.program) as { segments: unknown[]; projectSize: unknown }
    expect(program.segments.length).toBeGreaterThan(0)
    expect(program.projectSize).toEqual({ width: 1080, height: 1920 })
    // No project semantics anywhere in the payload.
    expect(sent.program).not.toMatch(/sourceIn|sourceOut|metadata|"kind"/)
  })

  it('compiles the plan once, not once per clip', async () => {
    await exporter().export(projectOf([clip('a'), clip('b'), clip('c')]), {})
    expect(calls).toHaveLength(1)
  })

  it('offsets each shard by the frames planned before it', async () => {
    await exporter().export(projectOf([clip('a'), clip('b')]), {})
    const shards = JSON.parse(calls[0]!.shards) as { timelineOffsetUs: number; spanUs: number }[]
    expect(shards[0]!.timelineOffsetUs).toBe(0)
    expect(shards[1]!.timelineOffsetUs).toBe(shards[0]!.spanUs)
  })
})

describe('failure leaves nothing behind', () => {
  it('returns no uri and releases temporaries when native fails', async () => {
    nativeResult = { ok: false, uri: '', error: 'encoder died' }
    await expect(exporter().export(projectOf([clip('a')]), {})).rejects.toThrow(/encoder died/)
    // A partial file plays and is the wrong length; nothing is handed back.
    expect(released).toBe(1)
  })

  it('releases overlay sidecars on success and on failure alike', async () => {
    const seen: string[][] = []
    const opts = { releaseResources: (files: readonly string[]) => seen.push([...files]) }
    await exporter(opts).export(projectOf([clip('a')]), {})
    nativeResult = { ok: false, uri: '', error: 'nope' }
    await expect(exporter(opts).export(projectOf([clip('a')]), {})).rejects.toThrow()
    expect(seen).toHaveLength(2)
  })

  it('cancels as a no-op when nothing is running, however often', () => {
    const e = exporter()
    // It used to throw here, because a silent no-op behind a cancel button is
    // worse than a refusal. Now there is a real job to cancel, and cancelling
    // nothing is simply nothing.
    expect(() => {
      e.cancel()
      e.cancel()
    }).not.toThrow()
  })

  it('refuses a second export while one is running', async () => {
    const e = exporter()
    const first = e.export(projectOf([clip('a')]), {})
    await expect(e.export(projectOf([clip('a')]), {})).rejects.toThrow(/already running/i)
    await first
  })
})


describe('progress, as a host sees it', () => {
  const exporter = () =>
    createMedia3VideoExporter({ resolveSource: (source) => `file:///${JSON.stringify(source)}` })

  const run = async () => {
    const seen: { progress: number; time: number }[] = []
    const result = await exporter()
      .export(projectOf([clip('a')]), {}, (p) => seen.push({ ...p }))
      .catch((error: unknown) => error)
    return { seen, result }
  }

  it('starts at zero and ends at one, exactly once each', async () => {
    const { seen, result } = await run()
    expect(result).toEqual({ uri: '/tmp/out.mp4' })
    expect(seen[0]).toEqual({ progress: 0, time: 0 })
    expect(seen.filter((s) => s.progress === 0)).toHaveLength(1)
    expect(seen.filter((s) => s.progress === 1)).toHaveLength(1)
    expect(seen[seen.length - 1]!.progress).toBe(1)
  })

  it('emits nothing when the export is refused before it starts', async () => {
    const seen: { progress: number }[] = []
    await exporter()
      .export(projectOf([clip('a', { sourceOut: 0 })]), {}, (p) => seen.push({ ...p }))
      .catch(() => {})
    // Refused for having no playable window. A bar that appeared and vanished
    // would claim an export that never began.
    expect(seen).toEqual([])
  })

  it('never reaches one when native fails', async () => {
    nativeResult = { ok: false, uri: '', error: 'mux: no space left' }
    const { seen, result } = await run()
    expect((result as Error).name).toBe('VideoExportRejected')
    expect(seen.some((s) => s.progress === 1)).toBe(false)
  })

  it('never reaches one when the export is cancelled', async () => {
    nativeResult = { ok: false, uri: '', error: 'cancelled during shards' }
    const { seen, result } = await run()
    expect((result as Error).name).toBe('VideoExportCancelled')
    expect(seen.some((s) => s.progress === 1)).toBe(false)
  })

  it('never reaches one over a file that cannot be read back', async () => {
    probeResult = { readable: false, error: 'IOException: no tracks' }
    const { seen, result } = await run()
    /*
      The encoder finishing is not the file being playable.

      A container is closed after the last sample is written, and closed is not
      the same as parseable. Reporting 1 here would hand a host a "done" over
      something it cannot open, which is worse than an error.
    */
    expect((result as Error).name).toBe('VideoExportRejected')
    expect((result as Error).message).toMatch(/could not be read back/)
    expect(seen.some((s) => s.progress === 1)).toBe(false)
  })

  it('delivers nothing after the promise settles', async () => {
    const seen: number[] = []
    const ex = exporter()
    await ex.export(projectOf([clip('a')]), {}, (p) => seen.push(p.progress))
    const settledCount = seen.length
    // Whatever native still reports, the host has already seen its result.
    snapshot = { ...snapshot, shards: [999], beats: 99 }
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(seen).toHaveLength(settledCount)
  })

  it('is not aborted by a progress callback that throws', async () => {
    let calls = 0
    const result = await exporter()
      .export(projectOf([clip('a')]), {}, () => {
        calls += 1
        throw new Error('the indicator unmounted')
      })
      .catch((error: unknown) => error)
    expect(result).toEqual({ uri: '/tmp/out.mp4' })
    expect(calls).toBeGreaterThan(0)
  })

  it('reports a wedge as stalled rather than as a cancellation', async () => {
    /*
      Torn down through the cancel path, reported as neither a cancel nor a
      failure.

      A wedged Transformer only lets go of its codecs, muxer and surface through
      the native cancel — but nobody pressed anything, so telling a host it was
      cancelled would be a lie about who stopped it.
    */
    let cancelledNatively = false
    // A run that reports nothing and only ends when something stops it: the
    // shape of a real wedge, which no fault injection produces.
    duringRun = () => {}
    const ex = createMedia3VideoExporter({
      resolveSource: (source) => `file:///${JSON.stringify(source)}`,
      stallGraceMs: 60,
      progressPollMs: 20,
    })
    nativeStall = {
      hold: new Promise<void>((resolve) => {
        stallRelease = () => {
          cancelledNatively = true
          resolve()
        }
      }),
    }
    const error = (await ex
      .export(projectOf([clip('a')]), {}, () => {})
      .catch((e: unknown) => e)) as Error & { stage?: string; idleMs?: number }
    expect(error.name).toBe('VideoExportStalled')
    expect(error.stage).toBe('shards')
    expect(error.idleMs).toBeGreaterThanOrEqual(60)
    // Torn down through the path cancellation proved, not left running.
    expect(cancelledNatively).toBe(true)
  })

  it('lets a user cancel win a race with the watchdog', async () => {
    const ex = createMedia3VideoExporter({
      resolveSource: (source) => `file:///${JSON.stringify(source)}`,
      stallGraceMs: 60,
      progressPollMs: 20,
    })
    nativeStall = {
      hold: new Promise<void>((resolve) => {
        stallRelease = () => resolve()
      }),
    }
    const running = ex.export(projectOf([clip('a')]), {}, () => {})
    ex.cancel()
    const error = (await running.catch((e: unknown) => e)) as Error
    /*
      One settlement, and the user's intent is the one reported.

      Both paths end in the same native cancel, so the outcome cannot be
      inferred from what native says on the way out. The registry knows a person
      asked, and that outranks a watchdog that noticed the same silence.
    */
    expect(error.name).toBe('VideoExportCancelled')
  })
})

describe('destinations', () => {
  const exporter = () =>
    createMedia3VideoExporter({ resolveSource: (source) => `file:///${JSON.stringify(source)}` })

  const run = async (spec: Record<string, unknown>) => {
    const seen: number[] = []
    const result = await exporter()
      .export(projectOf([clip('a')]), spec, (p) => seen.push(p.progress))
      .catch((error: unknown) => error)
    return { seen, result }
  }

  it('sends nothing when no destination is asked for', async () => {
    await run({})
    expect(calls[0]!.destination).toBe('')
  })

  it('sends nothing for an explicit temporary', async () => {
    await run({ destination: { kind: 'temporary' } })
    expect(calls[0]!.destination).toBe('')
  })

  it('sends the path and the overwrite decision, and nothing else', async () => {
    await run({ destination: { kind: 'file', uri: 'file:///sd/Movies/reel.mp4', overwrite: true } })
    expect(JSON.parse(calls[0]!.destination)).toEqual({
      kind: 'file',
      path: '/sd/Movies/reel.mp4',
      overwrite: true,
    })
  })

  it('defaults overwrite to false across the boundary', async () => {
    await run({ destination: { kind: 'file', uri: 'file:///sd/Movies/reel.mp4' } })
    expect(JSON.parse(calls[0]!.destination).overwrite).toBe(false)
  })

  it.each([
    ['content://media/external/video/media/42', /content/],
    ['https://example.com/reel.mp4', /remote/],
    ['/sd/Movies/reel.mp4', /file: uri/],
    ['file:///sd/Movies/', /directory/],
    ['file:///sd/%zz.mp4', /malformed/],
  ])('refuses %s before encoding anything', async (uri, matcher) => {
    const { seen, result } = await run({ destination: { kind: 'file', uri } })
    expect((result as Error).name).toBe('VideoExportRejected')
    expect((result as Error).message).toMatch(matcher)
    // Refused, not redirected: native was never asked to run.
    expect(calls).toHaveLength(0)
    expect(seen).toEqual([])
  })

  it.each([
    ["'reel.mp4' already exists; pass overwrite to replace it", /already exists/],
    ["the directory for 'reel.mp4' is not writable", /not writable/],
    ["publishing 'reel.mp4' failed: no space left on the device", /no space/],
    ["staging 'reel.mp4' failed: IOException", /staging/],
    ['the staged file could not be read back: no video track', /staged file/],
    [
      "'reel.mp4' cannot be written without overwrite: this filesystem has no atomic " +
        'create-if-absent, so a crash could leave an empty file; pass overwrite to replace it instead',
      /no atomic create-if-absent/,
    ],
  ])('surfaces the native refusal %s without falling back', async (error, matcher) => {
    nativeResult = { ok: false, uri: '', error }
    const { seen, result } = await run({
      destination: { kind: 'file', uri: 'file:///sd/Movies/reel.mp4' },
    })
    expect((result as Error).name).toBe('VideoExportRejected')
    expect((result as Error).message).toMatch(matcher)
    // No uri, no completion, and nothing written to a cache path instead.
    expect(seen.some((p) => p === 1)).toBe(false)
  })

  it('reports a cancelled destination copy as a cancellation', async () => {
    nativeResult = { ok: false, uri: '', error: 'cancelled during publishing' }
    const { seen, result } = await run({
      destination: { kind: 'file', uri: 'file:///sd/Movies/reel.mp4' },
    })
    const error = result as Error & { stage?: string }
    expect(error.name).toBe('VideoExportCancelled')
    // The stage native recorded, so a log can say the copy was interrupted
    // rather than the encode.
    expect(error.stage).toBe('publishing')
    expect(seen.some((p) => p === 1)).toBe(false)
  })

  it('reaches one only after the published uri is readable', async () => {
    nativeResult = { ok: true, uri: '/sd/Movies/reel.mp4', error: '' }
    const { seen, result } = await run({
      destination: { kind: 'file', uri: 'file:///sd/Movies/reel.mp4' },
    })
    expect(result).toEqual({ uri: '/sd/Movies/reel.mp4' })
    expect(seen[seen.length - 1]).toBe(1)
  })

  it('does not reach one when the published file will not open', async () => {
    nativeResult = { ok: true, uri: '/sd/Movies/reel.mp4', error: '' }
    probeResult = { readable: false, error: 'IOException' }
    const { seen, result } = await run({
      destination: { kind: 'file', uri: 'file:///sd/Movies/reel.mp4' },
    })
    expect((result as Error).name).toBe('VideoExportRejected')
    expect(seen.some((p) => p === 1)).toBe(false)
    // Named, but only by its filename.
    expect((result as Error).message).toContain('reel.mp4')
    expect((result as Error).message).not.toContain('/sd/Movies')
  })

  it('accepts a retry in the same process after a refusal', async () => {
    nativeResult = {
      ok: false,
      uri: '',
      error: "'reel.mp4' already exists; pass overwrite to replace it",
    }
    const first = await run({ destination: { kind: 'file', uri: 'file:///sd/Movies/reel.mp4' } })
    expect((first.result as Error).name).toBe('VideoExportRejected')
    nativeResult = { ok: true, uri: '/sd/Movies/reel.mp4', error: '' }
    const second = await run({
      destination: { kind: 'file', uri: 'file:///sd/Movies/reel.mp4', overwrite: true },
    })
    expect(second.result).toEqual({ uri: '/sd/Movies/reel.mp4' })
    expect(second.seen[second.seen.length - 1]).toBe(1)
  })

  it('keeps directories out of every message it produces', async () => {
    const secret = '/data/user/0/dev.pictor.example/files'
    const { result } = await run({
      destination: { kind: 'file', uri: `content://${secret}/reel.mp4` },
    })
    expect((result as Error).message).not.toContain('/data/user')
  })
})
