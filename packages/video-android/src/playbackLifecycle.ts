/**
 * Who owns playback, and until when.
 *
 * Media3's player is a **process-wide singleton**. Nothing about it ends when
 * the screen that started it goes away, so on a Pixel 7 leaving the editor while
 * playing left the audio running, and backgrounding the app did the same: the
 * picture stopped because its surface was retired, and the sound carried on
 * because nobody had told the player anything.
 *
 * A singleton with no owner is the whole problem, so this gives it one. A screen
 * takes ownership when it mounts and gives it back exactly once — and a screen
 * that mounts afterwards starts from nothing rather than inheriting whatever the
 * last one was doing.
 *
 * ## Two kinds of stopping, deliberately different
 *
 * **Suspend** is temporary: the app went to the background, or the picker came
 * up over the editor. Playback pauses and the player is kept, because the screen
 * is coming back and rebuilding a player it never lost would be a stall the user
 * did nothing to earn.
 *
 * **Teardown** is final: the screen unmounted, or navigation left it. The player
 * is paused *and then* released, in that order, so nothing is audible in the
 * gap. After a teardown this object does nothing at all — a late suspend from a
 * listener that has not been removed yet must not resurrect anything.
 *
 * Neither is a reason to touch the document. Playback stopping says nothing
 * about what the project is or where its playhead should be, and clearing either
 * would turn leaving a screen into an edit.
 *
 * ## Epochs
 *
 * Every stop bumps an epoch, and callbacks carry the epoch they were scheduled
 * under. A poll that fires after the screen backgrounded still runs — clearing
 * an interval is not instantaneous — and `accepts` is how it finds out that the
 * answer it is about to deliver is no longer wanted.
 *
 * @experimental
 */

/** Why playback stopped. Recorded so a log can say which path ran. @experimental */
export type PlaybackStopReason = 'unmount' | 'background' | 'blur'

/** @experimental */
export interface PlaybackLifecycleEffects {
  /** Stop the sound. Must be safe to call when already paused. */
  pause(): void
  /** Give up the native player, and with it audio focus. */
  release(): void
}

/** @experimental */
export interface PlaybackLifecycle {
  /** Whether this screen currently owns running playback. */
  readonly active: boolean
  /** Whether the player has been given back. Final. */
  readonly released: boolean
  /** Why it last stopped, or `null`. */
  readonly reason: PlaybackStopReason | null
  /** Bumped by every stop; callbacks carry the value they were scheduled under. */
  readonly epoch: number
  /** Whether work scheduled under `epoch` may still act. */
  accepts(epoch: number): boolean
  /** Pause and keep the player. Idempotent within one suspension. */
  suspend(reason: PlaybackStopReason): void
  /** Become active again. Idempotent; ignored after teardown. */
  resume(): void
  /** Pause, then release, exactly once, forever. */
  teardown(reason: PlaybackStopReason): void
}

/** @experimental */
export function createPlaybackLifecycle(
  effects: PlaybackLifecycleEffects,
): PlaybackLifecycle {
  let active = true
  let released = false
  let reason: PlaybackStopReason | null = null
  let epoch = 1

  return {
    get active() {
      return active
    },
    get released() {
      return released
    },
    get reason() {
      return reason
    },
    get epoch() {
      return epoch
    },

    accepts(at) {
      // Never after teardown, whatever epoch is offered: the player is gone and
      // there is nothing a late callback could correctly do with it.
      if (released) return false
      return active && at === epoch
    },

    suspend(why) {
      if (released || !active) return
      active = false
      reason = why
      epoch += 1
      effects.pause()
    },

    resume() {
      if (released || active) return
      active = true
      reason = null
      epoch += 1
    },

    teardown(why) {
      if (released) return
      const wasActive = active
      released = true
      active = false
      reason = why
      epoch += 1
      /*
        Pause first, then release — and only if it was still running.

        Releasing a playing player is the one ordering that can be heard: the
        release is not instantaneous, and the gap between "still playing" and
        "gone" is exactly the audio that outlived the screen. A screen torn down
        while already suspended was paused on the way in, so pausing it again
        would be a native call that says nothing.
      */
      if (wasActive) effects.pause()
      effects.release()
    },
  }
}
