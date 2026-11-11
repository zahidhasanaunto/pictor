import type { Micros, Rect, Size } from '@pictor-sdk/video-core'
import type { SkCanvas } from '@shopify/react-native-skia'

/**
 * The overlay boundary: the composition resolves *which*, a renderer decides *what*.
 *
 * `VideoOverlay.type` is an open string and its `data` is an opaque `JsonValue`
 * — "interpreted by whatever renders this overlay type". A host may register a
 * poll sticker, a price tag, a watermark. `@pictor-sdk/video-skia` cannot know what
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
/**
 * A rasterised overlay, ready to cross into a backend that has no Skia.
 *
 * **Pixels, not a program.** An `SkPicture`, a glyph run, a font file or a
 * second native Skia would all require the backend to re-execute layout, and a
 * second layout is a second answer. A tightly cropped RGBA bitmap has one
 * interpretation, and the backend's only job is to put it where the scene says.
 *
 * The scene stays resolution-independent: `size` is the **project-space
 * measurement**, identical at every export resolution, and it is what placement
 * uses. `rasterWidth`/`rasterHeight` are a rendering detail of this particular
 * export, chosen from output pixels per project unit. Scale must never reach
 * measurement, wrapping or placement — a renderer that wrapped differently
 * because the export was larger would produce a different picture from preview
 * and nothing in the composition could detect it.
 *
 * Binary pixels never enter the scene. The scene names a `resourceId`; the
 * bytes travel beside it in `file`, with `byteLength` and `checksum` so a
 * backend can refuse a truncated or altered one rather than upload it.
 *
 * @experimental
 */
export interface OverlayExportResource {
  /** The overlay this belongs to. */
  overlayId: string
  /** What the scene's `resourceId` refers to. */
  resourceId: string
  /**
   * The **logical** measurement, in project units, identical at every export
   * resolution. Transform and anchor use this and only this.
   */
  size: Size
  /**
   * What is actually drawn, in **overlay-local project coordinates** — the same
   * space the logical box occupies as `[0, size.width] x [0, size.height]`.
   *
   * `x` and `y` may be **negative**. Fill padding, a stroke, a blur or a shadow
   * offset all draw outside the measured paragraph box, and a raster cropped to
   * `size` would clip them. Growing the raster without recording where it starts
   * would be worse: the bitmap would silently shift by the amount it grew.
   *
   * So the bleed is carried explicitly. Placement still anchors on `size`; the
   * bitmap is laid into `rasterBounds`.
   */
  rasterBounds: Rect
  /**
   * Output pixels per project unit this raster was produced at.
   *
   * Kept so a backend can check the raster is the size the bounds imply rather
   * than trusting two numbers that could disagree.
   */
  rasterScale: number
  /** Raster dimensions for this export. A detail, never an input to layout. */
  rasterWidth: number
  rasterHeight: number
  /** Only one layout is supported, and it is stated rather than assumed. */
  format: 'rgba8888'
  /** Whether the stored RGB is already multiplied by A. */
  premultiplied: boolean
  /** The transfer the stored values are encoded with. */
  colorSpace: 'srgb'
  /** Sidecar holding exactly `byteLength` bytes of raw pixels. */
  file: string
  byteLength: number
  /** CRC32 of the sidecar's bytes. */
  checksum: number
}

/**
 * A resource, or why there is not one yet.
 *
 * `pending` and `invalid` are distinct on purpose: an exporter may wait for the
 * first and must fail on the second. Neither may be treated as "no overlay" —
 * silently dropping an overlay the timeline says is on screen produces a file
 * that is wrong in a way nothing downstream can notice.
 *
 * @experimental
 */
export type OverlayExportPreparation =
  | { status: 'ready'; resource: OverlayExportResource }
  | { status: 'pending' }
  | { status: 'invalid'; reason: string }

/**
 * Where a renderer hands its bytes, so it never touches a filesystem.
 *
 * `@pictor-sdk/video-text` produces pixels and knows nothing about paths, temporary
 * directories, checksums or an adapter package. The host owns all of that and
 * injects this. Keeping it out is what lets the producer be tested in plain Node
 * and stops a renderer package depending on the Android adapter.
 *
 * @experimental
 */
