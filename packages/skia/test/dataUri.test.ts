import { describe, expect, it } from 'vitest'
import { isDataUri, parseDataUri } from '../src/math/dataUri'

// a 1x1 transparent GIF, the smallest thing that is unambiguously a data URI
const GIF = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

describe('data URI parsing', () => {
  it('extracts mime and payload', () => {
    expect(parseDataUri(GIF)).toEqual({
      mime: 'image/gif',
      base64: 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
    })
  })

  it('handles a png payload containing base64 padding', () => {
    const parsed = parseDataUri('data:image/png;base64,iVBORw0KGgo=')
    expect(parsed?.mime).toBe('image/png')
    expect(parsed?.base64).toBe('iVBORw0KGgo=')
  })

  it('tolerates an omitted mime type', () => {
    expect(parseDataUri('data:;base64,QUJD')).toEqual({ mime: '', base64: 'QUJD' })
  })

  it('is case-insensitive about the base64 marker', () => {
    expect(parseDataUri('data:image/png;BASE64,QUJD')?.base64).toBe('QUJD')
  })

  it('rejects non-data URIs', () => {
    expect(parseDataUri('https://example.com/a.png')).toBeNull()
    expect(parseDataUri('file:///tmp/a.png')).toBeNull()
    expect(parseDataUri('')).toBeNull()
  })

  it('rejects percent-encoded data URIs rather than mis-decoding them', () => {
    expect(parseDataUri('data:image/svg+xml,%3Csvg%3E')).toBeNull()
  })

  it('rejects a data URI with no comma', () => {
    expect(parseDataUri('data:image/png;base64')).toBeNull()
  })

  it('does not mistake a payload ending in "base64" for a marker', () => {
    expect(parseDataUri('data:text/plain,base64')).toBeNull()
  })

  it('isDataUri covers both flavours', () => {
    expect(isDataUri(GIF)).toBe(true)
    expect(isDataUri('data:image/svg+xml,%3Csvg%3E')).toBe(true)
    expect(isDataUri('https://example.com/a.png')).toBe(false)
  })
})
