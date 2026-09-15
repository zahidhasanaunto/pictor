import { sameCrop, type SourceCrop } from './math/cropSource'

/**
 * Which overrides are still alive, and which have been retired for good.
 *
 * ## Why this needs memory
 *
 * An override stands in for a commit the scene has not caught up with. Deciding
 * whether it still applies from the document alone cannot work, because the
 * document does not remember that a gesture ended:
 *
 * - **Undo can restore the crop the gesture started from.** A rule that says
 *   "apply while the document still holds `from`" would resurrect a finished
 *   gesture's override the moment someone undid back past it, pinning a stale
 *   window over the photo.
 * - **A replacement or a new template can land on identical coordinates.** Crop
 *   numbers are not identity. A cell re-fitted to the same rectangle, or a
 *   different photo cropped the same way, is indistinguishable by value.
 * - **A running gesture can be invalidated without its crop moving.** A source
 *   transform places the picture inside a *box*. Change the box — a new
 *   template, an undo of one — and the override still draws, now against a
 *   rectangle it was never computed for. Nothing about the crop says so, which
 *   is why the placement is part of the claim.
 *
 * So an override carries identity — which layer, which source, which gesture —
 * and this remembers the newest generation it has retired per layer. Retirement
 * is permanent: a generation, once released, can never apply again.
 *
 * None of this claims anything about pixels. It says the committed crop has
 * reached the scene the renderer is building, which is the strongest statement
 * available from this side of the boundary.
 */

/**
 * What the host is doing with a layer's crop.
 *
 * @experimental
 */
export type CropPreviewPhase =
  /** A gesture is running. The override is the truth on screen. */
  | 'active'
  /** Committed, waiting for the scene to catch up. */
  | 'settling'
  /** Abandoned. Retired on sight, and never applied again. */
  | 'cancelled'

/**
 * The identity and lifecycle of one live crop, without its transform.
 *
 * @experimental
 */
export interface CropPreviewClaim {
  layerId: string
  /**
   * Which gesture this is, per layer. Must increase.
   *
   * A generation at or below the newest retired one never applies, which is
   * what stops a completed gesture coming back.
   */
  generation: number
  /**
   * The image this override was computed against.
   *
   * Compared against the layer's current source, so a replacement retires the
   * override even when the new photo happens to carry the same crop numbers.
   */
  source: string
  phase: CropPreviewPhase
  /**
   * Where the layer sat when the transform was computed.
   *
   * A crop-only commit leaves this alone — that is exactly what makes a crop
   * expressible as a source-space override. Anything that moves or resizes the
   * layer, a template change above all, invalidates the override whether or not
   * the crop moved with it.
   *
   * Checked in every phase, so a gesture that is still running is dropped the
   * moment the ground shifts under it rather than drawing into the old cell.
   *
   * Optional, and omitting it forgoes that guard entirely — an override with no
   * placement survives a template change and goes on drawing into a cell that
   * has moved. Hosts that can supply it should.
   */
  placement?: CropPreviewPlacement
  /**
   * The crop the document held when the gesture began. Recorded, not consulted.
   *
   * Release is keyed on {@link to}, never on this. "The crop changed, so our
   * commit must have landed" is false whenever two gestures finish before
   * React renders either: the first one's result arrives first, and releasing
   * on it shows that older picture until the second commit follows.
   */
  from?: SourceCrop
  /**
   * The crop this gesture committed.
   *
   * While settling, the override is released on the render that shows exactly
   * this — the picture it was already drawing, so nothing moves. Until then it
   * holds, however many other commits land in between.
   *
   * A settling claim without one holds until something else retires it: a newer
   * generation, a move, a replaced source, or the host cancelling. That is
   * deliberate. Holding a correct picture too long is invisible; releasing it
   * early is the flicker this whole seam exists to remove.
   */
  to?: SourceCrop
}

