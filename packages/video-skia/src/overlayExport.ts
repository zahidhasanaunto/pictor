import type { SceneCommand, Size, VideoScene } from '@pictor/video-core'
import { rendererForType, type OverlayExportResource, type OverlayRegistry } from './overlays'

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
      { projectSize: scene.projectSize, timeUs: scene.timeUs, rasterScale },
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
  const byOverlay: Record<string, string> = {}
  const owner: Record<string, string> = {}
  const plan: OverlayExportPlan = { resources: [], pending: [], invalid: [] }

  for (let i = 0; i < program.segments.length; i += 1) {
    const commands = program.segments[i]!.commands
    for (let k = 0; k < commands.length; k += 1) {
      const command = commands[k]!
      if (command.op !== 'overlay') continue
      const seen = byOverlay[command.overlayId]
      if (seen !== undefined) {
        if (seen !== command.resourceId) {
          plan.invalid.push({
            overlayId: command.overlayId,
            kind: command.kind,
            reason: `overlay '${command.overlayId}' names resource '${seen}' in one segment and '${command.resourceId}' in another`,
          })
        }
        continue
      }
      /*
        One id, one set of bytes.

        Ids address bytes on the far side of a boundary. Two overlays claiming
        one id would have the backend upload whichever arrived last and draw it
        under both names — the wrong picture twice, with nothing malformed.
      */
      const claimed = owner[command.resourceId]
      if (claimed !== undefined) {
        plan.invalid.push({
          overlayId: command.overlayId,
          kind: command.kind,
          reason: `resource id '${command.resourceId}' is already used by overlay '${claimed}'`,
        })
        continue
      }
      byOverlay[command.overlayId] = command.resourceId
      owner[command.resourceId] = command.overlayId
      order.push({ overlayId: command.overlayId, resourceId: command.resourceId, kind: command.kind })
    }
  }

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
    const prepared = renderer.prepareExport(entry.overlayId, resources[entry.resourceId], {
      projectSize,
      // Deliberately zero. One static raster per overlay: which segment it was
      // prepared from must not be able to change it.
      timeUs: 0,
      rasterScale,
    })
    if (prepared.status === 'pending') {
      plan.pending.push(entry.overlayId)
      continue
    }
    if (prepared.status === 'invalid') {
      plan.invalid.push({ overlayId: entry.overlayId, kind: entry.kind, reason: prepared.reason })
      continue
    }
    const problem = describeResourceProblem(prepared.resource)
    if (problem) {
      plan.invalid.push({ overlayId: entry.overlayId, kind: entry.kind, reason: problem })
      continue
    }
    plan.resources.push(prepared.resource)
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
