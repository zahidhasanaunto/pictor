import {
  compileVideoSceneProgram,
  isPlayableWindow,
  layout,
  planClipShards,
  projectDuration,
  validateProject,
  VIDEO_SCENE_PROGRAM_VERSION,
  type MediaSource,
  type ResampleRequest,
  type VideoClip,
  type VideoExportSpec,
  type VideoExporter,
  type VideoProject,
} from '@pictor/video-core'
import NativePictorVideoModule from './NativePictorVideo'

/** The turbo module, or a failure that says so rather than a null dereference. */
function nativeModule(): NonNullable<typeof NativePictorVideoModule> {
  if (!NativePictorVideoModule) {
    throw new VideoExportRejected(['the Pictor video native module is not installed'])
  }
  return NativePictorVideoModule
}

/**
 * The Media3 exporter — **experimental, and not wired to anything yet**.
 *
 * Nothing constructs this for you. It is not on `VideoRuntime`, not behind the
 * editor's Next button, and not reachable from `@pictor/video-ui`. A host builds
 * it explicitly, which is what makes the surface reviewable before it is
 * something people depend on.
 *
 * ## The whole project is interpreted here, in TypeScript
 *
 * `planClipShards` and `compileVideoSceneProgram` run once, sources are resolved
 * once, overlays are rasterised once, and what crosses to native is a list of
 * shards, a compiled program and a resource manifest — all JSON and file paths.
 * Native never sees a `VideoProject`, a `VideoClip`, a trim, a speed or a
 * transform field. It looks up segments by timestamp and draws what they say.
 *
 * ## It refuses rather than approximating
 *
 * Every clip kind, spec field and overlay state this slice does not implement is
 * rejected by name before anything is encoded. A photo clip silently skipped, or
 * a bitrate silently ignored, produces a file that is plausible and wrong — and
 * a plausible wrong file is worse than no file, because nothing downstream can
 * tell it apart from a correct one.
 *
 * @experimental
 */

/**
 * An overlay raster, described structurally.
 *
 * Deliberately not imported from `@pictor/video-skia`. The adapter has no
 * opinion about how an overlay is rendered — that is the whole point of the
 * boundary — and importing the renderer would drag Skia into a package whose
 * job is to talk to Media3. What it needs is the shape of a descriptor, which
 * is JSON.
 *
 * @experimental
 */
export interface OverlayResourceDescriptor {
  overlayId: string
  resourceId: string
  size: { width: number; height: number }
  rasterBounds: { x: number; y: number; width: number; height: number }
  rasterScale: number
  rasterWidth: number
  rasterHeight: number
  format: string
  premultiplied: boolean
  colorSpace: string
  file: string
  byteLength: number
  checksum: number
}

/** What preparing a program's overlays produced. @experimental */
export interface OverlayPreparationResult {
  resources: readonly OverlayResourceDescriptor[]
  /** Still resolving. An export must not proceed and omit them. */
  pending: readonly string[]
  /** Cannot be exported at all. */
  invalid: readonly { overlayId: string; kind: string; reason: string }[]
}

/** Everything the host must supply. @experimental */
export interface Media3ExporterOptions {
  /**
   * Turn an opaque `MediaSource` into something Android can open.
   *
   * The exporter never inspects a descriptor: `MediaSource` is `JsonValue` and
   * only the host knows whether it is an asset id, a content URI or a row in a
   * database. Returning `null` fails the export naming the clip.
   */
  resolveSource(source: MediaSource, clip: VideoClip): string | null
  /**
   * Rasterise every overlay the compiled program names.
   *
   * The host wires its registry, its prepared resources and its raster sink
   * behind this — typically `prepareProgramOverlayExports` from
   * `@pictor/video-skia`. Injecting the whole step rather than its three inputs
   * is what keeps this package free of a renderer dependency, and it is the same
   * reason `resolveSource` is injected rather than a media library being.
   *
   * Omitted means "no overlays are exportable": a project that has any then
   * fails naming each one, rather than exporting without them.
   */
  prepareOverlays?(
    program: { segments: readonly { commands: readonly unknown[] }[] },
    projectSize: { width: number; height: number },
    rasterScale: number,
  ): OverlayPreparationResult
  /**
   * Called after an export finishes, successfully or not.
   *
   * The sidecars belong to the host's raster sink, so the host removes them.
   * Passing the list rather than the sink keeps this from having to know how
   * they were stored.
   */
  releaseResources?(files: readonly string[]): void
}

/** Why an export will not start. @experimental */
export class VideoExportRejected extends Error {
  readonly reasons: readonly string[]
  constructor(reasons: readonly string[]) {
    super(`export rejected: ${reasons.join('; ')}`)
    this.name = 'VideoExportRejected'
    this.reasons = reasons
  }
}

/** The frame rate an export runs at when the spec does not say. */
const DEFAULT_FPS = 30


