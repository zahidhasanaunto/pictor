import { animatedFrameAt } from '@pictor-sdk/video-core'
import type { AnimatedFrameSchedule, Micros, VideoOverlay } from '@pictor-sdk/video-core'

/**
 * The scalar that decides whether a preview picture must be re-recorded because
 * an animated overlay advanced.
 *
 * One static project returns 0 forever, so its existing reuse behaviour is
 * untouched. An animated project changes this only when a schedule selects a
 * different frame index — never merely because time passed.
 *
 * @experimental
 */
export function animatedFrameSignature(
  schedules: Readonly<Record<string, AnimatedFrameSchedule>> | undefined,
  overlays: readonly VideoOverlay[],
  playheadUs: Micros,
): number {
  'worklet'
  if (schedules === undefined) return 0
  let signature = 0
  const ids = Object.keys(schedules)
  for (let i = 0; i < ids.length; i += 1) {
    const id = ids[i]!
    const schedule = schedules[id]
    if (schedule === undefined) continue
    let start = 0
    for (let k = 0; k < overlays.length; k += 1) {
      if (overlays[k]!.id === id) {
        start = overlays[k]!.start
        break
      }
    }
    signature = signature * 131 + animatedFrameAt(schedule, playheadUs - start)
  }
  return signature
}

/**
 * Whether a recorded picture still represents the current preview.
 *
 * Any change to the latched frame, project, overlay revision, live drag,
 * animated frame index or size invalidates it.
 *
 * @experimental
 */
export function composedFrameKeyMatches(
  current: {
    stamp: number
    generation: number
    windowIndex: number
    project: unknown
    overlayRevision: number
    draftKey: number
    animatedFrameKey: number
    width: number
    height: number
  },
  recorded: {
    stamp: number
    generation: number
    windowIndex: number
    project: unknown
    overlayRevision: number
    draftKey: number
    animatedFrameKey: number
    width: number
    height: number
  },
): boolean {
  'worklet'
  return (
    current.stamp === recorded.stamp &&
    current.generation === recorded.generation &&
    current.windowIndex === recorded.windowIndex &&
    current.project === recorded.project &&
    current.overlayRevision === recorded.overlayRevision &&
    current.draftKey === recorded.draftKey &&
    current.animatedFrameKey === recorded.animatedFrameKey &&
    current.width === recorded.width &&
    current.height === recorded.height
  )
}
