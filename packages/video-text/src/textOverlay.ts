import type { Size } from '@pictor-sdk/core'
import { snapRasterBounds } from '@pictor-sdk/video-core'
import { layoutTextParagraph, textMetricsFor, type TextFillBox } from '@pictor-sdk/skia'
import { textVisualBounds } from './exportRaster'
import { validateTextOverlayData } from './textData'
import { faceIdentityMismatch, type FontCatalog } from './fontCatalog'

// Re-exported from its old home so a caller that had it here still does. The
// definition moved to keep the data path free of the drawing path.
export { validateTextOverlayData } from './textData'
import type { VideoOverlay } from '@pictor-sdk/video-core'
import type {
  OverlayExportContext,
  OverlayExportPreparation,
  OverlayMeasurement,
  OverlayRasterSink,
  OverlayRenderContext,
  OverlayRenderer,
} from '@pictor-sdk/video-skia'
import {
  AlphaType,
  ColorType,
  Skia,
  type SkCanvas,
  type SkParagraph,
  type SkTypefaceFontProvider,
} from '@shopify/react-native-skia'
import { makeMutable, type SharedValue } from 'react-native-reanimated'

/**
 * Text as a video overlay — an **opt-in** renderer a host supplies.
 *
 * Nothing in `@pictor-sdk/video-skia` knows this exists. `composeVideoFrame`
 * resolves which overlays are on screen and hands each to whatever claims its
 * type; this claims `'text'`. A host that wants no text never constructs it and
 * never pays for it.
 *
 * ## Laid out on the JS runtime, painted on the UI runtime
 *
 * The composition calls `measure` and `draw` from a worklet, once per frame,
 * and building a paragraph there is not possible: `Skia.ParagraphBuilder`, the
 * font provider and the layout helpers are all reached through JS-runtime code
 * that a worklet cannot call.
 *
 * So the work is split at the only place it can be. {@link TextOverlayRenderer.prepare}
 * runs on the JS thread and lays every overlay out through
 * `layoutTextParagraph` — the **same function the image editor's text layer
 * uses**, so a caption cannot wrap one way in a photo and another in a video of
 * the same document. `measure` then answers from what was prepared, and `draw`
 * only paints an already-laid-out paragraph, which `SkParagraph.paint` does
 * natively.
 *
 * That split is also why the contract has `pending` and `revision` at all: an
 * overlay not yet prepared is genuinely pending, and a font arriving genuinely
 * invalidates a measurement nothing else in the cache key can see.
 *
 * ## Why the prepared state is a shared value
 *
 * The two halves run on different runtimes, and a worklet does not *reference*
 * the objects it closes over — it gets a serialized copy, taken when the worklet
 * was created. A renderer holding its prepared paragraphs in an ordinary `Map`
 * therefore lays everything out on the JS thread and hands the UI thread an
 * empty one: `measure` answers `pending` forever, the composition dutifully
 * holds its last verified frame, and nothing errors. On device that read as
 * `hold 113` climbing with no text on screen.
 *
 * `makeMutable` is the one thing both runtimes see the same instance of, so the
 * prepared entries live in one.
 *
 * ## Resolution independence
 *
 * Layout happens at the **project width**, never the output width, so line
 * breaks are decided once for a document and are identical in a 390 px preview
 * and a 4096 px export. The measured size is in project units, and the
 * composition scales the whole box — never the layout — into the target.
 *
 * @experimental
 */

/** What a prepared overlay carries into the draw. */
interface Prepared {
  paragraph: SkParagraph
  stroke: SkParagraph | null
  fills: readonly TextFillBox[]
  /** Project-space size of the laid-out block. */
  size: Size
  /** The project width it was laid out for. */
  docWidth: number
  /**
   * The exact `data` this was laid out from.
   *
   * The edit check, and deliberately **not** the overlay object. An id is
   * stable across an edit and the object is not, so matching on the id alone
   * would keep the old text laid out under the new one — same size, same line
   * breaks, wrong words. But matching on the whole overlay is too coarse in the
   * other direction: retiming produces a new object with the *same* `data`, and
   * keying on identity re-laid out every paragraph whenever a bar was dragged
   * along the timeline. Layout depends on `data`, the project width and the
   * fonts; a start and a duration change none of them.
   */
  data: VideoOverlay['data']
  /** The resource revision it was laid out at. */
  revision: number
}