/**
 * What this slice cannot encode, stated rather than skipped.
 *
 * Each of these has a milestone. Until then the export fails naming the clip or
 * the field, because the alternative is a file that looks finished.
 */
function describeUnsupported(project: VideoProject, spec: VideoExportSpec): string[] {
  const reasons: string[] = []

  for (const clip of project.clips) {
    if (clip.kind === 'photo') {
      reasons.push(`clip '${clip.id}' is a photo, which this exporter does not encode yet`)
      continue
    }
  }
  /*
    Timeline audio is a different slice.

    Per-clip audio and muting are handled; background music, voice-over and
    mixing are not, and a project carrying them would export missing exactly the
    thing the user added last.
  */
  if (project.audio.length > 0) {
    reasons.push(`the project has ${project.audio.length} audio item(s), which needs the audio milestone`)
  }

  if (spec.format !== undefined && spec.format !== 'mp4') {
    reasons.push(`format '${spec.format}' is not supported; this exporter writes mp4`)
  }
  if (spec.scale !== undefined && spec.scale !== 1) {
    // Honoured or rejected, never quietly ignored.
    reasons.push(`scale ${spec.scale} is not supported yet; only 1 is`)
  }
  if (spec.fps !== undefined && spec.fps !== DEFAULT_FPS) {
    reasons.push(`fps ${spec.fps} is not supported yet; only ${DEFAULT_FPS} is`)
  }
  if (spec.bitrate !== undefined) {
    reasons.push('bitrate is not supported yet; the encoder default is used')
  }
  return reasons
}

/**
 * Build an exporter.
 *
 * @experimental
 */
