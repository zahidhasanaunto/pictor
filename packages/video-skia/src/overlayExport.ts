import { ANIMATED_RASTER_BUDGET_BYTES, type SceneCommand, type Size, type VideoScene } from '@pictor-sdk/video-core'
import {
  revisionOf,
  type OverlayRenderer, rendererForType, type OverlayExportResource, type OverlayRegistry,
} from './overlays'

/**
 * Collecting the overlay rasters an export needs, or refusing to start.
 *
 * The rule this exists to enforce: **an overlay the scene names and the backend
 * cannot draw must fail the export, naming the overlay and its type.** Omitting
 * it produces a file that is missing something the timeline says is on screen,
 * and nothing downstream can tell that from a file that never had it. A host
 * that registers an overlay type without a `prepareExport` gets a clear failure
 * the first time it exports, rather than a silently incomplete video.
 *
 * @experimental
 */

/** @experimental */
export interface OverlayExportPlan {
  /** Ready resources, one per overlay the scene names. */
  resources: OverlayExportResource[]
  /** Overlays whose renderer is still resolving something. An exporter may wait. */
  pending: string[]
  /** Overlays that cannot be exported at all, with a reason each. */
  invalid: { overlayId: string; kind: string; reason: string }[]
}

/**
 * Ask every overlay in `scene` for an export resource.
 *
 * `rasterScale` is output pixels per project unit. It reaches the renderer and
 * nothing else: measurement, wrapping and placement are computed in project
 * units, so the same scene produces the same layout at every export size.
 *
 * @experimental
 */
export function prepareOverlayExports(
  scene: VideoScene,
  registry: OverlayRegistry,
  resources: Readonly<Record<string, unknown>>,
  rasterScale: number,
  /**
   * Discard a sidecar this call staged. Supplied by whoever owns the sink.
   *
   * Only used to roll back an attempt that cannot complete. Without it a
   * failure partway through staging leaves the files written before it, and
   * the run that failed is the one nobody comes back to tidy.
   */
  release?: (file: string) => void,
): OverlayExportPlan {
  const plan: OverlayExportPlan = { resources: [], pending: [], invalid: [] }
  const seen: Record<string, string> = {}

  for (let i = 0; i < scene.commands.length; i += 1) {
    const command = scene.commands[i]!
    if (command.op !== 'overlay') continue

    const renderer = rendererForType(registry, command.kind)
    if (!renderer) {
      plan.invalid.push({
        overlayId: command.overlayId,
        kind: command.kind,
        reason: `no renderer claims overlay type '${command.kind}'`,
      })
      continue
    }
    if (!renderer.prepareExport) {
      // A host overlay that draws in preview and has no portable form. Named,
      // not dropped: the export fails and says which overlay and which type.
      plan.invalid.push({
        overlayId: command.overlayId,
        kind: command.kind,
        reason: `renderer for '${command.kind}' has no prepareExport, so it cannot be exported`,
      })
      continue
    }

    const prepared = renderer.prepareExport(
      command.overlayId,
      resources[command.resourceId],
      {
        projectSize: scene.projectSize,
        timeUs: scene.timeUs,
        rasterScale,
        resourceId: command.resourceId,
      },
    )
    if (prepared.status === 'pending') {
      plan.pending.push(command.overlayId)
      continue
    }
    if (prepared.status === 'invalid') {
      plan.invalid.push({
        overlayId: command.overlayId,
        kind: command.kind,
        reason: prepared.reason,
      })
      continue
    }

    const resource = prepared.resource
    const problem = describeResourceProblem(resource)
    if (problem) {
      plan.invalid.push({ overlayId: command.overlayId, kind: command.kind, reason: problem })
      continue
    }
    /*
      Two overlays sharing a resource id is a collision, not a saving.

      Ids address bytes on the far side of a boundary. If two overlays claimed
      one id, the backend would upload whichever arrived last and draw it under
      both names — the wrong picture, twice, with nothing malformed anywhere.
    */
    const previous = seen[resource.resourceId]
    if (previous !== undefined) {
      plan.invalid.push({
        overlayId: command.overlayId,
        kind: command.kind,
        reason: `resource id '${resource.resourceId}' is already used by overlay '${previous}'`,
      })
      continue
    }
    seen[resource.resourceId] = command.overlayId
    plan.resources.push(resource)
  }

  /*
    A refused plan keeps none of its sidecars.

    Unlike the program path below, this one stages as it goes — it asks each
    renderer for a resource directly, and a resource is bytes on disk. So an
    overlay that refuses partway through leaves behind everything prepared
    before it, for an export the caller is about to abandon. Pending counts too:
    the caller comes back and prepares again, and the files from the attempt
    that waited are never named a second time.
  */
  if (plan.invalid.length > 0 || plan.pending.length > 0) {
    for (const resource of plan.resources) {
      if (resource.file) release?.(resource.file)
    }
    plan.resources.length = 0
  }

  return plan
}