export interface OverlayRasterSink {
  /**
   * Store `bytes` and describe where they went.
   *
   * Throwing is a legitimate answer — the caller turns it into an `invalid`
   * preparation rather than letting it escape.
   */
  stage(
    bytes: Uint8Array,
    meta: {
      overlayId: string
      resourceId: string
      rasterWidth: number
      rasterHeight: number
    },
  ): { file: string; byteLength: number; checksum: number }
  /**
   * Discard something previously staged.
   *
   * Called when a preparation fails *after* staging succeeded. Without it a
   * failed export leaves sidecars behind, and the run that failed is exactly
   * the one nobody cleans up after.
   */
  remove(file: string): void
}

/** What an export tells a renderer about the raster it wants. @experimental */
export interface OverlayExportContext extends OverlayRenderContext {
  /**
   * Output pixels per project unit.
   *
   * The only thing that scales. Measurement, wrapping and placement are
   * computed in project units and must not consult this.
   */
  rasterScale: number
  /**
   * The resource this preparation is for.
   *
   * A static overlay names one; an animated one names one per distinct frame.
   * Passed so a renderer can stage each frame under its own stable id without
   * re-deriving the id from an opaque payload.
   */
  resourceId: string
}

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
   *
   * **A plain number is only safe for a renderer that never changes it.** The
   * composition reads this on the UI runtime, and a worklet does not reference
   * what it closes over — it gets a copy taken when the worklet was built. A
   * renderer that bumps a plain number therefore bumps it on the JS runtime
   * only, and the cache on the UI side keeps answering with the old one. Use a
   * {@link SharedRevision} for anything that moves.
   */
  readonly revision?: number | SharedRevision
  /**
   * How big this overlay is, in **project coordinates**.
   *
   * Receives an id and the **opaque resource** the host prepared for it.
   * `@pictor-sdk/video-skia` neither inspects that resource nor reconstructs a
   * `VideoOverlay` from it: the scene names things, the resource table supplies
   * them, and only the renderer that claimed the type knows what either means.
   *
   * Must be synchronous, deterministic and free of side effects: the same
   * overlay and the same project size must give the same answer every time, or
   * preview and export can size differently and nothing will say so.
   */
  /**
   * Rasterise this overlay for an export, or say why not yet.
   *
   * Optional: a renderer without it cannot be exported, and an export that
   * needs one must **fail naming the overlay and its type** rather than omit it.
   *
   * Called off the frame path, once per overlay per export. Unlike `measure`
   * and `draw` it is an ordinary function on the JS runtime — there is no
   * worklet here, because there is no frame.
   */
  prepareExport?(
    overlayId: string,
    resource: unknown,
    context: OverlayExportContext,
  ): OverlayExportPreparation

  /**
   * A conservative estimate of what `prepareExport` will stage, in bytes.
   *
   * Optional. An animated renderer supplies it so an over-budget batch can be
   * refused before any sidecar is written; `null`/absent means the planner can
   * only check the total after staging.
   */
  estimateExportBytes?(
    overlayId: string,
    resource: unknown,
    context: OverlayExportContext,
  ): number | null

  measure(
    overlayId: string,
    resource: unknown,
    context: OverlayRenderContext,
  ): OverlayMeasurement
  /**
   * Draw into a box of `size`, with the origin at its top-left.
   *
   * The composition has already applied the overlay's transform and opacity
   * around this box, so a renderer draws in local coordinates and never
   * re-derives placement.
   */
  draw(
    canvas: SkCanvas,
    overlayId: string,
    resource: unknown,
    size: Size,
    context: OverlayRenderContext,
  ): void
}

/**
 * A revision both runtimes see the same value of.
 *
 * Structurally a Reanimated shared value, described here rather than imported so
 * this package keeps Reanimated out of its dependencies. Anything with a live
 * `value` both runtimes read will do.
 *
 * @experimental
 */
export interface SharedRevision {
  readonly value: number
}

/**
 * The renderer's current resource revision, however it publishes it.
 *
 * Exported because the composition calls it from a worklet.
 *
 * @experimental
 */
