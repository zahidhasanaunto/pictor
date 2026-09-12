import type {
  AudioMixProgram,
  ExportSourceContext,
  MediaSource,
  VideoProject,
} from '@pictor-sdk/video-core'

/**
 * Turning a compiled mix program's spans into files to decode.
 *
 * Shared by the exporter and by preview preparation, deliberately. The two must
 * agree about which file a span means, or a preview would be mixed from one set
 * of sources and the export from another — and the difference would only be
 * audible in the finished video.
 *
 * @experimental
 */

/**
 * What a span is, so a host can resolve it as what it actually is.
 *
 * A span carved from a clip's own audio resolves as that clip — the same
 * context the video pass used, so the same media resolves the same way. A span
 * from a music item resolves as that item. The id alone cannot say which, and a
 * host that guessed would resolve the first thing that matched.
 */
export function mixSpanContext(
  project: VideoProject,
  spanId: string,
): ExportSourceContext | null {
  const isClip = project.clips.some((clip) => clip.id === spanId)
  const isAudio = project.audio.some((item) => item.id === spanId)
  // Ambiguous or absent are the same answer: there is no one owner to resolve
  // against, and picking either would be a guess.
  if (isClip === isAudio) return null
  return isClip ? { kind: 'clip', clipId: spanId } : { kind: 'audio', audioId: spanId }
}

/** @experimental */
export interface ResolvedMixSources {
  /** Span id to readable URI, for every span that needs decoding. */
  uris: Record<string, string>
  /** One sentence per span that could not be resolved. Empty means usable. */
  unresolved: string[]
}

/**
 * Resolve every span that needs decoding.
 *
 * Silent spans are skipped: they occupy their time and contribute no samples,
 * so asking a host to resolve one would be asking for a file that is not
 * needed — and a host that returned nothing would look like a failure.
 *
 * @experimental
 */
export function resolveMixSources(
  project: VideoProject,
  program: AudioMixProgram,
  resolveSource: (source: MediaSource, context: ExportSourceContext) => string | null | undefined,
): ResolvedMixSources {
  const uris: Record<string, string> = {}
  const unresolved: string[] = []

  for (const span of program.spans) {
    if (span.silent || span.source === null) continue
    const context = mixSpanContext(project, span.id)
    if (context === null) {
      unresolved.push(
        `audio span '${span.id}' matches no clip or audio item, so it has no owner to resolve against`,
      )
      continue
    }
    const uri = resolveSource(span.source, context)
    if (typeof uri !== 'string' || uri.length === 0) {
      unresolved.push(`audio span '${span.id}' could not be resolved to a readable source`)
      continue
    }
    uris[span.id] = uri
  }

  return { uris, unresolved }
}