/**
 * Prepare every overlay a **whole program** names, once each.
 *
 * A per-scene pass is not enough. An overlay that appears only in a later
 * segment must still be staged before Transformer starts — discovering it
 * mid-export means a partial file and an encoder to unwind, and the frames
 * already written are silently missing it.
 *
 * Preparation is deduplicated by resource id: an overlay spanning forty
 * segments is rasterised once, not forty times. The same id resolving to
 * *different* content is a refusal rather than a last-writer-wins, because the
 * backend uploads one set of bytes under that name and would draw it under
 * both.
 *
 * @experimental
 */
export function prepareProgramOverlayExports(
  program: { segments: readonly { commands: readonly SceneCommand[] }[] },
  projectSize: Size,
  registry: OverlayRegistry,
  resources: Readonly<Record<string, unknown>>,
  rasterScale: number,
  /**
   * Discard a sidecar this call staged. Supplied by whoever owns the sink.
   *
   * Only used to roll back an attempt that cannot complete. Without it a
   * failure partway through staging leaves the files written before it, and
   * the run that failed is the one nobody comes back to tidy.
   */
  release?: (file: string) => void,
): OverlayExportPlan {
  /*
    Every distinct overlay first, then one preparation each.

    Preparing per segment and deduplicating afterwards does not work: a
    rasteriser stages a fresh sidecar every time it is asked, so the same
    overlay spanning two segments produces two files and then fails its own
    identity check. It also rasterises text once per segment, which for a
    caption held across a whole timeline is the same bitmap encoded dozens of
    times.
  */
  const order: { overlayId: string; resourceId: string; kind: string }[] = []
  const owner: Record<string, string> = {}
  const plan: OverlayExportPlan = { resources: [], pending: [], invalid: [] }

  for (let i = 0; i < program.segments.length; i += 1) {
    const commands = program.segments[i]!.commands
    for (let k = 0; k < commands.length; k += 1) {
      const command = commands[k]!
      if (command.op !== 'overlay') continue
      /*
        An overlay may name several resources over time.

        An animated image names one resource per distinct frame, so the scene
        program selects a different id at different instants. Those are distinct
        byte sets and must each be prepared once; rejecting the second id as a
        contradiction — right for a single static raster — would make animation
        impossible.
      */
      const claimed = owner[command.resourceId]
      if (claimed !== undefined) {
        if (claimed !== command.overlayId) {
          plan.invalid.push({
            overlayId: command.overlayId,
            kind: command.kind,
            reason: `resource id '${command.resourceId}' is already used by overlay '${claimed}'`,
          })
        }
        continue
      }
      owner[command.resourceId] = command.overlayId
      order.push({ overlayId: command.overlayId, resourceId: command.resourceId, kind: command.kind })
    }
  }

  /*
    Preflight, then staging — two passes, and the second only runs if the first
    found nothing wrong.

    One pass that stages as it goes writes sidecars for the overlays it reaches
    before the one that refuses. Those files are released afterwards, so nothing
    leaks, but they were rasterised, encoded and written for an export that was
    never going to happen — and whether any were written depended on which order
    the segments happened to name the overlays in.

    `measure` is the right question to ask first: it answers ready, pending or
    invalid from what the renderer already knows, without producing bytes.
  */
  const contextFor = (resourceId: string) => ({
    projectSize,
    // Deliberately zero. Which segment a resource was named in must not change
    // what it contains.
    timeUs: 0,
    rasterScale,
    resourceId,
  })

  /** The renderers this batch depends on, and the revision each was read at. */
  const revisions = new Map<OverlayRenderer, number>()
  const measuredOverlays = new Map<string, 'ready' | 'pending' | 'invalid'>()
  const preflighted: {
    entry: { overlayId: string; resourceId: string; kind: string }
    renderer: OverlayRenderer
  }[] = []
  let estimatedBytes = 0

  for (let i = 0; i < order.length; i += 1) {
    const entry = order[i]!
    const renderer = rendererForType(registry, entry.kind)
    if (!renderer) {
      plan.invalid.push({
        overlayId: entry.overlayId,
        kind: entry.kind,
        reason: `no renderer claims overlay type '${entry.kind}'`,
      })
      continue
    }
    if (!renderer.prepareExport) {
      plan.invalid.push({
        overlayId: entry.overlayId,
        kind: entry.kind,
        reason: `renderer for '${entry.kind}' has no prepareExport, so it cannot be exported`,
      })
      continue
    }
    if (!revisions.has(renderer)) revisions.set(renderer, revisionOf(renderer))
    let state = measuredOverlays.get(entry.overlayId)
    if (state === undefined) {
      const measured = renderer.measure(
        entry.overlayId,
        resources[entry.resourceId],
        contextFor(entry.resourceId),
      )
      if (measured.status === 'invalid') {
        // Terminal. Never reported as pending, however it arrived: waiting for
        // something that cannot resolve is advice that never comes good.
        plan.invalid.push({ overlayId: entry.overlayId, kind: entry.kind, reason: measured.reason })
        state = 'invalid'
      } else if (measured.status === 'pending') {
        plan.pending.push(entry.overlayId)
        state = 'pending'
      } else {
        state = 'ready'
      }
      measuredOverlays.set(entry.overlayId, state)
    }
    if (state !== 'ready') continue
    const estimate = renderer.estimateExportBytes?.(entry.overlayId, resources[entry.resourceId], contextFor(entry.resourceId))
    if (typeof estimate === 'number' && Number.isFinite(estimate) && estimate > 0) {
      estimatedBytes += estimate
    }
    preflighted.push({ entry, renderer })
  }

  // Nothing is staged while anything is unresolved or refused. Every name the
  // caller needs is already collected.
  if (plan.pending.length > 0 || plan.invalid.length > 0) return plan

  /*
    The animated-raster budget is checked before the first sidecar exists.

    A renderer that knows its frame dimensions can answer this from the resource
    alone. Refusing after staging would still be correct but would have written
    up to the budget first.
  */
  if (estimatedBytes > ANIMATED_RASTER_BUDGET_BYTES) {
    plan.invalid.push({
      overlayId: '*',
      kind: 'overlay',
      reason: `animated raster budget exceeded: ${estimatedBytes} bytes is over the ${ANIMATED_RASTER_BUDGET_BYTES}-byte limit`,
    })
    return plan
  }

  /** Roll the attempt back, so a partial batch never survives. */
  const unwind = () => {
    for (const resource of plan.resources) {
      if (resource.file) release?.(resource.file)
    }
    plan.resources.length = 0
  }

  let stagedBytes = 0
  for (let i = 0; i < preflighted.length; i += 1) {
    const { entry, renderer } = preflighted[i]!
    const prepared = renderer.prepareExport!(
      entry.overlayId,
      resources[entry.resourceId],
      contextFor(entry.resourceId),
    )
    if (prepared.status === 'pending') {
      unwind()
      plan.pending.push(entry.overlayId)
      return plan
    }
    if (prepared.status === 'invalid') {
      unwind()
      plan.invalid.push({ overlayId: entry.overlayId, kind: entry.kind, reason: prepared.reason })
      return plan
    }
    const problem = describeResourceProblem(prepared.resource)
    if (problem) {
      unwind()
      plan.invalid.push({ overlayId: entry.overlayId, kind: entry.kind, reason: problem })
      return plan
    }
    if (prepared.resource.resourceId !== entry.resourceId) {
      unwind()
      plan.invalid.push({
        overlayId: entry.overlayId,
        kind: entry.kind,
        reason: `renderer prepared '${prepared.resource.resourceId}' for resource '${entry.resourceId}'`,
      })
      return plan
    }
    plan.resources.push(prepared.resource)
    stagedBytes += prepared.resource.byteLength
  }

  // For renderers that could not estimate, the post-staging total is the
  // backstop; it unwinds and leaves nothing behind.
  if (stagedBytes > ANIMATED_RASTER_BUDGET_BYTES) {
    unwind()
    plan.invalid.push({
      overlayId: '*',
      kind: 'overlay',
      reason: `animated raster budget exceeded: ${stagedBytes} bytes is over the ${ANIMATED_RASTER_BUDGET_BYTES}-byte limit`,
    })
    return plan
  }

  /*
    One batch, one revision.

    A font arriving mid-staging replaces prepared entries, so an export could
    otherwise carry one overlay rasterised before the change and another after
    it — each individually valid and the pair inconsistent. Refused and named,
    rather than mixed.
  */
  for (const [renderer, at] of revisions) {
    if (revisionOf(renderer) !== at) {
      unwind()
      plan.invalid.push({
        overlayId: '*',
        kind: 'overlay',
        reason: 'the overlays changed while the export was preparing; nothing was kept',
      })
      return plan
    }
  }

  return plan
}

