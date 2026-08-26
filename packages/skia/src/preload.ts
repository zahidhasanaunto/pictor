/**
 * Export-time asset preloading, split out from the renderer so the
 * "which layers could not be resolved" logic is testable without Skia.
 */

export interface PreloadEntry {
  /** Layer id reported when one of its sources cannot be loaded. */
  id: string
  /** Every asset source the layer needs (image, LUT strip, sticker …). */
  sources: unknown[]
}

/**
 * Load every source, collecting the ids of layers that have at least one
 * unresolvable one. Layers are loaded concurrently; each id appears once
 * however many of its sources failed.
 */
export async function findUnresolvedLayers(
  entries: readonly PreloadEntry[],
  ensure: (source: unknown) => Promise<unknown>,
): Promise<string[]> {
  const failed: string[] = []
  await Promise.all(
    entries.map(async (entry) => {
      for (const source of entry.sources) {
        try {
          await ensure(source)
        } catch {
          failed.push(entry.id)
        }
      }
    }),
  )
  return [...new Set(failed)]
}
