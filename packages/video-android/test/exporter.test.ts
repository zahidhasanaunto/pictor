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

const calls: { shards: string; program: string; overlays: string; audio: string; mixUris: string }[] = []
let nativeResult = { ok: true, uri: '/tmp/out.mp4', error: '' }
let released = 0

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
    ) => {
      calls.push({ shards, program, overlays, audio: mixProgram, mixUris })
      return JSON.stringify(nativeResult)
    },
    exportCancelJob: () => JSON.stringify({ ok: true, stopped: true }),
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
