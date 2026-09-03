import type { Micros } from './time'

/**
 * Cadence: which source frame each output frame shows.
 *
 * `setSpeed` re-times an item without resampling it. A 30 fps source clipped to
 * 30 frames stays 30 frames at every rate; only the interval moves — 16 666 µs
 * at 2×, 66 666 µs at 0.5×. That is a correct *timeline* and the wrong *file*:
 * an export contract that promises 30 fps cannot ship a clip whose real cadence
 * is 15 or 60, and clips at different rates cannot be concatenated without
 * re-encoding unless they already share one grid.
 *
 * So the rate is applied to the timeline by Media3, and the cadence is decided
 * here. Below 1× output frames repeat a source frame; above 1× source frames are
 * skipped. Both are deterministic, and both are visible in the exported pixels —
 * which is what lets a provenance ramp confirm the rule was actually followed
 * rather than approximated.
 *
 * ## The rule
 *
 * For output frame `k` at target rate `f`:
 *
 * ```
 * outputPtsUs = round(k * 1e6 / f)                                  // container
 * sourceFrame = floor(sourceStartUs * sourceFps / 1e6
 *                     + k * (speed * sourceFps / f))                // picture
 * ```
 *
 * Sample the source at the instant the output frame is shown, and take the frame
 * that is on screen at that instant — the last one at or before it. Not the
 * nearest: nearest would round forward across a boundary and show a frame before
 * its own start time, which is a different picture from the one the timeline
 * says is playing.
 *
 * **The frame index is computed as a ratio, not from the rounded timestamp.**
 * `outputPtsUs` is an integer because a container demands one, and at 30 fps
 * frame 1 is stored as 33 333 µs rather than 33 333.33. Sampling the source at
 * that stored value lands a third of a microsecond inside frame 0, so a 1×
 * export would repeat every third frame while looking arithmetically correct.
 * The ratio form has no such loss: at 1× it reduces to `k`, exactly.
 *
 * Everything else follows. Below 1× consecutive output instants land inside one
 * source frame, so it repeats. Above 1× they step over source frames, so those
 * are dropped. No separate slow and fast paths, and no interpolation: a repeated
 * frame is a frame the source actually contains, and a blended one is not.
 *
 * @experimental
 */

/** The schema this build produces and accepts. @experimental */
export const VIDEO_RESAMPLE_VERSION = 1

/** @experimental */
export interface ResampleRequest {
  /** Trim start in **source** time. Clipping is never expressed in output time. */
  sourceStartUs: Micros
  /** Trim end in source time, exclusive. */
  sourceEndUs: Micros
  /** Playback rate. `2` is twice as fast, so half as long. */
  speed: number
  /** The source's own frame rate. */
  sourceFps: number
  /** The grid every intermediate must land on before concatenation. */
  targetFps: number
}

/** @experimental */
export interface ResampledFrame {
  /** Position in the output, from 0. */
  outputIndex: number
  /** Presentation time in the output, on the target grid. */
  outputPtsUs: Micros
  /** Which source frame is shown. Repeats below 1×; skips above 1×. */
  sourceFrameIndex: number
  /** The instant sampled in source time. */
  sourceTimeUs: Micros
}

/** @experimental */
export interface ResamplePlan {
  version: number
  /** Source length ÷ rate. What the item occupies on the timeline. */
  durationUs: Micros
  /** `round(durationUs × targetFps)`, the count the contract promises. */
  frameCount: number
  frames: readonly ResampledFrame[]
  /** Source frames the trim contains, and how many the plan actually uses. */
  sourceFrameCount: number
  usedSourceFrameCount: number
  /** Output frames that repeat their predecessor's source frame. */
  repeatedFrameCount: number
  /** Source frames inside the trim that no output frame shows. */
  droppedSourceFrameCount: number
}

/** What is wrong with a request, or an empty list. @experimental */
export function validateResampleRequest(request: ResampleRequest): string[] {
  const problems: string[] = []
  const finite = (v: number) => Number.isFinite(v)
  if (!finite(request.sourceStartUs) || request.sourceStartUs < 0) {
    problems.push('sourceStartUs is not a non-negative finite number')
  }
  if (!finite(request.sourceEndUs) || request.sourceEndUs <= request.sourceStartUs) {
    problems.push('sourceEndUs is not after sourceStartUs')
  }
  // A rate of zero is a still frame of unbounded length, not a slow one, and
  // negative is a reversal this contract does not describe.
  if (!finite(request.speed) || request.speed <= 0) problems.push('speed is not a positive finite number')
  if (!finite(request.sourceFps) || request.sourceFps <= 0) problems.push('sourceFps is not positive')
  if (!finite(request.targetFps) || request.targetFps <= 0) problems.push('targetFps is not positive')
  return problems
}

