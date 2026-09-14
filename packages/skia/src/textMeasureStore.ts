import { type Size } from '@pictor-sdk/core'

/**
 * Natural sizes measured by the text renderer, for hit-testing and selection.
 *
 * Core cannot measure text — it has no Skia (invariant 5) — so `corePlugin`
 * supplies a character-count estimate while the renderer lays out a real
 * paragraph. Selection and hit-testing used the estimate, so a text layer's
 * touch box did not match the box it drew.
 *
 * Drawing collects sizes in a render-local store. Only a committed preview
 * publishes them to the shared store that the gesture surface reads back.
 *
 * **This is not document state.** Measurements are derived from the layer's
 * data and the document width, so writing them into the document would put a
 * renderer-derived value into history and serialization, make every re-measure
 * an undoable change, and break round-tripping for hosts with no renderer. The
 * store is keyed by layer id and lives exactly as long as the renderer does.
 *
 * @experimental
 */
export interface TextMeasureStore {
  /** Record a layer's measured natural size, in document-width units. */
  set(layerId: string, natural: Size): void
  /** The measured size, or undefined when the layer has not been drawn yet. */
  get(layerId: string): Size | undefined
  /** Forget a layer — it was removed, or the document was replaced. */
  forget(layerId: string): void
  /**
   * Keep only these layers, dropping every other measurement.
   *
   * Called once per render so that a cancelled draft, a deleted layer or a
   * replaced document cannot leave an entry behind for the lifetime of the
   * renderer. Silent: pruning is bookkeeping, not a change anyone should
   * re-render for.
   */
  retain(layerIds: Iterable<string>): void
  /** Notified when any measurement changes, so hit geometry can be rebuilt. */
  subscribe(listener: () => void): () => void
}

const EPSILON = 1e-6

/** A store for the renderer's measured text sizes. One per renderer. */
export function createTextMeasureStore(): TextMeasureStore {
  return makeStore().store
}

function sameSize(a: Size | undefined, b: Size): boolean {
  return !!a && Math.abs(a.width - b.width) < EPSILON && Math.abs(a.height - b.height) < EPSILON
}

function makeStore() {
  const sizes = new Map<string, Size>()
  const listeners = new Set<() => void>()

  function notify() {
    for (const listener of [...listeners]) listener()
  }

  const store: TextMeasureStore = {
    set(layerId, natural) {
      if (!(natural.width > 0) || !(natural.height > 0)) return
      const current = sizes.get(layerId)
      // Re-measuring produces the same numbers on every frame, so notifying
      // unconditionally would re-render the gesture surface continuously.
      if (sameSize(current, natural)) {
        return
      }
      sizes.set(layerId, natural)
      notify()
    },
    get: (layerId) => sizes.get(layerId),
    forget(layerId) {
      if (sizes.delete(layerId)) notify()
    },
    retain(layerIds) {
      const live = new Set(layerIds)
      for (const id of [...sizes.keys()]) if (!live.has(id)) sizes.delete(id)
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  return {
    store,
    sizes,
    replace(next: ReadonlyMap<string, Size>) {
      if (next.size === sizes.size && [...next].every(([id, size]) => sameSize(sizes.get(id), size))) return
      sizes.clear()
      for (const [id, size] of next) sizes.set(id, { ...size })
      // Subscribers see the whole committed frame, never a partially updated map.
      notify()
    },
  }
}

/** Internal render transaction. Abandoned frames never modify the shared store. */
export function createTextMeasurePublisher() {
  const target = makeStore()
  return {
    store: target.store,
    begin() {
      const frame = makeStore()
      return { store: frame.store, commit: () => target.replace(frame.sizes) }
    },
  }
}

/**
 * The natural size hit-testing should use for a layer.
 *
 * Prefers the renderer's measurement and falls back to the estimate, which is
 * what a layer that has not been drawn yet — or a non-text layer — has.
 */
export function preferMeasuredSize(measured: Size | undefined, estimated: Size): Size {
  if (measured && measured.width > 0 && measured.height > 0) return measured
  return estimated
}
