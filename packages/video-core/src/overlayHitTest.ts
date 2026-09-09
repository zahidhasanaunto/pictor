import type { SceneOverlay } from './scene'
import type { Size } from './types'

/**
 * Which overlay a tap landed on, decided from the scene that was painted.
 *
 * ## Why this takes scene commands rather than the project
 *
 * A hit test derived from the document would be a second interpreter of
 * placement: it would have to re-decide which overlays are on screen at this
 * instant, where the resolver put them and in what order. That is the thing
 * invariant 1 exists to prevent, and it fails in the way second interpreters
 * always fail — agreeing everywhere except at a seam, a fade or an overlap,
 * where a tap then selects something other than what the eye is pointing at.
 *
 * So the input is `SceneOverlay[]`: the same commands the compositor drew,
 * carrying the same `matrix`, the same `z`, and paired with the same measured
 * size the renderer returned. Painted bounds and hit bounds are the same
 * numbers because they are literally the same numbers.
 *
 * ## Eligibility
 *
 * An overlay that drew nothing cannot be selected. `pending` and `invalid` have
 * no measured size, so they are absent from the size lookup and are skipped —
 * a person cannot tap what they cannot see, and letting them select an
 * unrenderable overlay would be a selection with no visible referent.
 *
 * Fully transparent overlays are skipped for the same reason.
 *
 * @experimental
 */

/** A point in project units. @experimental */
export interface ProjectPoint {
  x: number
  y: number
}

/** @experimental */
export interface OverlayHit {
  overlayId: string
  /** Paint order of the hit. Higher is nearer the viewer. */
  z: number
  /** Where the tap fell inside the overlay's own box, in project units. */
  local: ProjectPoint
  /** The measured box that was hit. */
  size: Size
}

/**
 * The tap point in an overlay's own coordinates, or `null` if it missed.
 *
 * Inverts exactly the transform the compositor applies, in reverse order:
 * translate by the matrix's offset, apply its 2×2, then centre the measured
 * box. Anything else here is a second placement convention.
 *
 * @experimental
 */
export function overlayLocalPoint(
  command: SceneOverlay,
  size: Size,
  point: ProjectPoint,
): ProjectPoint | null {
  const [a, b, c, d, tx, ty] = command.matrix
  const det = a * d - b * c
  // A degenerate matrix collapses the overlay to a line or a point. It covers
  // no area, so nothing can land on it, and inverting it would divide by zero.
  if (!Number.isFinite(det) || det === 0) return null

  // Undo the offset, then the 2×2. The compositor's `concat` maps
  // (x, y) -> (a*x + c*y, b*x + d*y), so this is that inverse and not its
  // transpose — a distinction only visible once something is rotated.
  const px = point.x - tx
  const py = point.y - ty
  const ux = (d * px - c * py) / det
  const uy = (a * py - b * px) / det

  // The box is centred on the placement, which is the one thing about placement
  // the compositor decides itself.
  return { x: ux + size.width / 2, y: uy + size.height / 2 }
}

/** Is a local point inside a box of this size? @experimental */
export function withinSize(local: ProjectPoint, size: Size): boolean {
  return local.x >= 0 && local.y >= 0 && local.x <= size.width && local.y <= size.height
}

/**
 * The topmost overlay under a point.
 *
 * Ties on `z` are broken by the later command, because the resolver emits in
 * paint order and the last thing painted is the thing on top. `z` is contiguous
 * from 0 by construction, so a tie means the resolver produced one — the
 * fallback exists so the answer stays deterministic rather than depending on
 * how the array was built.
 *
 * @experimental
 */
export function hitTestOverlays(
  commands: readonly SceneOverlay[],
  sizeOf: (overlayId: string) => Size | undefined,
  point: ProjectPoint,
  options: { kinds?: readonly string[] } = {},
): OverlayHit | null {
  const kinds = options.kinds
  let best: OverlayHit | null = null
  let bestIndex = -1

  for (let i = 0; i < commands.length; i += 1) {
    const command = commands[i]!
    if (kinds && !kinds.includes(command.kind)) continue
    // Invisible is not selectable. The compositor returns early on this too.
    if (!(command.opacity > 0)) continue

    // Absent means the renderer had no measured size for it: pending, invalid,
    // or never prepared. It painted nothing, so it cannot be hit.
    const size = sizeOf(command.overlayId)
    if (!size || !(size.width > 0) || !(size.height > 0)) continue

    const local = overlayLocalPoint(command, size, point)
    if (!local || !withinSize(local, size)) continue

    if (best === null || command.z > best.z || (command.z === best.z && i > bestIndex)) {
      best = { overlayId: command.overlayId, z: command.z, local, size }
      bestIndex = i
    }
  }

  return best
}
