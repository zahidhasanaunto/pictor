import type { Micros, Size, VideoOverlay } from '@pictor/video-core'
import type { SkCanvas } from '@shopify/react-native-skia'

/**
 * The overlay boundary: the composition resolves *which*, a renderer decides *what*.
 *
 * `VideoOverlay.type` is an open string and its `data` is an opaque `JsonValue`
 * — "interpreted by whatever renders this overlay type". A host may register a
 * poll sticker, a price tag, a watermark. `@pictor/video-skia` cannot know what
 * any of them mean, and must not guess.
 *
 * So `composeVideoFrame` asks `activeAt(project, timeUs)` which overlays are on
 * screen — the same single lookup that already gives the clip, its transform and
 * its opacity — and hands each one to the renderer that claims its type. It
 * never reads `data`.
 *
 * ## Measurement is mandatory, synchronous, and in project units
 *
 * A renderer is asked how big its overlay is *before* anything is placed. That
 * is not a convenience: an overlay that sizes to its content — text that wraps,
 * a badge that fits its label — cannot be positioned by a composition that does
 * not know its extent, and a renderer that positioned itself would be a second
 * placement rule for preview and export to drift apart on.
 *
 * The measurement is in **project coordinates**, never preview pixels. This is
 * the property that makes preview and export agree: the same overlay wraps the
 * same way at 390 px and at 4096 px, because layout never sees the target
 * resolution. A renderer that measured in output pixels would wrap differently
 * in a preview than in the file, and no test of the composition could catch it.
 *
 * ## The methods must be worklets
 *
 * `measure` and `draw` are called from the UI runtime, once per composed frame,
 * because that is where the frame is. A plain function defined on the JS runtime
 * is not callable there — it fails as `TypeError: Object is not a function`,
 * raised inside the composition rather than at the renderer that was never
 * compiled for it. So **both methods must carry the `'worklet'` directive**, and
 * so must anything they call.
 *
 * That is a real constraint on host code and it is stated here rather than
 * discovered on a device. It is also why {@link OverlayRegistry} is plain data
 * rather than an object with a lookup method: a method is a closure too.
 *
 * It is also **synchronous and side-effect-free**. Fonts and images must already
 * be resolved; a renderer that would need to load something returns `pending`
 * and is asked again. Measuring must not start that load either — a measure
 * called once per cache miss and once more on a resize is not a scheduler.
 *
 * @experimental
 */

/** What a renderer is told about the frame it is drawing into. @experimental */
export interface OverlayRenderContext {
  /**
   * The document's own size, in project coordinates.
   *
   * Layout happens in this space and only this space. The composition scales
   * the result to whatever it is drawing into, so the target resolution cannot
   * reach a renderer and cannot change what it produces.
   */
  projectSize: Size
  /** The timeline instant being composed. */
  timeUs: Micros
}

/**
 * How big an overlay is, or why that cannot be said yet.
 *
 * @experimental
 */
export type OverlayMeasurement =
  /** Measured. `size` is in project coordinates. */
  | { status: 'ready'; size: Size }
  /**
   * Not yet — a font or an image the renderer needs is still resolving.
   *
   * Preview holds its last verified composition rather than drawing the frame
   * without the overlay; an exporter waits or fails. Neither draws a frame that
   * is missing something the timeline says is on screen.
   */
  | { status: 'pending' }
  /** The overlay cannot be measured at all, and why. */
  | { status: 'invalid'; reason: string }

/** @experimental */
export interface OverlayRenderer {
  /**
   * Overlay types this renderer claims.
   *
   * Ownership is exclusive: two renderers claiming one type is a registration
   * error, not a race resolved by declaration order. "First wins" makes which
   * renderer draws depend on array order, and array order is the kind of thing
   * that changes when someone tidies an import list.
   */
  readonly types: readonly string[]
  /**
   * Bumped whenever the resources this renderer measures with change.
   *
   * A font arriving is the case that matters. `measure` is deterministic *given
   * its resources*, and the cache trusts that — so a renderer that answered
   * `ready` with a fallback font and later loads the real one would keep serving
   * the fallback's metrics forever, because nothing else in the key moved. The
   * overlay is the same object, the project size is the same, the renderer is
   * the same instance.
   *
   * Absent is treated as `0`, which is correct for a renderer with no resources
   * to wait on.
   */
  readonly revision?: number
  /**
   * How big this overlay is, in **project coordinates**.
   *
   * Must be synchronous, deterministic and free of side effects: the same
   * overlay and the same project size must give the same answer every time, or
   * preview and export can size differently and nothing will say so.
   */
  measure(overlay: VideoOverlay, context: OverlayRenderContext): OverlayMeasurement
  /**
   * Draw into a box of `size`, with the origin at its top-left.
   *
   * The composition has already applied the overlay's transform and opacity
   * around this box, so a renderer draws in local coordinates and never
   * re-derives placement.
   */
  draw(
    canvas: SkCanvas,
    overlay: VideoOverlay,
    size: Size,
    context: OverlayRenderContext,
  ): void
}

/**
 * A resolved set of renderers, with exclusive type ownership.
 *
 * @experimental
 */
export interface OverlayRegistry {
  /**
   * The renderers, in registration order.
   *
   * Plain data, deliberately: the composition looks a type up on the UI runtime,
   * and a `rendererFor` method would be a JS-runtime closure it cannot call.
   * Ownership is exclusive, so the order only decides where the search stops,
   * never which renderer wins.
   */
  readonly renderers: readonly OverlayRenderer[]
  /**
   * Types claimed more than once.
   *
   * Empty for a registry built by {@link createOverlayRegistry}, which refuses
   * to build one otherwise. Carried so a hand-assembled registry is still
   * detectable by the composition rather than silently drawing the wrong thing.
   */
  readonly duplicates: readonly string[]
}