/** @experimental */
export interface TextOverlayRenderer extends OverlayRenderer {
  /**
   * Lay out these overlays for a project this wide, on the JS thread.
   *
   * Call when the overlays change, when the project size changes, or when a
   * font finishes loading. Bumps {@link OverlayRenderer.revision} whenever
   * anything it prepared changed, which is what makes the composition's
   * measurement cache discard entries measured against the old fonts.
   *
   * Overlays not in the list are forgotten, so this is also how the renderer
   * stays bounded.
   */
  prepare(overlays: readonly VideoOverlay[], projectSize: Size): void
  /**
   * The prepared resources, by overlay id.
   *
   * Handed to `composeVideoFrame` as part of the scene's resource table. The
   * entries are opaque to `@pictor-sdk/video-skia`: it looks one up by the id the
   * scene named and gives it straight back to this renderer.
   */
  resources(): Readonly<Record<string, unknown>>
  /**
   * Swap the font provider.
   *
   * Discards everything laid out with the old one and bumps the revision: a
   * paragraph built against a fallback keeps the fallback's metrics, and nothing
   * about the overlay or the project size changes when the real font arrives.
   */
  setFonts(fonts: SkTypefaceFontProvider | undefined): void
  /** Overlays laid out and ready. Diagnostics. */
  readonly preparedCount: number
  /**
   * Paragraphs laid out since construction. Diagnostics.
   *
   * The number that says whether reuse is working: retiming an overlay must
   * not advance it, and dragging one bar must not advance it seven times.
   */
  readonly layoutCount: number
  /**
   * How many times the fonts have been swapped. Diagnostics.
   *
   * Every prepared entry records the generation it was laid out at, so a bump
   * here invalidates all of them. Exposed because "everything was rebuilt" and
   * "the fonts changed" are otherwise indistinguishable from outside.
   */
  readonly fontGeneration: number
  /**
   * The measured project-space box of a prepared overlay, or `undefined`.
   *
   * The same entry `draw` paints from, which is the point: a caller that
   * derives a box any other way — re-measuring, or reading the document — has
   * built a second measurement that agrees with the painted one until a font
   * changes, and then silently does not. Hit testing and selection outlines
   * read it from here so "what was painted" and "what can be tapped" cannot
   * come apart.
   *
   * `undefined` means nothing was prepared: pending, invalid, or an id this
   * renderer has never seen. All three painted nothing.
   */
  measuredSize(overlayId: string): Size | undefined
}


/**
 * The draw itself, shared by preview and by export rasterisation.
 *
 * One function, so the exported bitmap cannot drift from what preview paints.
 * It carries the `'worklet'` directive because `draw` calls it from the UI
 * runtime; `prepareExport` calls the same code on the JS runtime, which is
 * allowed — a worklet is an ordinary function there.
 */
function drawPrepared(canvas: SkCanvas, entry: Prepared): void {
  'worklet'
  for (let i = 0; i < entry.fills.length; i += 1) {
    const box = entry.fills[i]!
    const paint = Skia.Paint()
    paint.setColor(Skia.Color(box.color))
    canvas.drawRRect(
      { rect: { x: box.x, y: box.y, width: box.width, height: box.height }, rx: box.radius, ry: box.radius },
      paint,
    )
  }
  if (entry.stroke) entry.stroke.paint(canvas, 0, 0)
  entry.paragraph.paint(canvas, 0, 0)
}