/**
 * Plan one clip's cadence.
 *
 * Pure: no clock, no device, no encoder. The same request always gives the same
 * plan, and the plan is the thing a backend is checked against — not the other
 * way round.
 *
 * @experimental
 */
export function resampleClip(request: ResampleRequest): ResamplePlan {
  const problems = validateResampleRequest(request)
  if (problems.length > 0) throw new Error(`invalid resample request: ${problems.join('; ')}`)

  const { sourceStartUs, sourceEndUs, speed, sourceFps, targetFps } = request
  const sourceSpanUs = sourceEndUs - sourceStartUs
  const durationUs = sourceSpanUs / speed
  const frameCount = Math.round((durationUs * targetFps) / 1_000_000)

  // The trim's own frames, as source indices. `firstSourceFrame` is the frame
  // showing at the trim's start, which is the one at or before it.
  const firstSourceFrame = Math.floor((sourceStartUs * sourceFps) / 1_000_000)
  const lastSourceFrame = Math.max(
    firstSourceFrame,
    Math.ceil((sourceEndUs * sourceFps) / 1_000_000) - 1,
  )
  const sourceFrameCount = lastSourceFrame - firstSourceFrame + 1

  // Source frames advanced per output frame. At 1× on a matching grid this is
  // exactly 1, so the plan is the identity and cannot drift.
  const advance = (speed * sourceFps) / targetFps
  const startFrameExact = (sourceStartUs * sourceFps) / 1_000_000

  const frames: ResampledFrame[] = []
  const used: Record<string, true> = {}
  let repeatedFrameCount = 0
  let previous = -1
  for (let k = 0; k < frameCount; k += 1) {
    const outputPtsUs = Math.round((k * 1_000_000) / targetFps)
    const exactFrame = startFrameExact + k * advance
    const sourceTimeUs = Math.round((exactFrame * 1_000_000) / sourceFps)
    /*
      Clamped to the trim.

      Rounding at the last output frame can land a hair past `sourceEndUs`, and
      a frame from beyond the trim is content the timeline never asked for. It
      is the trim's final frame that should repeat, not the next clip's first.

      The epsilon guards the other end: a ratio that is mathematically integral
      can land microscopically below it in binary, which would silently show the
      previous frame at every boundary.
    */
    const raw = Math.floor(exactFrame + 1e-9)
    const sourceFrameIndex = Math.min(lastSourceFrame, Math.max(firstSourceFrame, raw))
    if (sourceFrameIndex === previous) repeatedFrameCount += 1
    previous = sourceFrameIndex
    used[String(sourceFrameIndex)] = true
    frames.push({ outputIndex: k, outputPtsUs, sourceFrameIndex, sourceTimeUs })
  }

  const usedSourceFrameCount = Object.keys(used).length
  return {
    version: VIDEO_RESAMPLE_VERSION,
    durationUs: durationUs,
    frameCount,
    frames,
    sourceFrameCount,
    usedSourceFrameCount,
    repeatedFrameCount,
    droppedSourceFrameCount: sourceFrameCount - usedSourceFrameCount,
  }
}

/**
 * Where a clip's frames sit once the whole timeline is laid out.
 *
 * Native is given `timelineOffsetUs` and adds it to the presentation time its
 * own encoding pass reports. That is one addition, not project timing: the
 * offset is the accumulated duration of everything before this clip, and
 * accumulating it is exactly the arithmetic that must not exist twice.
 *
 * @experimental
 */
export interface ClipShard {
  /** Index in the timeline, so a report can name the clip that failed. */
  index: number
  timelineOffsetUs: Micros
  request: ResampleRequest
  plan: ResamplePlan
}

/**
 * Lay out a whole timeline of trimmed, re-timed clips.
 *
 * Offsets accumulate from each clip's **planned frame count**, not from its
 * ideal duration: the grid is the contract, and a clip that lands one frame
 * short must not push the next clip half a frame off the grid to compensate.
 *
 * @experimental
 */
export function planClipShards(requests: readonly ResampleRequest[], targetFps: number): ClipShard[] {
  const shards: ClipShard[] = []
  let offsetUs = 0
  for (let index = 0; index < requests.length; index += 1) {
    const request = requests[index]!
    const plan = resampleClip(request)
    shards.push({ index, timelineOffsetUs: offsetUs, request, plan })
    offsetUs += Math.round((plan.frameCount * 1_000_000) / targetFps)
  }
  return shards
}
