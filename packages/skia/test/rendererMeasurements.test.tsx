/// <reference lib="dom" />
// @vitest-environment jsdom
import React, { useEffect, useState } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { type EditorDocument } from '@pictor-sdk/core'

vi.mock('@shopify/react-native-skia', () => ({ ImageFormat: { JPEG: 0, PNG: 1, WEBP: 2 } }))
vi.mock('../src/assets', () => ({ createAssetCache: () => ({}) }))
vi.mock('../src/fonts', () => ({ createFontStore: () => ({ ensure: () => {} }) }))
vi.mock('../src/ownedImage', () => ({ drawOwnedImage: vi.fn() }))
// Stand in for the native scene builder with a synchronous measurement write.
// The real createRenderer controls which store it supplies and when it publishes.
vi.mock('../src/renderDocument', () => ({
  renderDocumentNode: (doc: EditorDocument, _opts: unknown, _registry: unknown, _assets: unknown, _fonts: unknown,
    measures?: { set: (id: string, size: { width: number; height: number }) => void }) => {
    measures?.set('text', { width: 0.5, height: doc.size.height / 1000 })
    return React.createElement('span', null, 'drawn text')
  },
}))
import { createRenderer } from '../src/renderer'

afterEach(cleanup)

it('the actual renderer never publishes from EditorCanvas render, and committed edits update hits', () => {
  const renderer = createRenderer({} as never)
  const notices: boolean[] = []
  let drawing = false
  renderer.textMeasures.subscribe(() => notices.push(drawing))
  function LayerGestureSurface() {
    const [, update] = useState(0)
    useEffect(() => {
      const refresh = () => update(v => v + 1)
      const stop = renderer.textMeasures.subscribe(refresh)
      refresh()
      return stop
    }, [])
    return <output>{renderer.textMeasures.get('text')?.height ?? 'none'}</output>
  }
  function EditorCanvas({ height }: { height: number }) {
    drawing = true
    const node = renderer.renderDocument({ size: { width: 1000, height } } as EditorDocument, { scale: 1, isExport: false })
    drawing = false
    return <>{node}</>
  }
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const tree = (height: number) => <><LayerGestureSurface /><EditorCanvas height={height} /></>
    const view = render(tree(200))
    view.rerender(tree(400))
    expect(screen.getByRole('status').textContent).toBe('0.4')
    expect(notices).toEqual([false, false])
    expect(errors.mock.calls.filter(call => String(call[0]).includes('Cannot update'))).toEqual([])
  } finally { errors.mockRestore() }
})

it('building a discarded preview or an export does not mutate live measurements', () => {
  const renderer = createRenderer({} as never)
  const notify = vi.fn()
  renderer.textMeasures.subscribe(notify)
  const doc = { size: { width: 1000, height: 200 } } as EditorDocument
  renderer.renderDocument(doc, { scale: 1, isExport: false })
  render(<>{renderer.renderDocument(doc, { scale: 1, isExport: true })}</>)
  expect(notify).not.toHaveBeenCalled()
  expect(renderer.textMeasures.get('text')).toBeUndefined()
})