/** @experimental */
export interface TextOverlayRendererOptions {
  /** Fonts to lay out with. Changing them requires a `prepare` and bumps the revision. */
  fonts?: SkTypefaceFontProvider
  /** The overlay type to claim. Defaults to `'text'`. */
  type?: string
  /**
   * What the host knows about fonts, so an unavailable face is refused.
   *
   * **Without this the renderer silently substitutes.** Skia's paragraph
   * builder falls back to a default typeface when the family it is asked for is
   * not in the provider, and it does so without erroring — so an overlay naming
   * a font that is still loading, or one this device does not have, lays out
   * cleanly at the wrong metrics and draws in the wrong face. It looks like it
   * worked. Measured on the device: an overlay whose face was `pending`
   * prepared, measured `ready`, drew, and was selectable.
   *
   * `fontId` is authoritative. When a span carries one this is consulted, and
   * the overlay is held `pending` or refused `invalid` — never resolved to
   * whatever happens to be available.
   *
   * Optional only so a host with no font contract still works; such a host has
   * no `fontId`s to be authoritative about.
   */
  catalog?: FontCatalog
  /**
   * Where export rasters are stored. Supplied by the host.
   *
   * Without it this renderer has no `prepareExport`, and an export naming one of
   * its overlays fails saying so — which is correct: a host that has not decided
   * where bytes go cannot export them.
   *
   * This package does no path, directory or filesystem work of its own, and
   * imports no adapter.
   */
  rasterSink?: OverlayRasterSink
}

/**
 * Build a text overlay renderer.
 *
 * @experimental
 */
