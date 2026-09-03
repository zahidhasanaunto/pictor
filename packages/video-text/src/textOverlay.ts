import type { Size, TextLayerData } from '@pictor/core'
import { layoutTextParagraph, type TextFillBox } from '@pictor/skia'
import type { VideoOverlay } from '@pictor/video-core'
import type {
  OverlayMeasurement,
  OverlayRenderContext,
  OverlayRenderer,
} from '@pictor/video-skia'
import {
  Skia,
  type SkCanvas,
  type SkParagraph,
  type SkTypefaceFontProvider,
} from '@shopify/react-native-skia'
import { makeMutable, type SharedValue } from 'react-native-reanimated'

/**
 * Text as a video overlay — an **opt-in** renderer a host supplies.
 *
 * Nothing in `@pictor/video-skia` knows this exists. `composeVideoFrame`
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
   * The exact overlay object this was laid out from.
   *
   * The edit check. An id is stable across an edit and the object is not, so
   * matching on the id alone would keep the old text laid out under the new
   * one — same size, same line breaks, wrong words.
   */
  overlay: VideoOverlay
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
   * entries are opaque to `@pictor/video-skia`: it looks one up by the id the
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
}

/**
 * Is this opaque payload a text overlay's data?
 *
 * **Validation lives here, at the renderer boundary.** `@pictor/video-skia`
 * never inspects `overlay.data` — it cannot, because `data` is an open
 * `JsonValue` and only the renderer claiming a type knows what shape it should
 * be. Rejecting here turns a malformed payload into an `invalid` measurement
 * with a reason, rather than a crash inside a paragraph builder.
 *
 * @experimental
 */
export function validateTextOverlayData(data: unknown): { ok: true; data: TextLayerData } | { ok: false; reason: string } {
  if (typeof data !== 'object' || data === null) return { ok: false, reason: 'data is not an object' }
  const d = data as Partial<TextLayerData>
  if (!Array.isArray(d.spans)) return { ok: false, reason: 'spans is not an array' }
  if (d.spans.length === 0) return { ok: false, reason: 'spans is empty' }
  for (const span of d.spans) {
    if (typeof span !== 'object' || span === null) return { ok: false, reason: 'a span is not an object' }
    const s = span as { text?: unknown; color?: unknown; fontFamily?: unknown; fontSize?: unknown }
    if (typeof s.text !== 'string') return { ok: false, reason: 'a span has no text' }
    if (typeof s.color !== 'string') return { ok: false, reason: 'a span has no color' }
    /*
      Every field the paragraph builder passes straight to native.

      These are checked because omitting them does not fail here — it fails
      inside `pushStyle` as `Value is undefined, expected a String`, with a
      stack that names Skia rather than the payload that was wrong. Turning a
      malformed payload into an `invalid` measurement with a reason is the whole
      reason validation lives at this boundary.
    */
    if (typeof s.fontFamily !== 'string' || s.fontFamily.length === 0) {
      return { ok: false, reason: 'a span has no fontFamily' }
    }
    if (typeof s.fontSize !== 'number' || !Number.isFinite(s.fontSize) || s.fontSize <= 0) {
      return { ok: false, reason: 'a span has no positive fontSize' }
    }
  }
  if (typeof d.maxWidth !== 'number' || !Number.isFinite(d.maxWidth) || d.maxWidth <= 0) {
    return { ok: false, reason: 'maxWidth is not a positive number' }
  }
  if (d.align !== 'left' && d.align !== 'center' && d.align !== 'right') {
    return { ok: false, reason: 'align is not left, center or right' }
  }
  return { ok: true, data: data as TextLayerData }
}

/** @experimental */
export interface TextOverlayRendererOptions {
  /** Fonts to lay out with. Changing them requires a `prepare` and bumps the revision. */
  fonts?: SkTypefaceFontProvider
  /** The overlay type to claim. Defaults to `'text'`. */
  type?: string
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
  let fonts = options.fonts

  const renderer: TextOverlayRenderer = {
    types: [type],
    revision,
    get preparedCount() {
      return Object.keys(state.value.prepared).length
    },

    prepare(overlays, projectSize) {
      if (!(projectSize.width > 0) || !Number.isFinite(projectSize.width)) return
      const current = state.value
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
          existing.overlay === overlay &&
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
        // The one layout formula, at project width. Line breaks are decided
        // here and nowhere else.
        const laid = layoutTextParagraph(check.data, projectSize.width, fonts)
        nextPrepared[overlay.id] = {
          paragraph: laid.paragraph,
          stroke: laid.stroke,
          fills: laid.fills,
          size: { width: laid.widthPx, height: laid.heightPx },
          docWidth: projectSize.width,
          overlay,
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
        state.value = { prepared: nextPrepared, rejected: nextRejected }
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
      return state.value.prepared
    },

    setFonts(next: SkTypefaceFontProvider | undefined) {
      fonts = next
      resources += 1
      state.value = { prepared: {}, rejected: state.value.rejected }
      revision.value += 1
    },

    draw(canvas: SkCanvas, overlayId: string, resource: unknown, size: Size): void {
      'worklet'
      const entry = resource as Prepared | undefined
      if (!entry) return
      // The box is the measured box, in project units, and the paragraph was
      // laid out in exactly those units — so there is nothing to scale and no
      // second chance to disagree about where a line sits.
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
      // `size` is the measured box; it is not re-derived here on purpose.
      void size
    },

  }

  return renderer
}
