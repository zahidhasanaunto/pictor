import { playlistOf, type VideoProject } from '@pictor/video-core'
import { requireNative } from './player'

/**
 * The shared-clock playback spike, from the host's side.
 *
 * ## What it is testing
 *
 * Whether one playback-clock authority can drive the picture and a prepared,
 * project-wide mix at once. The two-player preview cannot meet the 60 ms gate
 * and the reasons are structural: anchors polled at 50 ms make a single
 * comparison uncertain by up to ±56 ms against a 60 ms tolerance, the
 * correction loop runs at 500 ms while each corrective seek costs 200-400 ms,
 * and at a seam the project clock divides by a speed the player applies about
 * 450 ms later.
 *
 * ## Why the spec is built here
 *
 * `playlistOf` is the shared compiler, and it already decides every number this
 * needs: the source bounds a clip plays between, its speed, and where the
 * window sits on the project timeline. Passing its output through verbatim is
 * what keeps the adapter free of a second interpretation of the document —
 * native maps items onto media items and nothing else.
 *
 * Diagnostics-only, and it says nothing about live PCM gain or fades: it plays
 * the same prepared mix file the current preview plays.
 *
 * @experimental
 */

/** One clip, as the compiler described it. @experimental */
export interface CompositionSpikeItem {
  uri: string
  /** Clipping bounds in **source** time, which is where speed is applied. */
  startUs: number
  endUs: number
  speed: number
}

/** @experimental */
export interface CompositionSpikeSpec {
  items: CompositionSpikeItem[]
  /** The prepared mix. Empty plays the picture with no sound at all. */
  mixUri: string
  /**
   * The mix's duration.
   *
   * Required whenever `mixUri` is set: the player computes each sequence's
   * duration before playing, and an audio-only item cannot report one itself.
   */
  mixDurationUs: number
  width: number
  height: number
}

/** @experimental */
export interface CompositionSpikeState {
  ok: boolean
  attached: boolean
  built: number
  released: number
  error: string | null
  /**
   * Readiness latency, reported apart from synchronisation.
   *
   * A preparation pause is a latency figure and an A/V offset is an error;
   * averaging one into the other is how a slow start reads as drift.
   */
  startupMs: number
  seekMs: number
  atNs?: number
  positionUs?: number
  playing?: boolean
  playbackState?: number
  durationUs?: number
  presentedUs?: number | null
  /** How old the presented frame was when it was read, so a stalled sample can be excluded. */
  presentedAgeNs?: number
  /** How long the paired read itself took. Bounds the pairing error. */
  readSpanNs?: number
  /** How stale the pairing was when it was read out. */
  pairingAgeNs?: number
}

/**
 * Build the spike's spec from a project and a prepared mix.
 *
 * Unsupported clips are not silently dropped: `playlistOf` reports them, and a
 * spec built from a playlist missing a window would put every later seam in the
 * wrong place — which is exactly the class of error this spike exists to
 * measure.
 *
 * @experimental
 */
export function compositionSpikeSpec(
  project: VideoProject,
  mix: { uri: string; durationUs: number },
  resolve: (source: { kind: string; uri?: string }) => string | null,
): { spec: CompositionSpikeSpec; unsupported: string[] } {
  const playlist = playlistOf(project)
  const items: CompositionSpikeItem[] = []
  const unsupported = playlist.unsupported.map((u) => `${u.clipId}: ${u.reason}`)
  for (const item of playlist.items) {
    const uri = resolve(item.source as unknown as { kind: string; uri?: string })
    if (uri === null) {
      unsupported.push(`${item.clipId}: unresolved`)
      continue
    }
    items.push({
      uri,
      startUs: Number(item.startUs),
      endUs: Number(item.endUs),
      speed: item.speed,
    })
  }
  return {
    spec: {
      items,
      mixUri: mix.uri,
      mixDurationUs: mix.durationUs,
      width: project.size.width,
      height: project.size.height,
    },
    unsupported,
  }
}

function call(fn: () => string, label: string): Record<string, unknown> {
  try {
    return JSON.parse(fn()) as Record<string, unknown>
  } catch (error) {
    return { ok: false, error: `${label}: ${String(error)}` }
  }
}

/** @experimental */
export function spikeStart(spec: CompositionSpikeSpec): Record<string, unknown> {
  return call(() => requireNative().spikeStart(JSON.stringify(spec)), 'spikeStart')
}

/** @experimental */
export function spikePlay(): Record<string, unknown> {
  return call(() => requireNative().spikePlay(), 'spikePlay')
}

/** @experimental */
export function spikePause(): Record<string, unknown> {
  return call(() => requireNative().spikePause(), 'spikePause')
}

/** @experimental */
export function spikeSeek(positionUs: number): Record<string, unknown> {
  return call(() => requireNative().spikeSeek(positionUs), 'spikeSeek')
}

/** @experimental */
export function spikeState(): CompositionSpikeState {
  return call(() => requireNative().spikeState(), 'spikeState') as unknown as CompositionSpikeState
}

/** @experimental */
export function spikeRelease(): Record<string, unknown> {
  return call(() => requireNative().spikeRelease(), 'spikeRelease')
}