/** Types claimed by more than one renderer, in the order first claimed. */
export function duplicateOverlayTypes(
  renderers: readonly OverlayRenderer[],
): string[] {
  'worklet'
  const seen: string[] = []
  const twice: string[] = []
  for (let i = 0; i < renderers.length; i += 1) {
    const types = renderers[i]!.types
    for (let j = 0; j < types.length; j += 1) {
      const type = types[j]!
      if (seen.indexOf(type) >= 0) {
        if (twice.indexOf(type) < 0) twice.push(type)
      } else {
        seen.push(type)
      }
    }
  }
  return twice
}

/**
 * Build a registry, refusing duplicate ownership.
 *
 * Throws rather than picking a winner. A registry is assembled once, at
 * startup, by a host that can fix the collision; resolving it silently would
 * make the drawn result depend on the order renderers happen to be listed in.
 *
 * @experimental
 */
export function createOverlayRegistry(
  renderers: readonly OverlayRenderer[],
): OverlayRegistry {
  const duplicates = duplicateOverlayTypes(renderers)
  if (duplicates.length > 0) {
    throw new Error(
      `overlay types claimed by more than one renderer: ${duplicates.join(', ')}. ` +
        'Ownership is exclusive — remove the type from one of them.',
    )
  }
  return { duplicates, renderers: [...renderers] }
}

/**
 * The renderer claiming `type`, or null.
 *
 * Exported because the composition calls it from a worklet, and a module-private
 * function is not linked there. Deterministic: ownership is exclusive, so the
 * scan finds at most one and array order cannot change the answer.
 *
 * @experimental
 */
export function rendererForType(
  registry: OverlayRegistry,
  type: string,
): OverlayRenderer | null {
  'worklet'
  const renderers = registry.renderers
  for (let i = 0; i < renderers.length; i += 1) {
    const types = renderers[i]!.types
    for (let j = 0; j < types.length; j += 1) {
      if (types[j] === type) return renderers[i]!
    }
  }
  return null
}

/**
 * Is this a size something can actually be drawn into?
 *
 * A zero, negative or non-finite extent is not a small overlay, it is a
 * measurement that failed to say anything — and scaling by one produces either
 * nothing or a matrix full of `NaN` that quietly poisons every later draw.
 *
 * @experimental
 */
export function isDrawableSize(size: Size | undefined): boolean {
  'worklet'
  if (!size) return false
  return (
    Number.isFinite(size.width) &&
    Number.isFinite(size.height) &&
    size.width > 0 &&
    size.height > 0
  )
}

/**
 * Measurements already taken, so text is not laid out once per video frame.
 *
 * Keyed by the **overlay object itself**, not by its contents: the store hands
 * out a new overlay object for every edit, so identity already means "the same
 * overlay, unchanged" and nothing here has to read `data` to find out. Project
 * size and renderer are part of the key because both change the answer.
 *
 * @experimental
 */
export interface OverlayMeasurementCache {
  /**
   * The entries, keyed by overlay object.
   *
   * A `Map` rather than an object with `get`/`set` methods, for the same reason
   * the registry is plain data: the composition reads and writes it from the UI
   * runtime, where a method defined on the JS runtime is not callable. `Map`'s
   * own methods are native and are.
   */
  readonly entries: Map<VideoOverlay, CacheEntry>
}

/** @experimental */
export interface CacheEntry {
  renderer: OverlayRenderer
  /** The renderer's resource revision when this was measured. */
  revision: number
  width: number
  height: number
  measurement: OverlayMeasurement
}

/**
 * A cache holding one measurement per live overlay.
 *
 * Bounded by construction: an entry is replaced when its overlay is measured
 * against a different project size or renderer, and the map is keyed by object
 * identity so an edited overlay takes a new slot while the old object becomes
 * unreachable.
 *
 * `pending` is deliberately **not** cached — it is the one answer that is
 * expected to change without anything else changing, and caching it would mean
 * an overlay whose font finished loading never got asked again.
 *
 * @experimental
 */
export function createOverlayMeasurementCache(): OverlayMeasurementCache {
  return { entries: new Map<VideoOverlay, CacheEntry>() }
}

/**
 * The measurement already taken for this overlay, or null.
 *
 * Exported for the same reason as {@link rendererForType}: the composition calls
 * it from a worklet.
 *
 * @experimental
 */
export function cachedMeasurement(
  cache: OverlayMeasurementCache,
  overlay: VideoOverlay,
  renderer: OverlayRenderer,
  projectSize: Size,
): OverlayMeasurement | null {
  'worklet'
  const entry = cache.entries.get(overlay)
  if (!entry) return null
  if (entry.renderer !== renderer) return null
  if (entry.revision !== (renderer.revision ?? 0)) return null
  if (entry.width !== projectSize.width || entry.height !== projectSize.height) return null
  return entry.measurement
}

/**
 * Remember a measurement.
 *
 * `pending` is deliberately not stored — it is the one answer expected to change
 * without anything else changing, and caching it would mean an overlay whose
 * font finished loading was never asked again.
 *
 * @experimental
 */
export function rememberMeasurement(
  cache: OverlayMeasurementCache,
  overlay: VideoOverlay,
  renderer: OverlayRenderer,
  projectSize: Size,
  measurement: OverlayMeasurement,
): void {
  'worklet'
  if (measurement.status === 'pending') {
    cache.entries.delete(overlay)
    return
  }
  cache.entries.set(overlay, {
    renderer,
    revision: renderer.revision ?? 0,
    width: projectSize.width,
    height: projectSize.height,
    measurement,
  })
}
