import { useEffect } from 'react'
import { useSharedValue, type SharedValue } from 'react-native-reanimated'
import { runOnUI } from 'react-native-worklets'

/**
 * Is the UI runtime's frame loop alive, and are our callbacks still in it?
 *
 * ## The question this exists to answer
 *
 * The composition tick stops when music preview is active. `takeCalls` is
 * counted before the latch takes its lock, so the tick is not blocked inside
 * the consumer — it is not running at all. Three things produce that, and they
 * need completely different fixes:
 *
 * | independent rAF | registry | active set | meaning |
 * | --- | --- | --- | --- |
 * | rising | has our ids | contains them | the callbacks run; the fault is inside them |
 * | rising | has our ids | contains them, ticks flat | Reanimated's own driver loop died |
 * | rising | missing an id | — | a registration was dropped — ownership |
 * | **flat** | — | — | the whole UI runtime stopped scheduling |
 *
 * Nothing in the existing counters separates these, because every one of them
 * is incremented *by* the callback whose liveness is in question. A counter
 * that only rises when the thing works cannot describe the thing not working.
 *
 * ## Why it reads Reanimated's internals
 *
 * `global._frameCallbackRegistry` is private. Reading it is the only way to
 * distinguish "deregistered" from "registered but never called", and that
 * distinction is the whole point — a public API that told us would make this
 * file unnecessary. It is diagnostics-only, it is read-only, and it is written
 * defensively so a shape change degrades to `-1` rather than throwing on the UI
 * runtime and taking the render loop down with it.
 *
 * ## Why the liveness counter is not a frame callback
 *
 * It uses `requestAnimationFrame` directly, so it shares nothing with the
 * registry it is measuring. A probe built on `useFrameCallback` would stop for
 * exactly the same reasons as the thing it is supposed to be observing, and
 * would report the failure as silence.
 */
export interface FrameRuntimeProbe {
  /** An independent UI-runtime rAF chain. Flat means the runtime itself stopped. */
  rafTicks: SharedValue<number>
  /** Reanimated's `activeFrameCallbacks.size`, or -1 if unreadable. */
  activeCallbacks: SharedValue<number>
  /** Reanimated's `frameCallbackRegistry.size`, or -1 if unreadable. */
  registeredCallbacks: SharedValue<number>
  /** `nextCallId`. Each increment abandoned a driver loop. */
  nextCallId: SharedValue<number>
  /** Set if reading the registry threw, so a blank reading is never read as zero. */
  probeError: SharedValue<string>
}

export function useFrameRuntimeProbe(): FrameRuntimeProbe {
  const rafTicks = useSharedValue(0)
  const activeCallbacks = useSharedValue(-1)
  const registeredCallbacks = useSharedValue(-1)
  const nextCallId = useSharedValue(-1)
  const probeError = useSharedValue('')

  useEffect(() => {
    // A generation, so a remount's chain replaces the old one rather than
    // running beside it and doubling the rate.
    const started = { alive: true }
    runOnUI(
      (
        ticks: SharedValue<number>,
        active: SharedValue<number>,
        registered: SharedValue<number>,
        callId: SharedValue<number>,
        err: SharedValue<string>,
      ) => {
        'worklet'
        const g = globalThis as unknown as {
          __pictorProbeGeneration?: number
          _frameCallbackRegistry?: {
            frameCallbackRegistry: Map<number, unknown>
            activeFrameCallbacks: Set<number>
            nextCallId: number
          }
        }
        const generation = (g.__pictorProbeGeneration ?? 0) + 1
        g.__pictorProbeGeneration = generation

        const loop = () => {
          if (g.__pictorProbeGeneration !== generation) return
          ticks.value += 1
          try {
            const reg = g._frameCallbackRegistry
            if (reg) {
              active.value = reg.activeFrameCallbacks.size
              registered.value = reg.frameCallbackRegistry.size
              callId.value = reg.nextCallId
            } else {
              err.value = 'no registry'
            }
          } catch (e) {
            // Never rethrow: an exception here would leave the chain dead and
            // report the probe's own failure as the subject's.
            err.value = String(e).slice(0, 80)
          }
          requestAnimationFrame(loop)
        }
        requestAnimationFrame(loop)
      },
    )(rafTicks, activeCallbacks, registeredCallbacks, nextCallId, probeError)

    return () => {
      started.alive = false
      runOnUI(() => {
        'worklet'
        const g = globalThis as unknown as { __pictorProbeGeneration?: number }
        g.__pictorProbeGeneration = (g.__pictorProbeGeneration ?? 0) + 1
      })()
    }
  }, [rafTicks, activeCallbacks, registeredCallbacks, nextCallId, probeError])

  return { rafTicks, activeCallbacks, registeredCallbacks, nextCallId, probeError }
}