/** What is wrong with a descriptor, or `null`. @experimental */
export function describeResourceProblem(resource: OverlayExportResource): string | null {
  const positive = (v: number) => Number.isFinite(v) && v > 0
  if (!resource.resourceId) return 'resource has no id'
  if (!positive(resource.size.width) || !positive(resource.size.height)) {
    return 'project-space size is not positive and finite'
  }
  const bounds = resource.rasterBounds
  if (!bounds) return 'resource has no rasterBounds'
  if (!Number.isFinite(bounds.x) || !Number.isFinite(bounds.y)) {
    // Negative is expected; non-finite is not.
    return 'rasterBounds origin is not finite'
  }
  if (!positive(bounds.width) || !positive(bounds.height)) {
    return 'rasterBounds is empty'
  }
  if (!positive(resource.rasterScale)) return 'rasterScale is not positive and finite'
  if (!Number.isInteger(resource.rasterWidth) || !positive(resource.rasterWidth)) {
    return 'rasterWidth is not a positive integer'
  }
  if (!Number.isInteger(resource.rasterHeight) || !positive(resource.rasterHeight)) {
    return 'rasterHeight is not a positive integer'
  }
  /*
    The raster must be exactly the size its bounds and scale imply.

    Two numbers that can disagree will: a producer that snapped its bounds but
    rasterised at the unsnapped size shifts the bitmap by a fraction of a pixel
    everywhere, which reads as soft text rather than as a bug.
  */
  const expectedW = Math.round(bounds.width * resource.rasterScale)
  const expectedH = Math.round(bounds.height * resource.rasterScale)
  if (resource.rasterWidth !== expectedW || resource.rasterHeight !== expectedH) {
    return `raster is ${resource.rasterWidth}x${resource.rasterHeight}, but bounds ${bounds.width}x${bounds.height} at scale ${resource.rasterScale} imply ${expectedW}x${expectedH}`
  }
  if (resource.format !== 'rgba8888') return `unsupported format '${resource.format}'`
  if (resource.colorSpace !== 'srgb') return `unsupported colour space '${resource.colorSpace}'`
  if (!resource.file) return 'resource has no sidecar file'
  // The one arithmetic relation that makes a raw sidecar self-checking.
  const expected = resource.rasterWidth * resource.rasterHeight * 4
  if (resource.byteLength !== expected) {
    return `byteLength ${resource.byteLength} is not ${resource.rasterWidth}x${resource.rasterHeight}x4 = ${expected}`
  }
  if (!Number.isFinite(resource.checksum)) return 'checksum is not a number'
  return null
}
