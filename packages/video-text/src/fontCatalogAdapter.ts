import type { FontCatalog, FontCatalogSnapshot, FontFace, FontStatus } from './fontCatalog'

/**
 * The renderer's font store, presented as the sheet's catalog.
 *
 * ## Which direction the dependency runs
 *
 * `@pictor-sdk/skia` must never import this package — it has no business knowing
 * that text overlays exist. So the adapter lives here, on the renderer-facing
 * side, and takes the store **structurally**: it names the shape it needs and
 * never imports the module. `textSession`, `textData` and `fontCatalog` stay
 * free of any of it, because they are data and a contract.
 *
 * ## Why a snapshot is a copy
 *
 * A snapshot carries a revision, and a caller is entitled to assume the two
 * agree. If `status()` forwarded to the live store, a snapshot taken while a
 * face was loading would start answering `ready` the moment it arrived — under
 * its old revision number. Anything keyed on that revision would then hold a
 * measurement taken against a font that had already changed, and never know.
 *
 * So the statuses are captured when the snapshot is made. A snapshot is what
 * was true at a revision, not a window onto what is true now.
 *
 * @experimental
 */

/**
 * The part of the font store this needs, named rather than imported.
 *
 * @experimental
 */
export interface FontStoreLike {
  readonly revision: number
  faces(): readonly FontFace[]
  status(faceId: string): FontStatus
  subscribe(listener: () => void): () => void
}

/** @experimental */
export interface FontCatalogAdapter extends FontCatalog {
  /**
   * Stop listening to the store.
   *
   * Deliberately does **not** dispose the store: the host owns it, and the same
   * instance backs preparation, measurement and both rasterisation paths. A
   * sheet closing must not take the renderer's fonts with it.
   */
  dispose(): void
}

/** @experimental */
export function createFontCatalog(store: FontStoreLike): FontCatalogAdapter {
  const listeners = new Set<() => void>()
  let disposed = false

  const capture = (): FontCatalogSnapshot => {
    const faces = store.faces().map((face) => ({ ...face }))
    // Captured, not forwarded: see the note above.
    const statuses = new Map<string, FontStatus>()
    for (const face of faces) statuses.set(face.id, store.status(face.id))
    const revision = store.revision
    return {
      revision,
      faces,
      status: (faceId) => statuses.get(faceId) ?? 'missing',
    }
  }

  const unsubscribe = store.subscribe(() => {
    if (disposed) return
    for (const listener of [...listeners]) listener()
  })

  return {
    snapshot: capture,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    dispose() {
      disposed = true
      listeners.clear()
      unsubscribe()
    },
  }
}