export function createTextOverlayRenderer(
  options: TextOverlayRendererOptions = {},
): TextOverlayRenderer {
  const type = options.type ?? 'text'
  // Shared, not captured: see the note above. Plain records rather than a Map,
  // because a record is what survives being read from either runtime.
  const state: SharedValue<{
    prepared: Record<string, Prepared>
    rejected: Record<string, string>
  }> = makeMutable({ prepared: {}, rejected: {} })
  /*
    The same record, kept where the JS runtime can read it synchronously.

    Writing a shared value from the JS runtime does not make it readable there in
    the same tick: `makeMutable({a: 1})`, then `value = {a: 2}`, then reading,
    gives `{a: 1}` back on device. The write reaches the UI runtime — which is
    why `measure` and `draw` work at all — but a JS-side reader sees the previous
    snapshot until a frame has passed.

    `measure` and `draw` are worklets and must read the shared value. Everything
    else here runs on the JS runtime, and an exporter that calls `prepare` and
    then immediately asks what was prepared would otherwise be told "nothing" —
    not as a race that usually works, but every time.
  */
  let local: {
    prepared: Record<string, Prepared>
    rejected: Record<string, string>
  } = { prepared: {}, rejected: {} }
  /*
    The revision is shared, not a JS-local number behind a getter.

    It is read by the composition's measurement cache, on the UI runtime. A
    getter closing over a plain `let` publishes only to the runtime that ran the
    getter — the UI side keeps whatever was serialized when its worklet was
    built, so a font arriving after the first frame never invalidates anything
    there. Both runtimes have to observe the same number, and a shared value is
    the thing that makes them.
  */
  const revision: SharedValue<number> = makeMutable(0)
  /*
    Two counters, because they answer different questions.

    `revision` is public and bumps on **any** successful prepare: it is what
    tells the composition's measurement cache that something it cached may have
    moved. `resources` bumps only when the fonts change, and is what this
    renderer compares its own prepared entries against.

    Using one counter for both is a loop: prepare bumps it, so on the next
    prepare every entry looks stale, so everything relayouts, so it bumps again.
  */
  let resources = 0
  /** Diagnostics: paragraphs actually built. */
  let layouts = 0
  let fonts = options.fonts

  /**
   * Whether every authoritative face this overlay names can be drawn.
   *
   * Spans without a `fontId` are not checked: they name a family and get
   * whatever the platform resolves, which is the legacy path and is already
   * what they asked for. A `fontId` is a promise that *this* face was chosen,
   * and the only honest answers are "yes", "not yet" and "no".
   */
  const fontGate = (
    data: { spans: ReadonlyArray<{ fontId?: string; fontFamily?: string }> },
  ): { status: 'ready' } | { status: 'pending' } | { status: 'invalid'; reason: string } => {
    const catalog = options.catalog
    if (!catalog) return { status: 'ready' }
    const snapshot = catalog.snapshot()
    let pending = false
    for (const span of data.spans) {
      if (span.fontId === undefined) continue
      // A span naming face x while storing family y renders differently
      // depending on which field is trusted. Refused, never reconciled.
      const mismatch = faceIdentityMismatch(snapshot, span)
      if (mismatch !== null) return { status: 'invalid', reason: mismatch }
      const status = snapshot.status(span.fontId)
      if (status === 'missing') {
        return { status: 'invalid', reason: `font '${span.fontId}' is unavailable` }
      }
      // Not returned immediately: a later span may be missing, which is a
      // stronger answer than "wait".
      if (status === 'pending') pending = true
    }
    return pending ? { status: 'pending' } : { status: 'ready' }
  }

  const renderer: TextOverlayRenderer = {
    types: [type],
    revision,
    get preparedCount() {
      return Object.keys(local.prepared).length
    },
    get layoutCount() {
      return layouts
    },
    get fontGeneration() {
      return resources
    },

    prepare(overlays, projectSize) {
      if (!(projectSize.width > 0) || !Number.isFinite(projectSize.width)) return
      const current = local
      const nextPrepared: Record<string, Prepared> = {}
      const nextRejected: Record<string, string> = {}
      let changed = false
      for (const overlay of overlays) {
        if (overlay.type !== type) continue
        const existing = current.prepared[overlay.id]
        // Reused only when nothing that decides the layout has moved: the same
        // immutable overlay object, the same project width, the same fonts.
        if (
          existing &&
          existing.data === overlay.data &&
          existing.docWidth === projectSize.width &&
          existing.revision === resources
        ) {
          nextPrepared[overlay.id] = existing
          continue
        }
        const check = validateTextOverlayData(overlay.data)
        if (!check.ok) {
          nextRejected[overlay.id] = check.reason
          if (current.rejected[overlay.id] !== check.reason) changed = true
          continue
        }
        /*
          Before laying anything out, not after.

          Laying out first and discarding the result would still have built the
          paragraph against a fallback, and the cost of a wrong answer here is
          not a wasted layout — it is text that draws in the wrong typeface and
          exports that way.
        */
        const gate = fontGate(check.data)
        if (gate.status === 'invalid') {
          nextRejected[overlay.id] = gate.reason
          if (current.rejected[overlay.id] !== gate.reason) changed = true
          continue
        }
        if (gate.status === 'pending') {
          // Absent from both records: `measure` reads that as pending, which is
          // what makes preview hold its last frame and an exporter wait.
          if (current.prepared[overlay.id] !== undefined) changed = true
          continue
        }
        // The one layout formula, at project width. Line breaks are decided
        // here and nowhere else.
        const laid = layoutTextParagraph(check.data, projectSize.width, fonts)
        layouts += 1
        nextPrepared[overlay.id] = {
          paragraph: laid.paragraph,
          stroke: laid.stroke,
          fills: laid.fills,
          size: { width: laid.widthPx, height: laid.heightPx },
          docWidth: projectSize.width,
          data: overlay.data,
          revision: resources,
        }
        changed = true
      }
      // Anything no longer in the project is simply absent from the new record,
      // which is also how this stays bounded.
      if (
        Object.keys(nextPrepared).length !== Object.keys(current.prepared).length ||
        Object.keys(nextRejected).length !== Object.keys(current.rejected).length
      ) {
        changed = true
      }
      if (changed) {
        local = { prepared: nextPrepared, rejected: nextRejected }
        state.value = local
        revision.value += 1
      }
    },

    measure(overlayId: string, resource: unknown, context: OverlayRenderContext): OverlayMeasurement {
      'worklet'
      // The resource is this renderer's own prepared entry, handed back
      // untouched by a package that never looked inside it.
      const entry = resource as Prepared | undefined
      const bad = state.value.rejected[overlayId]
      if (bad !== undefined) return { status: 'invalid', reason: bad }
      // Not laid out for this width yet — a font still loading, or a project
      // size that has just changed. Pending, so preview holds its last verified
      // frame and an exporter waits rather than encoding text that is not there.
      if (!entry || entry.docWidth !== context.projectSize.width) return { status: 'pending' }
      if (!(entry.size.width > 0) || !(entry.size.height > 0)) {
        return { status: 'invalid', reason: 'laid out to an empty box' }
      }
      return { status: 'ready', size: entry.size }
    },

    resources() {
      // JS runtime, so the mirror — see the note where `local` is declared.
      return local.prepared
    },

    measuredSize(overlayId: string) {
      // The mirror again, for the same reason: this is asked on the JS runtime,
      // by a hit test responding to a touch.
      const entry = local.prepared[overlayId]
      return entry ? entry.size : undefined
    },

    setFonts(next: SkTypefaceFontProvider | undefined) {
      fonts = next
      resources += 1
      local = { prepared: {}, rejected: local.rejected }
      state.value = local
      revision.value += 1
    },

    /**
     * Rasterise for export. **Time-independent by construction.**
     *
     * The context carries a `timeUs` and this deliberately never reads it: one
     * static raster is produced per overlay per export, and a segment's
     * timestamp cannot change it. An overlay whose drawing varies with time
     * cannot be represented this way at all, and pretending otherwise would
     * export whichever instant happened to be prepared first.
     */
    prepareExport(
      overlayId: string,
      resource: unknown,
      context: OverlayExportContext,
    ): OverlayExportPreparation {
      const sink = options.rasterSink
      if (!sink) {
        return { status: 'invalid', reason: 'no rasterSink was supplied to the text renderer' }
      }
      /*
        A refusal is not a wait.

        Both a face that is still loading and a face that will never load leave
        the overlay with no prepared entry, and reporting either as `pending`
        tells an exporter to try again — which for the second is advice that can
        never come good. Measured: an overlay naming an unavailable face
        rejected the export with "is still preparing", so the only honest action
        left to a person was to retry indefinitely.

        The rejected record already holds the reason the gate produced, so the
        distinction costs a lookup.
      */
      const refused = local.rejected[overlayId]
      if (refused !== undefined) return { status: 'invalid', reason: refused }
      const entry = resource as Prepared | undefined
      if (!entry) {
        // Genuinely not prepared yet: a face may still be resolving, and an
        // exporter waits rather than encoding text that is not there.
        return { status: 'pending' }
      }
      const scale = context.rasterScale
      if (!(Number.isFinite(scale) && scale > 0)) {
        return { status: 'invalid', reason: `rasterScale ${scale} is not positive and finite` }
      }
      if (!(entry.size.width > 0 && entry.size.height > 0)) {
        // Empty text must fail rather than export as nothing at all.
        return { status: 'invalid', reason: `overlay '${overlayId}' measured empty` }
      }

      const parsed = validateTextOverlayData(entry.data)
      if (!parsed.ok) return { status: 'invalid', reason: parsed.reason }
      /*
        The same scaling formula the layout used, not a second copy of it.

        `stroke.width`, `shadow.blur` and the shadow offset are all fractions of
        the document width, and re-deriving that here would be one more place for
        preview and export to disagree about how wide a stroke is. Any span gives
        the same answer for these three fields, which depend only on `data`.
      */
      const firstSpan = parsed.data.spans[0]
      if (!firstSpan) return { status: 'invalid', reason: `overlay '${overlayId}' has no spans` }
      const metrics = textMetricsFor(firstSpan, parsed.data, entry.docWidth)
      const bounds = snapRasterBounds(
        textVisualBounds(entry.size, entry.fills, {
          strokeHalfWidth: (metrics.strokeWidth ?? 0) / 2,
          shadowBlur: metrics.shadow?.blurRadius ?? 0,
          shadowDx: metrics.shadow?.offset.x ?? 0,
          shadowDy: metrics.shadow?.offset.y ?? 0,
        }),
        scale,
      )
      const rasterWidth = Math.round(bounds.width * scale)
      const rasterHeight = Math.round(bounds.height * scale)
      if (rasterWidth <= 0 || rasterHeight <= 0) {
        return { status: 'invalid', reason: `overlay '${overlayId}' rasterises to nothing` }
      }

      let surface = null
      let staged: { file: string; byteLength: number; checksum: number } | null = null
      try {
        surface = Skia.Surface.MakeOffscreen(rasterWidth, rasterHeight)
        if (!surface) {
          return { status: 'invalid', reason: 'could not create an offscreen surface' }
        }
        const canvas = surface.getCanvas()
        canvas.clear(Skia.Color('#00000000'))
        /*
          The raster's origin is the bounds' origin, which is usually negative.
          Translating by it is what keeps the bleed inside the bitmap without
          moving the text relative to its own box.
        */
        canvas.scale(scale, scale)
        canvas.translate(-bounds.x, -bounds.y)
        drawPrepared(canvas, entry)
        surface.flush()

        /*
          Premultiplied, because that is what Skia already holds.

          Asking for `Unpremul` divides every partially transparent pixel by its
          own alpha, which on an antialiased glyph edge is a division by a small
          number and loses precision exactly where the eye is most sensitive.
          Declaring the native form and letting the backend pick the matching
          blend function keeps the bytes untouched.
        */
        const pixels = surface.makeImageSnapshot().readPixels(0, 0, {
          width: rasterWidth,
          height: rasterHeight,
          colorType: ColorType.RGBA_8888,
          alphaType: AlphaType.Premul,
        }) as Uint8Array | null
        if (!pixels) return { status: 'invalid', reason: 'readPixels returned nothing' }
        const expected = rasterWidth * rasterHeight * 4
        if (pixels.length !== expected) {
          // Measured to be tight on this platform; checked anyway, because a
          // padded stride would silently skew every row.
          return {
            status: 'invalid',
            reason: `readPixels returned ${pixels.length} bytes, not ${expected}`,
          }
        }

        const written = sink.stage(pixels, {
          overlayId,
          resourceId: overlayId,
          rasterWidth,
          rasterHeight,
        })
        staged = written
        return {
          status: 'ready',
          resource: {
            overlayId,
            resourceId: overlayId,
            size: entry.size,
            rasterBounds: bounds,
            rasterScale: scale,
            rasterWidth,
            rasterHeight,
            format: 'rgba8888',
            premultiplied: true,
            colorSpace: 'srgb',
            file: written.file,
            byteLength: written.byteLength,
            checksum: written.checksum,
          },
        }
      } catch (error) {
        // Staged and then failed: the sidecar exists and nothing else knows
        // about it. Removing it here is the only chance.
        const orphan = staged
        if (orphan !== null) {
          try {
            sink.remove(orphan.file)
          } catch {
            // Reported through the preparation, not thrown over it.
          }
        }
        return {
          status: 'invalid',
          reason: `rasterising '${overlayId}' failed: ${String(error)}`,
        }
      } finally {
        // Released on every path, including the ones that returned early above.
        try {
          surface?.dispose?.()
        } catch {
          // A surface that will not dispose is not worth failing an export over.
        }
      }
    },

    draw(canvas: SkCanvas, overlayId: string, resource: unknown, size: Size): void {
      'worklet'
      const entry = resource as Prepared | undefined
      if (!entry) return
      // The box is the measured box, in project units, and the paragraph was
      // laid out in exactly those units — so there is nothing to scale and no
      // second chance to disagree about where a line sits.
      drawPrepared(canvas, entry)
      // `size` is the measured box; it is not re-derived here on purpose.
      void size
    },

  }

  return renderer
}
