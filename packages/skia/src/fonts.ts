import { type EditorRegistry } from '@pictor-sdk/core'
import { Skia, type SkTypefaceFontProvider } from '@shopify/react-native-skia'
import { sourceToUri } from './assets'

/**
 * Loads plugin-registered fonts into a TypefaceFontProvider. Text renders
 * with system fonts until custom faces resolve; the canvas redraws on load.
 */
export interface FontStore {
  provider: SkTypefaceFontProvider
  /** Kick off loading of every registry font (idempotent). */
  ensure(registry: EditorRegistry): void
  subscribe(listener: () => void): () => void
}

/**
 * Loads and holds the typefaces a registry's fonts declare.
 *
 * Asynchronous by nature — a face may still be loading when a layer first
 * draws — so it notifies subscribers, and the canvas redraws when one arrives.
 */
export function createFontStore(): FontStore {
  const provider = Skia.TypefaceFontProvider.Make()
  const loaded = new Set<string>()
  const listeners = new Set<() => void>()

  async function load(family: string, source: unknown) {
    const uri = sourceToUri(source)
    if (!uri) return
    const data = await Skia.Data.fromURI(uri)
    const typeface = Skia.Typeface.MakeFreeTypeFaceFromData(data)
    if (typeface) {
      provider.registerFont(typeface, family)
      for (const l of [...listeners]) l()
    }
  }

  return {
    provider,
    ensure(registry) {
      for (const font of registry.fonts) {
        if (loaded.has(font.family)) continue
        loaded.add(font.family)
        load(font.family, font.source).catch(() => {})
      }
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
