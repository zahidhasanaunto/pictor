import type { EditorRegistry, EditorStore } from '@pictor-sdk/core'

// One renderer per editor store, so every <EditorCanvas/> and every panel of
// the same editor (filter thumbnails, eyedropper) share asset and thumbnail
// caches. Keyed weakly — dropping the store drops the renderer with it.
// DECISION: the factory is injected instead of imported so this module (and
// its test) never pulls the Skia import chain into plain Node.
const renderers = new WeakMap<EditorStore, unknown>()

export function rendererForStore<R>(
  store: EditorStore,
  create: (registry: EditorRegistry) => R,
  /**
   * Whether a cached renderer still fits this caller's requirements.
   *
   * The first canvas to mount owns the renderer, so a canvas that needs an
   * animated decoder must not be handed one created without it. Replacing it
   * here keeps the store's other panels on their existing instance while this
   * canvas gets the capabilities it declared.
   */
  usable?: (renderer: R) => boolean,
): R {
  let renderer = renderers.get(store) as R | undefined
  if (renderer && usable && !usable(renderer)) renderer = undefined
  if (!renderer) {
    renderer = create(store.registry)
    renderers.set(store, renderer)
  }
  return renderer
}
