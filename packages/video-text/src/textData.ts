import type { TextLayerData } from '@pictor-sdk/core'

/**
 * What a text overlay's payload must contain, checked without drawing anything.
 *
 * Split out of the renderer so the data path does not depend on the drawing
 * path. `textSession` needs to know whether a payload is text; it has no
 * business pulling in Skia to find out, and pulling it in broke this package's
 * test transform in a way that named neither module.
 *
 * One validator, used by both: the renderer refuses to draw what this rejects,
 * and the session refuses to edit it.
 *
 * @experimental
 */

/**
 * Is this opaque payload a text overlay's data?
 *
 * **Validation lives here, at the renderer boundary.** `@pictor-sdk/video-skia`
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
