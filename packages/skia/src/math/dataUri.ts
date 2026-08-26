/**
 * `data:` URI parsing, kept Skia-free so it is unit-testable in plain Node.
 *
 * Inlined assets are a legitimate way to ship small artwork (demo stickers,
 * watermarks, icons) without an asset pipeline, but `Skia.Data.fromURI` treats
 * a source as something to fetch and cannot read one. Recognising them here
 * lets the asset cache decode them directly.
 */
export interface ParsedDataUri {
  /** MIME type, or an empty string when the URI omits it. */
  mime: string
  /** Base64 payload, already stripped of the `data:…;base64,` prefix. */
  base64: string
}

/**
 * Parse a base64 `data:` URI. Returns null for anything else — including
 * percent-encoded (non-base64) data URIs, which callers should treat as
 * unsupported rather than mis-decode.
 */
export function parseDataUri(uri: string): ParsedDataUri | null {
  if (!uri.startsWith('data:')) return null
  const comma = uri.indexOf(',')
  if (comma === -1) return null
  const meta = uri.slice(5, comma)
  if (!/(^|;)base64$/i.test(meta)) return null
  return {
    mime: meta.replace(/;base64$/i, ''),
    base64: uri.slice(comma + 1),
  }
}

/** True when the source string is a data URI of any flavour. */
export function isDataUri(uri: string): boolean {
  return uri.startsWith('data:')
}