export function revisionOf(renderer: OverlayRenderer): number {
  'worklet'
  const r = renderer.revision
  if (r === undefined) return 0
  if (typeof r === 'number') return r
  return r.value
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
 * Keyed by **overlay id**, with the *resource* held in the entry and compared
 * on read. The store hands out a new object for every edit, so object
 * identity is what says "the same overlay, unchanged" — and nothing here has to
 * read `data` to find that out. The id is the key so that an edit replaces its
 * entry rather than adding one beside it, and so entries can be pruned against
 * the overlays a project still has.
 *
 * Project size and renderer are part of the key because both change the answer,
 * and so is the renderer's resource revision — see {@link revisionOf}.
 *
 * @experimental
 */
export interface OverlayMeasurementCache {
  /**
   * The entries, keyed by **overlay id**.
   *
   * Keyed by id rather than by the overlay object, so an edit replaces an entry
   * instead of adding one beside it. The object is kept *in* the entry and
   * compared on read — identity is still what says "unchanged" — but it is no
   * longer the key, because a key nothing can enumerate cannot be pruned
   * against the live project.
   *
   * A `Map` rather than an object with `get`/`set` methods, for the same reason
   * the registry is plain data: the composition reads and writes it from the UI
   * runtime, where a method defined on the JS runtime is not callable. `Map`'s
   * own methods are native and are.
   */
  readonly entries: Map<string, CacheEntry>
  /**
   * The project the entries were last pruned against.
   *
   * Pruning walks every entry, so it happens when the project changes rather
   * than on every composed frame. The store hands out a new project object for
   * every edit, so one reference comparison per frame decides it.
   */
  project: unknown
}

/** @experimental */
export interface CacheEntry {
  /**
   * The exact resource this was measured from.
   *
   * The edit check, and it must be identity rather than the id: replacing a
   * resource under the same id — new text, a relaid paragraph — is precisely
   * the case where the id says nothing changed and everything did.
   */
  resource: unknown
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
 * Bounded by two things working together: an entry is **replaced** when its
 * overlay is edited, remeasured at a different project size, or measured by a
 * different renderer — because the key is the overlay's id — and entries for
 * overlays the project no longer has are dropped by
 * {@link pruneOverlayMeasurements}.
 *
 * An earlier version of this note claimed the old object simply "becomes
 * unreachable". It did not: keying by object meant an edit *added* a second
 * entry beside the first, and nothing could enumerate the dead one to remove
 * it. The id is the key precisely so pruning is possible.
 *
 * `pending` is deliberately **not** cached — it is the one answer that is
 * expected to change without anything else changing, and caching it would mean
 * an overlay whose font finished loading never got asked again.
 *
 * @experimental
 */
export function createOverlayMeasurementCache(): OverlayMeasurementCache {
  return { entries: new Map<string, CacheEntry>(), project: undefined }
}

/**
 * Drop entries for overlays the project no longer has.
 *
 * A no-op unless `project` differs from the one last pruned against, so the walk
 * costs one reference comparison on a frame where nothing was edited.
 *
 * Exported because the composition calls it from a worklet.
 *
 * @experimental
 */
export function pruneOverlayMeasurements(
  cache: OverlayMeasurementCache,
  marker: unknown,
  liveIds: readonly string[],
): void {
  'worklet'
  if (cache.project === marker) return
  cache.project = marker
  const keep: Record<string, true> = {}
  for (let i = 0; i < liveIds.length; i += 1) keep[liveIds[i]!] = true
  const ids = [...cache.entries.keys()]
  for (let i = 0; i < ids.length; i += 1) {
    if (keep[ids[i]!] !== true) cache.entries.delete(ids[i]!)
  }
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
  overlayId: string,
  resource: unknown,
  renderer: OverlayRenderer,
  projectSize: Size,
): OverlayMeasurement | null {
  'worklet'
  const entry = cache.entries.get(overlayId)
  if (!entry) return null
  // Identity, not the id: a resource replaced under the same id is exactly the
  // case a measurement must not survive.
  if (entry.resource !== resource) return null
  if (entry.renderer !== renderer) return null
  if (entry.revision !== revisionOf(renderer)) return null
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
  overlayId: string,
  resource: unknown,
  renderer: OverlayRenderer,
  projectSize: Size,
  measurement: OverlayMeasurement,
): void {
  'worklet'
  if (measurement.status === 'pending') {
    cache.entries.delete(overlayId)
    return
  }
  cache.entries.set(overlayId, {
    resource,
    renderer,
    revision: revisionOf(renderer),
    width: projectSize.width,
    height: projectSize.height,
    measurement,
  })
}
