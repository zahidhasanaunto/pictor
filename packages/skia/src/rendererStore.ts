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
): R {
  let renderer = renderers.get(store) as R | undefined
  if (!renderer) {
    renderer = create(store.registry)
    renderers.set(store, renderer)
  }
  return renderer
}
