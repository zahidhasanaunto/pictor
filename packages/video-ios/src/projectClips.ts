import {
  playlistOf,
  type ExportSourceContext,
  type MediaSource,
  type VideoProject,
} from '@pictor-sdk/video-core'
import type { CompositionClip } from './composition'

/**
 * Turn a project into the clips an iOS composition is built from.
 *
 * **The single reading of a project on this platform.** Preview and export both
 * come through here, so the two cannot disagree about a trim, a rate or a
 * muted clip — which is the point of invariant 1, and the failure mode it
 * exists to prevent: two interpreters that are each individually plausible.
 *
 * The interpretation itself is not here either. {@link playlistOf} in
 * `@pictor-sdk/video-core` decides what a clip's window is and which clips can
 * play at all; this function only resolves sources and renames fields. Anything
 * beyond that belongs in the shared resolver.
 *
 * @experimental
 */
export interface ProjectClipsResult {
  clips: CompositionClip[]
  /**
   * Why the composition would not be the project.
   *
   * Non-empty means **do not proceed**: a clip that cannot be opened still owns
   * its span on the timeline, so every seam after it lands somewhere else and
   * the result is a plausible file that is not the edit.
   */
  problems: string[]
}

/**
 * Read a project into the clips a composition is built from.
 *
 * @experimental
 */
export function clipsFromProject(
  project: VideoProject,
  resolveSource: (
    source: MediaSource,
    context: ExportSourceContext,
  ) => string | null,
): ProjectClipsResult {
  const playlist = playlistOf(project)
  const problems = playlist.unsupported.map((entry) => entry.message)
  const clips: CompositionClip[] = []
  for (const item of playlist.items) {
    const uri = resolveSource(item.source, { kind: 'clip', clipId: item.clipId })
    if (uri == null) {
      // Named, not skipped. A silently dropped clip is exactly the divergence
      // `unsupported` exists to make visible.
      problems.push(`clip ${item.clipId}: the host could not resolve its source`)
      continue
    }
    clips.push({
      uri,
      sourceInUs: item.startUs,
      sourceOutUs: item.endUs,
      speed: item.speed,
      muted: item.muted,
    })
  }
  return { clips, problems }
}

/**
 * The project's letterbox colour, as the adapter's `#rrggbb`.
 *
 * @experimental
 */
export function backgroundHexOf(project: VideoProject): string {
  // Transparent has no meaning in an H.264 frame, so it resolves to black —
  // the same answer a reel wants, and stated here rather than guessed natively.
  if (project.background.kind !== 'color') return '#000000'
  const color = project.background.color
  return /^#[0-9a-fA-F]{6}$/.test(color) ? color : '#000000'
}
