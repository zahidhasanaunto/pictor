import { Skia } from '@shopify/react-native-skia'
import { createSkiaFontStore, type FontStore } from '@pictor/skia'
import { createFontCatalog, type FontCatalogAdapter } from '@pictor/video-text'

/**
 * The host's font graph, constructed once.
 *
 * ## Why it lives here and not in the sheet
 *
 * One `FontStore` has to back four things — the sheet's catalog, paragraph
 * preparation, preview rasterisation and export rasterisation — or `ready` in
 * the font picker and `drawable` in the renderer become two different facts,
 * and the editor saves an appearance the export does not reproduce. A sheet
 * that built its own would guarantee exactly that, and a sheet that built one
 * per edit would reload every face each time someone tapped Text.
 *
 * So the host builds it, holds it, and injects it. This module is the only
 * place a font store is created for the reels editor.
 *
 * ## What is platform here
 *
 * Only `loadTypeface`. Reading bytes and making a typeface is the platform's
 * work; everything about *state* — pending, ready, missing, generations,
 * revisions — is in `@pictor/skia`'s store and is tested without a GPU.
 */

/** The faces this app offers. The system face is added by the store itself. */
interface HostFace {
  id: string
  family: string
  label: string
  source: string
}

/*
  Empty for now: the app bundles no custom faces, so the picker shows System
  alone. Adding one here is all it takes. The sheet's pending and missing paths
  are covered by the store's own tests rather than by shipping a face that might
  fail to load on someone else's device.
*/
const FACES: readonly HostFace[] = []

export interface TextEditing {
  fonts: FontStore
  catalog: FontCatalogAdapter
  /** The provider paragraph layout and rasterisation consult. */
  provider: ReturnType<typeof Skia.TypefaceFontProvider.Make>
  dispose(): void
}

/** Build the graph. */
export function createTextEditing(): TextEditing {
  const provider = Skia.TypefaceFontProvider.Make()

  const fonts = createSkiaFontStore({
    provider,
    async loadTypeface(face) {
      // The one platform call. A face with no source cannot be loaded, and
      // saying so is better than resolving to something that is not it.
      const source = FACES.find((f) => f.id === face.id)?.source
      if (!source) throw new Error(`no source registered for ${face.id}`)
      const data = await Skia.Data.fromURI(String(source))
      const typeface = Skia.Typeface.MakeFreeTypeFaceFromData(data)
      if (!typeface) throw new Error(`could not decode ${face.id}`)
      return { typeface, resourceId: `${face.id}:${String(source)}` }
    },
  })

  const catalog = createFontCatalog(fonts)

  return {
    fonts,
    catalog,
    provider,
    dispose() {
      // The catalog stops listening; the store is this module's to end.
      catalog.dispose()
      fonts.dispose()
    },
  }
}
