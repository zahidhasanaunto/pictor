import type { VideoSceneProgram } from '@pictor-sdk/video-core'

/**
 * What the host must supply to get overlays into an export.
 *
 * The same shape `@pictor-sdk/video-android` asks for, because it is the same
 * work: a host wires its registry, its prepared resources and its raster sink
 * behind one call — typically `prepareProgramOverlayExports` from
 * `@pictor-sdk/video-skia`. Injecting the whole step rather than its inputs is
 * what keeps this package free of a renderer dependency.
 *
 * @experimental
 */
export interface OverlayResourceDescriptor {
  overlayId: string
  resourceId: string
  rasterBounds: { x: number; y: number; width: number; height: number }
  rasterWidth: number
  rasterHeight: number
  file: string
}

/** @experimental */
export interface OverlayPreparationResult {
  resources: readonly OverlayResourceDescriptor[]
  /** Still resolving. An export must not proceed and omit them. */
  pending: readonly string[]
  /** Cannot be exported at all. */
  invalid: readonly { overlayId: string; kind: string; reason: string }[]
}

/** One overlay, placed and timed, as Core Animation will draw it. @experimental */
export interface IosOverlayLayer {
  file: string
  /** Raster pixels, which is what the file holds. */
  rasterWidth: number
  rasterHeight: number
  /** On-screen size in project units, which is what the layer is drawn at. */
  width: number
  height: number
  centreX: number
  centreY: number
  matrix: readonly [number, number, number, number, number, number]
  opacity: number
  z: number
  fromUs: number
  toUs: number
}

/**
 * Turn a project's overlays into placed, timed layers.
 *
 * One layer per **span** — a maximal run of consecutive scene segments where an
 * overlay appears unchanged. An overlay that moves therefore becomes a sequence
 * of layers, which is how the compiled program already expresses it; the
 * alternative would be for this code to invent an animation between two
 * placements the resolver never said were connected.
 *
 * Placement and timing come from the compiled scene program — the shared
 * resolver — which is taken as an argument rather than compiled here, so the
 * program these layers are built from is byte-for-byte the one the host
 * rasterised against. Compiling it twice would allow the rasters and the
 * placements to describe different scenes.
 *
 * @experimental
 */
export function overlayLayersFor(
  program: VideoSceneProgram,
  prepare: OverlayPreparationResult,
  problems: string[],
): IosOverlayLayer[] {
  for (const overlay of prepare.pending) {
    problems.push(`overlay ${overlay}: still resolving; the export would omit it`)
  }
  for (const overlay of prepare.invalid) {
    problems.push(`overlay ${overlay.overlayId} (${overlay.kind}): ${overlay.reason}`)
  }
  if (problems.length > 0) return []

  const byOverlay = new Map<string, OverlayResourceDescriptor>()
  for (const resource of prepare.resources) byOverlay.set(resource.overlayId, resource)

  const open = new Map<string, IosOverlayLayer>()
  const layers: IosOverlayLayer[] = []

  for (const segment of program.segments) {
    const seen = new Set<string>()
    for (const command of segment.commands) {
      if (command.op !== 'overlay') continue
      const resource = byOverlay.get(command.overlayId)
      if (!resource) {
        problems.push(`overlay ${command.overlayId}: nothing was rasterised for it`)
        continue
      }
      seen.add(command.overlayId)
      const held = open.get(command.overlayId)
      const same =
        held !== undefined &&
        held.toUs === segment.fromUs &&
        held.opacity === command.opacity &&
        held.matrix.every((value, index) => value === command.matrix[index])
      if (same) {
        // Extend the run rather than emit a second identical layer.
        held.toUs = segment.toUs
        continue
      }
      const layer: IosOverlayLayer = {
        file: resource.file,
        rasterWidth: resource.rasterWidth,
        rasterHeight: resource.rasterHeight,
        width: resource.rasterBounds.width,
        height: resource.rasterBounds.height,
        centreX: command.matrix[4],
        centreY: command.matrix[5],
        matrix: command.matrix,
        opacity: command.opacity,
        z: command.z,
        fromUs: segment.fromUs,
        toUs: segment.toUs,
      }
      layers.push(layer)
      open.set(command.overlayId, layer)
    }
    // An overlay absent from this segment cannot have its run extended by a
    // later one: the gap is real, and joining across it would show text through
    // a stretch the project says it is not on screen for.
    for (const id of [...open.keys()]) if (!seen.has(id)) open.delete(id)
  }
  return layers
}
