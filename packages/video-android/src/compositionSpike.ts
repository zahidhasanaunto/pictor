import { playlistOf, type VideoProject } from '@pictor-sdk/video-core'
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
  /** Full source duration, before trimming or speed. Omit only for legacy callers. */
  sourceDurationUs?: number
  /** Exclusive project-time end from the playlist compiler, after trim and speed. */
  timelineEndUs?: number
  speed: number
}

/** @experimental */
export interface CompositionSpikeSpec {
  /**
   * Hold the shared clock at each clip boundary.
   *
   * Off, and measured off for a reason: with `playWhenReady` false
   * `CompositionPlayer` does not advance across an item boundary, so the
   * incoming frame the hold waits for is never produced and the hold runs to
   * its bound. Holding the clock and preparing the next stream are mutually
   * exclusive on this player.
   */
  seamHold?: boolean
  /**
   * Prepare the incoming item with an explicit seek while the clock is held.
   *
   * Only meaningful with `seamHold`. Pausing natural traversal and seeking to a
   * target are different operations: the seek path resets the renderers, which
   * is what makes a paused player produce a frame, and is the same path the
   * existing seek readiness already passes on.
   */
  seamSeek?: boolean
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
  /**
   * The request this attachment belongs to.
   *
   * Claimed before preparation starts. Native refuses an attachment whose id is
   * older than the newest claim, so a preparation that finishes late cannot put
   * a stale mix on screen for even one frame. Omit for runs with no race.
   */
  requestId?: number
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
  /** What the person asked for, independent of whether the transport is running. */
  intentPlaying?: boolean
  /** A hold waiting for the first frame of the current epoch. */
  releasePending?: boolean
  releases?: number
  readinessTimeouts?: number
  readinessFailure?: string | null
  /**
   * How many resumes had to be re-primed because no frame could satisfy them.
   *
   * A resume whose target sits past the newest frame cannot be released on
   * anything that exists, so playback seeks to the frame on screen to make the
   * decoder produce one. Counted because it is a recovery, not a normal path:
   * a number that climbs steadily is the renderer falling behind the transport
   * more often than it should.
   */
  primedResumes?: number
  /** How long the last hold lasted before playback was released. */
  holdMs?: number
  /**
   * Wall-clock milliseconds spent holding the clock at each clip boundary.
   *
   * Listed, never averaged. Each entry is a pause the person sees: the decoder
   * is torn down and rebuilt at a boundary and the clock waits rather than the
   * picture falling behind it. **This is not seamless playback**, which is why
   * it is reported apart from every synchronisation figure.
   */
  seamHoldMs?: number[]
  /** Holds that reached their bound without a correctly associated frame. */
  seamHoldTimeouts?: number
  seamHoldActive?: boolean
  atNs?: number
  positionUs?: number
  playing?: boolean
  playbackState?: number
  durationUs?: number
  presentedUs?: number | null
  /** Playlist window belonging to the latched frame, not the current playhead. */
  presentedWindowIndex?: number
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
  const clips = new Map(project.clips.map((clip) => [clip.id, clip]))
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
      sourceDurationUs: clips.get(item.clipId)?.metadata.duration,
      timelineEndUs: Number(item.timelineEndUs),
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

/** Claim the next request id, before preparing. @experimental */
export function spikeClaim(): number {
  const result = call(() => requireNative().spikeClaim(), 'spikeClaim')
  return typeof result.requestId === 'number' ? result.requestId : 0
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

/**
 * One retained sample, unpacked.
 *
 * Packed across the boundary because a gate reads thousands of these, and named
 * here because a gate that indexes into an array of eighteen longs is one
 * transposition away from a confident wrong answer.
 *
 * @experimental
 */
export interface SpikeSample {
  seq: number
  atNs: number
  positionUs: number
  playing: boolean
  ready: boolean
  epoch: number
  sinceEpochNs: number
  frameId: number
  frameGeneration: number
  frameWindow: number
  framePtsUs: number
  /**
   * When Media3's renderer said this frame was about to go to the surface.
   *
   * The earliest boundary observable here, and the one that separates the
   * owners of a gap: nothing before this is the decoder or the item's
   * preparation, this to {@link SpikeSample.frameAvailableNs} is the video
   * graph, and that to {@link SpikeSample.frameConsumedNs} is this consumer.
   */
  frameMetadataNs: number
  /** The time Media3 *asked* the surface to present at. An intention. */
  frameReleaseNs: number
  /** The time the consumer latched it. The last boundary observable here. */
  frameConsumedNs: number
  frameAvailableNs: number
  coalesced: number
  offered: number
  available: number
  taken: number
  readSpanNs: number
}

/** @experimental */
export function spikeDrain(fromSeq: number, limit = 400): {
  ok: boolean
  rows: SpikeSample[]
  nextSeq: number
  total: number
  dropped: number
} {
  const page = call(() => requireNative().spikeDrain(fromSeq, limit), 'spikeDrain') as {
    ok?: boolean
    rows?: number[][]
    nextSeq?: number
    total?: number
    dropped?: number
  }
  return {
    ok: page.ok === true,
    rows: (page.rows ?? []).map((r) => ({
      seq: r[0]!,
      atNs: r[1]!,
      positionUs: r[2]!,
      playing: (r[3]! & 1) === 1,
      ready: (r[3]! & 2) === 2,
      epoch: r[4]!,
      sinceEpochNs: r[5]!,
      frameId: r[6]!,
      frameGeneration: r[7]!,
      frameWindow: r[8]!,
      framePtsUs: r[9]!,
      frameReleaseNs: r[10]!,
      frameConsumedNs: r[11]!,
      frameAvailableNs: r[12]!,
      coalesced: r[13]!,
      offered: r[14]!,
      available: r[15]!,
      taken: r[16]!,
      readSpanNs: r[17]!,
      frameMetadataNs: r[18] ?? -1,
    })),
    nextSeq: page.nextSeq ?? fromSeq,
    total: page.total ?? 0,
    dropped: page.dropped ?? 0,
  }
}

/** @experimental */
export function spikeRelease(): Record<string, unknown> {
  return call(() => requireNative().spikeRelease(), 'spikeRelease')
}