/**
 * A layer's normalized position and scale — its box, before the crop.
 *
 * @experimental
 */
export interface CropPreviewPlacement {
  x: number
  y: number
  scale: number
}

/** Whether two placements are the same, to well under a device pixel. */
function samePlacement(a: CropPreviewPlacement, b: CropPreviewPlacement): boolean {
  const EPSILON = 1e-9
  return (
    Math.abs(a.x - b.x) < EPSILON &&
    Math.abs(a.y - b.y) < EPSILON &&
    Math.abs(a.scale - b.scale) < EPSILON
  )
}

/**
 * Why an override was not applied, or that it was.
 *
 * A value rather than a boolean so a host can tell a released override apart
 * from an invalidated one: the first is the ordinary end of a gesture, the
 * second means something moved underneath it.
 *
 * @experimental
 */
export type CropPreviewVerdict =
  | 'applied'
  | 'retired-already'
  | 'cancelled'
  | 'source-changed'
  | 'moved'
  | 'settled'

/**
 * The live-crop bookkeeping for one renderer.
 *
 * Created by `createRenderer` and consulted once per layer per rendered scene.
 * Never handed to the export path, so an override cannot reach exported pixels.
 *
 * @experimental
 */
export interface CropPreviewState {
  /**
   * Whether this override still applies, retiring it when it does not.
   *
   * Called once per layer per rendered scene. Never called for export.
   */
  resolve(
    claim: CropPreviewClaim,
    sourceKey: string,
    committed: SourceCrop,
    placement: CropPreviewPlacement,
  ): CropPreviewVerdict
  /** The newest retired generation for a layer, or -1. Test seam. */
  retired(layerId: string): number
}

/**
 * A fresh, empty {@link CropPreviewState}.
 *
 * One per renderer. Retirement is per layer and permanent for the life of the
 * state, so sharing one between two canvases would let a gesture in one retire
 * an override in the other.
 *
 * ## Why retirement outlives the layer
 *
 * This used to forget a layer the document no longer held, to bound memory.
 * Undo removes layers, and redo puts them back under the same id — so a crop
 * gesture, an undo past the layer's creation and a redo wiped the watermark and
 * let the finished gesture's override apply to the restored layer. The preview
 * then showed a crop the document did not have, and kept showing it: the export
 * (which never sees overrides) disagreed with what was on screen. Measured on
 * device, through a pinch → undo → redo → undo → undo → redo sequence.
 *
 * A watermark is one small number per layer that has actually been cropped, for
 * the life of one editor's renderer. That is the right price for an override
 * that cannot come back from the dead.
 *
 * @experimental
 */
export function createCropPreviewState(): CropPreviewState {
  const retired = new Map<string, number>()

  const retire = (layerId: string, generation: number) => {
    const previous = retired.get(layerId) ?? -1
    if (generation > previous) retired.set(layerId, generation)
  }

  return {
    resolve(claim, sourceKey, committed, placement) {
      if (claim.generation <= (retired.get(claim.layerId) ?? -1)) {
        return 'retired-already'
      }
      if (claim.phase === 'cancelled') {
        retire(claim.layerId, claim.generation)
        return 'cancelled'
      }
      if (claim.source !== sourceKey) {
        retire(claim.layerId, claim.generation)
        return 'source-changed'
      }
      if (claim.placement && !samePlacement(claim.placement, placement)) {
        retire(claim.layerId, claim.generation)
        return 'moved'
      }
      /*
        Released only by its own commit arriving.

        Not by "the crop changed" — an older gesture's commit can arrive first,
        and releasing on it would show that older crop until ours followed. The
        scene has to show the crop *this* gesture committed.
      */
      if (claim.phase === 'settling' && claim.to && sameCrop(claim.to, committed)) {
        retire(claim.layerId, claim.generation)
        return 'settled'
      }
      return 'applied'
    },
    retired(layerId) {
      return retired.get(layerId) ?? -1
    },
  }
}
