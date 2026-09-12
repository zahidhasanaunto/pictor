import { Skia } from '@shopify/react-native-skia'
import { GATE_DEFERRED, GATE_REJECTING, composeFaces } from './textFaces'
import { createSkiaFontStore, type FontStore } from '@pictor-sdk/skia'
import type { OverlayRasterSink } from '@pictor-sdk/video-skia'
import {
  createFontCatalog,
  createTextOverlayRenderer,
  type FontCatalogAdapter,
  type TextOverlayRenderer,
} from '@pictor-sdk/video-text'
import { createOverlayRegistry, type OverlayRegistry } from '@pictor-sdk/video-skia'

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
 * revisions — is in `@pictor-sdk/skia`'s store and is tested without a GPU.
 */

/** The faces this app offers. The system face is added by the store itself. */
/**
 * Resolved when the gate releases the deferred face.
 *
 * Also released on a timer, because the release control lives on the tool rail
 * and the rail is behind the sheet: proving that a face arriving *updates an
 * open sheet* needs the arrival to happen while that sheet is covering the
 * control. The manual release stays for the cases where the sheet is closed.
 */
const GATE_AUTO_RELEASE_MS = 45_000
let releaseDeferred: (() => void) | null = null
let deferredGate = new Promise<void>((resolve) => {
  releaseDeferred = resolve
  setTimeout(() => {
    console.log('TGRELEASE {"by":"timer"}')
    resolve()
  }, GATE_AUTO_RELEASE_MS)
})

/** Let the deferred face finish loading. Diagnostics only. */
export function releaseDeferredFace(): void {
  releaseDeferred?.()
}

/** Put the deferred face back to pending, for a second run. */
export function resetDeferredFace(): void {
  deferredGate = new Promise<void>((resolve) => {
    releaseDeferred = resolve
    setTimeout(resolve, GATE_AUTO_RELEASE_MS)
  })
}

export interface TextEditing {
  fonts: FontStore
  catalog: FontCatalogAdapter
  /** The provider paragraph layout and rasterisation consult. */
  provider: ReturnType<typeof Skia.TypefaceFontProvider.Make>
  /**
   * The one text renderer, laying out against the provider above.
   *
   * Preview and export both resolve their prepared resources from this, which
   * is what makes "the sheet says ready" and "the export can draw it" the same
   * fact rather than two that usually agree.
   */
  renderer: TextOverlayRenderer
  /** The registry the compositor looks renderers up in. */
  overlays: OverlayRegistry
  dispose(): void
}

/** Build the graph. */
export function createTextEditing(
  options: { diagnosticsFaces?: boolean; rasterSink?: OverlayRasterSink } = {},
): TextEditing {
  const rasterSink = options.rasterSink
  const faces = composeFaces(options.diagnosticsFaces === true)
  const provider = Skia.TypefaceFontProvider.Make()

  const fonts = createSkiaFontStore({
    provider,
    async loadTypeface(face) {
      if (face.id === GATE_REJECTING.id) {
        // A fixture failure with a cause worth logging and a label worth
        // showing. The two are deliberately different strings.
        throw new Error('gate fixture: the face was declared unreadable on purpose')
      }
      if (face.id === GATE_DEFERRED.id) {
        await deferredGate
        /*
          The system typeface, registered under the face's *declared* family.

          The bytes are a fixture; the identity is not. The provider must hold
          this face under `GateDeferred`, because that is what the document
          stores and what layout will ask for — a face that resolved to the
          system family would make the gate pass while proving nothing about
          identity.
        */
        const typeface = Skia.FontMgr.System().matchFamilyStyle('System', { weight: 400 })
        if (!typeface) throw new Error('gate fixture: no system typeface to alias')
        return { typeface, resourceId: `${face.id}:released` }
      }
      // The one platform call. A face with no source cannot be loaded, and
      // saying so is better than resolving to something that is not it.
      const source = faces.find((f) => f.id === face.id)?.source
      if (!source) throw new Error(`no source registered for ${face.id}`)
      const data = await Skia.Data.fromURI(String(source))
      const typeface = Skia.Typeface.MakeFreeTypeFaceFromData(data)
      if (!typeface) throw new Error(`could not decode ${face.id}`)
      return { typeface, resourceId: `${face.id}:${String(source)}` }
    },
  })

  // Declared before the catalog is read, so the picker never shows a shorter
  // list on its first frame than it will a moment later.
  fonts.ensure({ fonts: faces.map((f) => ({ family: f.family, source: f.source, label: f.label, id: f.id })) as never })

  const catalog = createFontCatalog(fonts)

  /*
    Built against the same provider the store registers into.

    A renderer given its own provider would lay out against fonts the catalog
    knows nothing about, and the sheet's `ready` would stop meaning the renderer
    can draw it — the exact divergence the injected-catalog contract exists to
    prevent.
  */
  const renderer = createTextOverlayRenderer({
    fonts: provider,
    /*
      Where export rasters go.

      Owned by `@pictor-sdk/video-android`, the same package whose native reader
      consumes them: this app supplies bytes, never a destination, and acquires
      no filesystem dependency for it. Without a sink the renderer refuses to
      rasterise at all, which is what an export of a text project used to hit.
    */
    rasterSink,
    /*
      The same catalog the sheet asks. Without it the renderer would lay a
      pending or missing face out against Skia's fallback and draw it as though
      it had worked — measured on the device before this was wired.
    */
    catalog,
    })
  const overlays = createOverlayRegistry([renderer])

  return {
    fonts,
    catalog,
    provider,
    renderer,
    overlays,
    dispose() {
      // The catalog stops listening; the store is this module's to end.
      catalog.dispose()
      fonts.dispose()
    },
  }
}
