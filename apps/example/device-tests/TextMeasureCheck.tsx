import { createDocument, EditorProvider, STORY_PROFILE, useEditor, type Layer, type TextLayerData } from '@pictor-sdk/core'
import { EditorCanvas, useRenderer } from '@pictor-sdk/skia'
import { InteractionProvider, LayerGestureSurface } from '@pictor-sdk/ui'
import React, { useEffect, useRef, useState } from 'react'
import { Button, Text, View } from 'react-native'

const initialDocument = createDocument({ size: { width: 360, height: 640 } })
const text: Layer = {
  id: 'measure-check', type: 'text', opacity: 1, blendMode: 'normal',
  transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
  data: { spans: [{ text: 'Text geometry', fontFamily: 'sans-serif', fontSize: 0.08, color: '#ffffff' }],
    align: 'center', maxWidth: 0.8 } satisfies TextLayerData,
}

/** Generated fixture only; no gallery, personal media or persisted document. */
export function TextMeasureCheck() {
  return <EditorProvider profile={STORY_PROFILE} initialDocument={initialDocument}>
    <InteractionProvider><Check /></InteractionProvider>
  </EditorProvider>
}

function Check() {
  const editor = useEditor()
  const renderer = useRenderer()
  const [canvasKey, setCanvasKey] = useState(0)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState('Ready')
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const run = async () => {
    setBusy(true)
    const measured = () => renderer.textMeasures.get(text.id)
    const waitFor = async (label: string, check: () => boolean) => {
      const deadline = Date.now() + 3000
      while (!check()) {
        if (!alive.current || Date.now() > deadline) throw Error(`Timed out: ${label}`)
        await new Promise<void>(resolve => setTimeout(resolve, 25))
      }
    }
    let notifications = 0
    const unsubscribe = renderer.textMeasures.subscribe(() => { notifications++ })
    try {
      editor.dispatch({ type: 'layer/remove', id: text.id })
      await waitFor('empty geometry', () => !measured())
      editor.dispatch({ type: 'layer/add', layer: text })
      await waitFor('first measurement', () => !!measured())
      const first = { ...measured()! }
      editor.dispatch({ type: 'layer/patchData', id: text.id, patch: {
        spans: [{ text: 'Text geometry\nSecond line', fontFamily: 'sans-serif', fontSize: 0.12, color: '#ffffff' }],
      } })
      await waitFor('edited geometry', () => (measured()?.height ?? 0) > first.height)
      const edited = { ...measured()! }
      editor.dispatch({ type: 'history/undo' })
      await waitFor('undo geometry', () => Math.abs((measured()?.height ?? 0) - first.height) < 1e-6)
      editor.dispatch({ type: 'history/redo' })
      await waitFor('redo geometry', () => Math.abs((measured()?.height ?? 0) - edited.height) < 1e-6)
      setCanvasKey(key => key + 1)
      // Allow the new native Canvas and gesture surface to commit and subscribe.
      await new Promise<void>(resolve => setTimeout(resolve, 250))
      editor.dispatch({ type: 'layer/patchData', id: text.id, patch: {
        spans: [{ text: 'Remounted', fontSize: 0.07, fontFamily: 'monospace', color: '#ffffff' }],
      } })
      await waitFor('remeasure after remount', () => (measured()?.height ?? edited.height) < edited.height)
      const beforeExport = notifications
      const bytes = await editor.export({ format: 'png' })
      if (bytes.length < 32 || bytes[0] !== 137 || bytes[1] !== 80) throw Error('Invalid PNG export')
      if (notifications !== beforeExport) throw Error('Export published preview measurements')
      editor.dispatch({ type: 'layer/remove', id: text.id })
      await waitFor('deleted geometry', () => !measured())
      editor.dispatch({ type: 'history/undo' })
      await waitFor('restored geometry', () => !!measured())
      const line = JSON.stringify({ verdict: 'PASS', first, edited, final: measured(), notifications, exportBytes: bytes.length })
      console.log(`TEXTMEASURECHECK ${line}`)
      if (alive.current) setResult(line)
    } catch (error) {
      const line = JSON.stringify({ verdict: 'FAIL', error: String(error) })
      console.log(`TEXTMEASURECHECK ${line}`)
      if (alive.current) setResult(line)
    } finally {
      unsubscribe()
      if (alive.current) setBusy(false)
    }
  }
  return <View style={{ flex: 1 }}>
    <Button title="Run text measurement check" disabled={busy} onPress={() => { void run() }} />
    <Text style={{ color: 'white', padding: 8 }}>{result}</Text>
    <Text style={{ color: 'white', padding: 8 }}>Selection: {editor.selection.join(', ') || 'none'}</Text>
    <EditorCanvas key={canvasKey} style={{ flex: 1 }}><LayerGestureSurface /></EditorCanvas>
  </View>
}
