// @vitest-environment jsdom
import { act, render, renderHook } from '@testing-library/react'
import React from 'react'
import { describe, expect, it } from 'vitest'
import {
  EditorProvider,
  POST_PROFILE,
  useEditor,
  useLayer,
  useLuts,
  useTools,
  type EditorPlugin,
} from '../src'
import { doc, imageLayer } from './helpers'

const lutPack: EditorPlugin = {
  id: 'pack',
  luts: [{ id: 'aurora', label: 'Aurora', source: 'aurora.png' }],
}

function wrapper({ children }: { children: React.ReactNode }) {
  return (
    <EditorProvider
      profile={POST_PROFILE}
      plugins={[lutPack]}
      initialDocument={doc(imageLayer('a'))}
    >
      {children}
    </EditorProvider>
  )
}

describe('react bindings', () => {
  it('useEditor exposes state and updates propagate', () => {
    const { result } = renderHook(() => useEditor(), { wrapper })
    expect(result.current.document.layers).toHaveLength(1)
    expect(result.current.profile.id).toBe('post')
    expect(result.current.canUndo).toBe(false)

    act(() => result.current.dispatch({ type: 'layer/transform', id: 'a', patch: { x: 0.2 } }))
    expect(result.current.document.layers[0]!.transform.x).toBe(0.2)
    expect(result.current.canUndo).toBe(true)

    act(() => result.current.dispatch({ type: 'history/undo' }))
    expect(result.current.document.layers[0]!.transform.x).toBe(0.5)
    expect(result.current.canRedo).toBe(true)
  })

  it('selection and activeTool round-trip through the api', () => {
    const { result } = renderHook(() => useEditor(), { wrapper })
    act(() => result.current.select(['a']))
    expect(result.current.selection).toEqual(['a'])
    act(() => result.current.setActiveTool('filter'))
    expect(result.current.activeTool).toBe('filter')
  })

  it('useLayer returns the live layer or undefined', () => {
    const { result } = renderHook(() => ({ layer: useLayer('a'), editor: useEditor() }), {
      wrapper,
    })
    expect(result.current.layer?.id).toBe('a')
    act(() => result.current.editor.dispatch({ type: 'layer/remove', id: 'a' }))
    expect(result.current.layer).toBeUndefined()
  })

  it('useTools / useLuts read from the registry', () => {
    const { result } = renderHook(() => ({ tools: useTools(), luts: useLuts() }), { wrapper })
    expect(result.current.tools.map((t) => t.id)).toEqual(['filter', 'lux', 'adjust', 'color', 'tilt', 'perspective', 'crop'])
    expect(result.current.luts.map((l) => l.id)).toEqual(['aurora'])
  })

  it('EditorProvider with a source builds a single-image document', () => {
    let captured: ReturnType<typeof useEditor> | null = null
    function Probe() {
      captured = useEditor()
      return null
    }
    render(
      <EditorProvider profile={POST_PROFILE} source={{ uri: 'file://p.jpg' }}>
        <Probe />
      </EditorProvider>,
    )
    expect(captured!.document.size).toEqual(POST_PROFILE.canvas)
    expect(captured!.document.layers).toHaveLength(1)
    expect(captured!.document.layers[0]!.type).toBe('image')
  })

  it('hooks outside a provider throw a helpful error', () => {
    expect(() => renderHook(() => useEditor())).toThrow(/EditorProvider/)
  })
})
