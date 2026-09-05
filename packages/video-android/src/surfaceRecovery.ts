/**
 * Deciding that a restored surface is not actually showing anything.
 *
 * After a background, a picker, or any other trip away from the editor, the
 * player and the surface have to find each other again. When that handshake
 * half-succeeds the result is the worst kind of failure: audio plays, the clock
 * advances, no error is reported, and the picture is black. Nothing in the
 * player's own state says anything is wrong, because from its point of view
 * nothing is.
 *
 * So it is decided from the counters instead, and the counters are already
 * separated into the four things that can go wrong — see `Media3State`, where
 * `framesOffered` is the decoder saying a frame is coming and `framesAvailable`
 * is the surface saying one arrived.
 *
 * The point of naming the branch is that the repairs differ. Re-running the
 * handshake fixes a stale generation and does nothing at all for a consumer
 * that has stopped pulling, and "retry everything" would have made both look
 * like the same intermittent bug.
 *
 * @experimental
 */

/** How long a stall must persist before it counts. @experimental */
export const RECOVERY_GRACE_MS = 1500

/** What a sample of the pipeline looked like at one instant. @experimental */
export interface RecoverySample {
  atMs: number
  /** The player's own clock. Advancing means audio is being produced. */
  positionUs: number
  /** Media3 announcing frames. */
  framesOffered: number
  /** The SurfaceTexture receiving them. */
  framesAvailable: number
  /** Frames the consumer actually took. */
  framesLatched: number
  /** Announcements for a generation already retired. */
  framesRejected: number
  /** The generation the producer is filling. */
  pendingGeneration: number
  /** The generation the consumer is watching. */
  consumerGeneration: number
}

/**
 * Which half of the pipeline is broken, or `null` when it is healthy.
 *
 * @experimental
 */
export type StallKind =
  /** Frames arrive and nobody takes them: the consumer or its frame loop. */
  | 'consumer'
  /** Producer and consumer disagree about which surface: a stale handshake. */
  | 'handshake'
  /** The player is running but nothing reaches the surface: attachment. */
  | 'attachment'
  /** Frames are latched and the picture is still wrong: scene or image. */
  | 'resource'

/**
 * Name the branch from two samples.
 *
 * `null` means nothing is wrong *that this can see* — including the ordinary
 * case of a player that is simply not advancing, which is what a paused editor
 * looks like and is not a fault.
 *
 * @experimental
 */
export function classifyStall(since: RecoverySample, now: RecoverySample): StallKind | null {
  // A clock that is not moving is not a stall. Nothing is expected of a player
  // that is paused, ended or buffering, and calling that a fault would make
  // every pause look like a broken surface.
  if (now.positionUs <= since.positionUs) return null

  // Checked before anything else: when the two sides disagree about the
  // generation, every other counter is describing a surface nobody is watching.
  if (
    now.pendingGeneration !== now.consumerGeneration ||
    now.framesRejected > since.framesRejected
  ) {
    return 'handshake'
  }

  const latched = now.framesLatched > since.framesLatched
  if (latched) {
    // The pipeline is delivering. Whatever is wrong is further along — the
    // scene, the image, the matrix — and re-running the handshake would only
    // interrupt something that is working.
    return 'resource'
  }

  const arrived = now.framesAvailable > since.framesAvailable
  if (arrived) return 'consumer'

  // The decoder may or may not be announcing; either way nothing reached the
  // surface, so the player is not attached to the one being watched.
  return 'attachment'
}

/**
 * Whether the stall has lasted long enough to act on.
 *
 * A grace period because none of this is instantaneous: a surface is recreated,
 * a playlist is reconciled and the first frame decoded, and a check that fired
 * inside that window would recover a pipeline that was about to work.
 *
 * @experimental
 */
export function shouldRecover(
  since: RecoverySample,
  now: RecoverySample,
  graceMs: number = RECOVERY_GRACE_MS,
): boolean {
  if (now.atMs - since.atMs < graceMs) return false
  const kind = classifyStall(since, now)
  // `resource` is deliberately excluded: frames are being latched, so the
  // handshake this recovers is not what is wrong, and retrying it would blank a
  // working picture on a timer.
  return kind === 'consumer' || kind === 'handshake' || kind === 'attachment'
}