export function createMedia3VideoExporter(options: Media3ExporterOptions): VideoExporter {
  return {
    async export(project: VideoProject, spec: VideoExportSpec) {
      const issues = validateProject(project)
      if (issues.length > 0) {
        throw new VideoExportRejected(issues.map((issue) => issue.message))
      }
      const unsupported = describeUnsupported(project, spec)
      if (unsupported.length > 0) throw new VideoExportRejected(unsupported)

      const playable = project.clips.filter((clip) => isPlayableWindow(clip))
      if (playable.length === 0) throw new VideoExportRejected(['the project has no playable clips'])
      if (!(projectDuration(project) > 0)) {
        throw new VideoExportRejected(['the project has no duration'])
      }

      // Resolved without inspecting the descriptor: only the host knows what a
      // `MediaSource` is, and this must not learn.
      const uris: string[] = []
      const unresolved: string[] = []
      for (const clip of playable) {
        const uri = options.resolveSource(clip.source, clip)
        if (typeof uri !== 'string' || uri.length === 0) {
          unresolved.push(`clip '${clip.id}' could not be resolved to a readable source`)
          continue
        }
        uris.push(uri)
      }
      if (unresolved.length > 0) throw new VideoExportRejected(unresolved)

      const fps = DEFAULT_FPS
      const placements = layout(project)
      const requests: ResampleRequest[] = playable.map((clip) => ({
        sourceStartUs: clip.sourceIn,
        sourceEndUs: clip.sourceOut,
        speed: clip.speed,
        sourceFps: clip.metadata.fps ?? fps,
        targetFps: fps,
      }))
      const plan = planClipShards(requests, fps)
      const program = compileVideoSceneProgram(project)
      if (program.segments.length === 0) {
        throw new VideoExportRejected(['the compiled program has no segments'])
      }
      void placements

      /*
        Overlays are rasterised and checked **before** any native work.

        A resource discovered missing once encoding has started leaves a partial
        file, and the frames already written are silently missing something the
        timeline said was on screen.
      */
      const named = new Set<string>()
      for (const segment of program.segments) {
        for (const command of segment.commands) {
          if (command.op === 'overlay') named.add(command.overlayId)
        }
      }
      const overlayPlan: OverlayPreparationResult = options.prepareOverlays
        ? options.prepareOverlays(program, project.size, 1)
        : {
            resources: [],
            pending: [],
            invalid: [...named].map((overlayId) => ({
              overlayId,
              kind: 'unknown',
              reason: 'no prepareOverlays was supplied, so this overlay has no portable form',
            })),
          }
      /*
        Anything already staged is released on every failure path below.

        A rejection after rasterising leaves sidecars nothing else will come back
        for, and the run that failed is exactly the one nobody cleans up after.
      */
      const stagedNow = overlayPlan.resources.map((resource) => resource.file)
      if (overlayPlan.pending.length > 0) {
        options.releaseResources?.(stagedNow)
        throw new VideoExportRejected(
          overlayPlan.pending.map(
            (id: string) => `overlay '${id}' is still preparing; export would omit it`,
          ),
        )
      }
      if (overlayPlan.invalid.length > 0) {
        options.releaseResources?.(stagedNow)
        throw new VideoExportRejected(
          overlayPlan.invalid.map(
            (bad: { overlayId: string; kind: string; reason: string }) =>
              `overlay '${bad.overlayId}' (${bad.kind}): ${bad.reason}`,
          ),
        )
      }
      const resources = overlayPlan.resources

      const shards = plan.map((shard, index) => {
        const clip = playable[index]!
        const cadence = cadenceFor(shard.plan.frames)
        return {
          uri: uris[index]!,
          startMs: Math.round(clip.sourceIn / 1000),
          endMs: Math.round(clip.sourceOut / 1000),
          speed: clip.speed,
          timelineOffsetUs: shard.timelineOffsetUs,
          /*
            The shard's own audio is dropped and replaced with generated silence.

            Not because anything wants that silence — the final mux takes only
            the video track from this pipeline — but because Media3 drives its
            speed path through audio, and a video-only item at any rate other
            than 1 stalls with "no output sample written". So the track exists to
            satisfy the re-timing and is discarded.

            What matters is that the *source's* audio never enters this pipeline:
            a per-shard audio track has to be re-encoded to concatenate, which is
            what put a second generation on everything the user hears.
          */
          forceAudioTrack: true,
          removeAudio: true,
          emitsPerInput: cadence.emitsPerInput,
          outputPtsUs: cadence.outputPtsUs,
          spanUs: Math.round((shard.plan.frameCount * 1_000_000) / fps),
        }
      })

      /*
        The audio timeline, one span per clip, in compiled order.

        A muted clip and a source with no audio track both become a **gap of
        exactly the clip's compiled duration**, so every later clip keeps the
        position the compiler gave it. A silent media item would drift by its
        encoder's priming; a gap cannot.
      */
      const audioSpans = plan.map((shard, index) => {
        const clip = playable[index]!
        const durationUs = Math.round((shard.plan.frameCount * 1_000_000) / fps)
        const silent = clip.muted === true || clip.metadata.hasAudio === false
        return {
          uri: uris[index]!,
          startMs: Math.round(clip.sourceIn / 1000),
          endMs: Math.round(clip.sourceOut / 1000),
          speed: clip.speed,
          speedMode: 'preserve',
          silent,
          durationUs,
        }
      })

      const staged = resources.map((resource) => resource.file)
      let outcome: { ok: boolean; uri: string; error: string }
      try {
        outcome = JSON.parse(
          nativeModule().exportGateRunProject(
            JSON.stringify(shards),
            JSON.stringify({
              version: VIDEO_SCENE_PROGRAM_VERSION,
              projectSize: { width: project.size.width, height: project.size.height },
              durationUs: program.durationUs,
              segments: program.segments,
            }),
            JSON.stringify(resources),
            JSON.stringify(audioSpans),
            /* timeoutSeconds= */ 600,
          ),
        ) as { ok: boolean; uri: string; error: string }
      } finally {
        // Every path, including the one that threw: the sidecars are this
        // export's and nothing else will come back for them.
        options.releaseResources?.(staged)
      }

      if (!outcome.ok) {
        /*
          No uri on failure.

          A partial file is worse than none — it plays, it is the wrong length,
          and a caller that took the uri would have no way to know. The adapter
          deletes what it created; nothing is returned.
        */
        nativeModule().exportGateReleaseTemporary()
        throw new VideoExportRejected([outcome.error || 'the export failed'])
      }
      return { uri: outcome.uri }
    },

    /**
     * **Not implemented. Throws.**
     *
     * `VideoExporter` declares `cancel`, and this factory cannot honour it yet:
     * an export in flight owns a Transformer, encoders, GL resources and
     * intermediate files, and stopping it safely is the V3.6 slice.
     *
     * It throws rather than returning quietly, because a silent no-op is the
     * worse failure — a host would show a cancelled state over a still-running
     * export and produce a file nobody is waiting for.
     *
     * **Do not wire this factory as a production `VideoExporter` until V3.6.**
     * Anything offering a user-visible cancel must not be backed by an exporter
     * that ignores it.
     */
    cancel(): never {
      throw new Error(
        'createMedia3VideoExporter: cancellation is not implemented until V3.6; ' +
          'do not wire this exporter behind a user-visible cancel',
      )
    },
  }
}

/**
 * The cadence transport: copies owed per arriving input, and their timestamps.
 *
 * Straight from `resampleClip`'s plan. Native walks these arrays and computes no
 * grid arithmetic of its own.
 */
function cadenceFor(
  frames: readonly { outputPtsUs: number; sourceFrameIndex: number }[],
): { emitsPerInput: number[]; outputPtsUs: number[] } {
  const first = frames[0]!.sourceFrameIndex
  const last = frames[frames.length - 1]!.sourceFrameIndex
  const emitsPerInput: number[] = []
  for (let i = 0; i <= last - first; i += 1) emitsPerInput.push(0)
  const outputPtsUs: number[] = []
  for (const frame of frames) {
    const slot = frame.sourceFrameIndex - first
    emitsPerInput[slot] = (emitsPerInput[slot] ?? 0) + 1
    outputPtsUs.push(frame.outputPtsUs)
  }
  return { emitsPerInput, outputPtsUs }
}
