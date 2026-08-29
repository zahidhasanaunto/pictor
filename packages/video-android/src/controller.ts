/**
 * The worklet-safe controller.
 *
 * A native `jsi::HostObject` shared with the UI runtime by Worklets, which
 * carries the same C++ instance rather than a copy. Every method is
 * synchronous and allocation-minimal so a display-frame callback can use it
 * without allocating: the selected descriptor is cached natively and read back
 * through separate accessors instead of being returned as an object.
 *
 * **Only integers and atomics cross.** No runtime-specific JSI value is stored
 * on either side, so nothing can leak from one runtime into another.
 *
 * @experimental
 */
export interface VideoController {
  /** Authoritative media time, straight from the audio clock. */
  mediaTimeUs(): number
  /**
   * Select the newest frame due at `nowUs`, or -1 to keep what is shown.
   *
   * Never selects a frame whose time has not come: a descriptor with a future
   * presentation time stays in the queue.
   */
  select(nowUs: number): number
  /** Address of the last selected frame's buffer. Valid until it is retired. */
  selectedPointer(): bigint
  selectedPtsUs(): number
  /** Hand a slot back once the renderer has stopped drawing it. */
  retire(slot: number): void
  generation(): number
  readyDepth(): number
  /** Throttled diagnostics only — never called from the frame path. */
  counters(): {
    pushed: number
    evicted: number
    selected: number
    retired: number
    flushedByGeneration: number
    visibleLatencyUs: number
    readyDepth: number
  }
}

/** The installed controller, or undefined before `installController`. */
export function getVideoController(): VideoController | undefined {
  return (globalThis as Record<string, unknown>).__pictorVideoController as
    | VideoController
    | undefined
}
