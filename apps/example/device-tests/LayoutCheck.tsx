import { createDocument, createEditorStore, createRegistry, STORY_PROFILE, type ImageLayerData, type Layer } from '@pictor-sdk/core'
import { createRenderer } from '@pictor-sdk/skia'
import { fitImageToLayoutCell, layoutCellBounds, type LayoutPreset } from '@pictor-sdk/ui'
import { AlphaType, ColorType, ImageFormat, Skia, type SkImage } from '@shopify/react-native-skia'
import React, { useState } from 'react'
import { Button, Image, ScrollView, Text } from 'react-native'

const presets: LayoutPreset[] = ['1', '2v', '2h', '3v', '4grid', '6grid']
const size = { width: 360, height: 640 }
const palette = ['#dc2828', '#28dc28', '#2828dc', '#dcdc28']
const rgb = [[220, 40, 40], [40, 220, 40], [40, 40, 220], [220, 220, 40]]

function read(image: SkImage) {
  const pixels = image.readPixels(0, 0, { width: image.width(), height: image.height(), colorType: ColorType.RGBA_8888, alphaType: AlphaType.Unpremul })
  if (!pixels || pixels.length !== image.width() * image.height() * 4) throw Error('Invalid pixel read')
  return pixels
}

/** Test-only scene construction and history assertions, kept outside the host implementation. */
export function LayoutCheck() {
  const [rows, setRows] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [uri, setUri] = useState<string>()
  const report = (value: unknown) => {
    const line = JSON.stringify(value)
    console.log(`LAYOUTCHECK ${line}`)
    setRows((old) => [...old, line])
  }
  const run = async (only?: LayoutPreset, stress = false) => {
    setBusy(true); setRows([])
    try {
      const sources: Array<{ intrinsic: { width: number; height: number }; source: { uri: string } }> = []
      for (const intrinsic of [{ width: 192, height: 96 }, { width: 96, height: 192 }]) {
        const surface = Skia.Surface.Make(intrinsic.width, intrinsic.height)
        if (!surface) throw Error('Fixture surface allocation failed')
        const paint = Skia.Paint()
        try {
          palette.forEach((color, i) => {
            paint.setColor(Skia.Color(color))
            surface.getCanvas().drawRect({ x: (i % 2) * intrinsic.width / 2, y: Math.floor(i / 2) * intrinsic.height / 2,
              width: intrinsic.width / 2, height: intrinsic.height / 2 }, paint)
          })
          const image = surface.makeImageSnapshot()
          try { sources.push({ intrinsic, source: { uri: `data:image/png;base64,${image.encodeToBase64(ImageFormat.PNG)}` } }) }
          finally { image.dispose() }
        } finally { paint.dispose(); surface.dispose() }
      }
      const renderer = createRenderer(createRegistry(STORY_PROFILE))
      let failures = 0
      let cases = 0
      for (const preset of only ? [only] : presets) {
        for (const mode of ['fit', 'zoom', 'pan-start', 'pan-end'] as const) {
          const cells = layoutCellBounds(preset)
          const layers: Layer[] = cells.map((cell, i) => {
            const source = sources[i % 2]!
            const fit = fitImageToLayoutCell(cell, size, source.intrinsic, {
              zoom: mode === 'fit' ? 1 : 3,
              center: mode === 'pan-start' ? { x: -2, y: -2 } : mode === 'pan-end' ? { x: 2, y: 2 } : undefined,
            })
            return { id: `cell-${i}`, type: 'image', opacity: 1, blendMode: 'normal', transform: fit.transform,
              data: { ...source, crop: fit.crop, pixelSnap: fit.pixelSnap, color: { adjustments: {} } } }
          })
          const doc = createDocument({ size, layers })
          if (stress) {
            const times: number[] = []
            // The production export API only: no extra rendering or pixel readback.
            for (let count = 1; count <= 60; count++) {
              const started = Date.now()
              const bytes = await renderer.exportDocument(doc, { format: 'png', scale: 3 })
              times.push(Date.now() - started)
              if (bytes.length < 32 || bytes[0] !== 137 || bytes[1] !== 80) throw Error('Invalid export bytes')
              if (count % 5 === 0) {
                report({ stress: count, bytes: bytes.length })
                await new Promise<void>((resolve) => setTimeout(resolve, 2000))
              }
            }
            times.sort((a, b) => a - b)
            report({ verdict: 'PASS', scope: '60 production exports, no readbacks', cases: 60,
              medianMs: times[30], p95Ms: times[56], maxMs: times[59] })
            return
          }
          const png = await renderer.exportDocument(doc, { format: 'png', scale: 3 })
          const exported = Skia.Image.MakeImageFromEncoded(Skia.Data.fromBytes(png))
          if (!exported || exported.width() !== 1080 || exported.height() !== 1920) throw Error('Invalid PNG dimensions')
          const preview = await renderer.renderDocumentImage(doc, { scale: 1, isExport: false })
          const p = read(preview); const e = read(exported)
          const fullPreview = await renderer.renderDocumentImage(doc, { scale: 3, isExport: false })
          const full = read(fullPreview)
          let fullResolutionDifferences = 0
          for (let pixel = 0; pixel < full.length; pixel++) if (full[pixel] !== e[pixel]) fullResolutionDifferences++
          fullPreview.dispose()
          let checked = 0; let wrong = 0; let parity = 0; let worst = 0
          let boundarySamples = 0; let boundaryDifferences = 0; let boundaryWorst = 0
          const boundaryExamples: unknown[] = []
          for (let y = 2; y < size.height; y += 4) for (let x = 2; x < size.width; x += 4) {
            const i = cells.findIndex((c) => (x + 0.5) / size.width >= c.x && (x + 0.5) / size.width < c.x + c.width &&
              (y + 0.5) / size.height >= c.y && (y + 0.5) / size.height < c.y + c.height)
            if (i < 0) throw Error('Uncovered canvas')
            const cell = cells[i]!
            const data = layers[i]!.data as ImageLayerData
            // Independent fill oracle: derive source window from pixel cell size, not helper crop.
            const aspect = cell.width * size.width / (cell.height * size.height)
            const sourceAspect = data.intrinsic.width / data.intrinsic.height
            const zoom = mode === 'fit' ? 1 : 3
            const cw = Math.min(1, aspect / sourceAspect) / zoom
            const ch = Math.min(1, sourceAspect / aspect) / zoom
            const left = mode === 'pan-start' ? 0 : mode === 'pan-end' ? 1 - cw : (1 - cw) / 2
            const top = mode === 'pan-start' ? 0 : mode === 'pan-end' ? 1 - ch : (1 - ch) / 2
            const sx = left + ((x + 0.5) / size.width - cell.x) / cell.width * cw
            const sy = top + ((y + 0.5) / size.height - cell.y) / cell.height * ch
            // Exclude only fixture quadrant filtering edges (not cell edges).
            if (Math.abs(sx - 0.5) * data.intrinsic.width < 2 || Math.abs(sy - 0.5) * data.intrinsic.height < 2) continue
            const expected = rgb[(sx >= 0.5 ? 1 : 0) + (sy >= 0.5 ? 2 : 0)]!
            const pi = (y * size.width + x) * 4
            const ei = ((y * 3 + 1) * 1080 + x * 3 + 1) * 4
            let error = 0; let difference = 0
            for (let channel = 0; channel < 3; channel++) {
              error = Math.max(error, Math.abs(Number(p[pi + channel]) - expected[channel]!), Math.abs(Number(e[ei + channel]) - expected[channel]!))
              difference = Math.max(difference, Math.abs(Number(p[pi + channel]) - Number(e[ei + channel])))
            }
            const edgeDistance = Math.min(
              Math.abs(x + 0.5 - cell.x * size.width), Math.abs(x + 0.5 - (cell.x + cell.width) * size.width),
              Math.abs(y + 0.5 - cell.y * size.height), Math.abs(y + 0.5 - (cell.y + cell.height) * size.height))
            if (edgeDistance < 1) {
              boundarySamples++; if (difference > 3) boundaryDifferences++
              boundaryWorst = Math.max(boundaryWorst, difference)
              if (difference > 3 && boundaryExamples.length < 2) boundaryExamples.push({ x, y,
                preview: Array.from(p.slice(pi, pi + 3)), exported: Array.from(e.slice(ei, ei + 3)) })
            }
            checked++; if (error > 3) wrong++; if (difference > 3) parity++
            worst = Math.max(worst, error)
          }
          if (!checked || wrong || parity || fullResolutionDifferences) failures++
          cases++
          report({ preset, mode, checked, wrong, parity, worst, fullResolutionDifferences,
            boundarySamples, boundaryDifferences, boundaryWorst, boundaryExamples, pngBytes: png.length })
          if (preset === '6grid' && mode === 'fit') setUri(`data:image/png;base64,${exported.encodeToBase64(ImageFormat.PNG)}`)
          preview.dispose(); exported.dispose()
          // Actual reducer/history with replacement and complete crop+transform in one batch.
          const store = createEditorStore({ profile: STORY_PROFILE, initialDocument: doc })
          const replacement = sources[1]!
          const fit = fitImageToLayoutCell(cells[0]!, size, replacement.intrinsic)
          store.dispatch({ type: 'history/beginBatch', label: 'replacement' })
          store.dispatch({ type: 'layer/transform', id: layers[0]!.id, patch: fit.transform })
          store.dispatch({ type: 'layer/patchData', id: layers[0]!.id, patch: { ...replacement, crop: fit.crop, pixelSnap: fit.pixelSnap } })
          store.dispatch({ type: 'history/endBatch' })
          const after = store.getState().document
          store.dispatch({ type: 'history/undo' })
          if (JSON.stringify(store.getState().document) !== JSON.stringify(doc)) throw Error('Undo mismatch')
          store.dispatch({ type: 'history/redo' })
          if (JSON.stringify(store.getState().document) !== JSON.stringify(after)) throw Error('Redo mismatch')
        }
      }
      report({ verdict: failures ? 'FAIL' : 'PASS', scope: 'all sampled pixels including cell edges, and same-resolution pixels', cases, failures, historyBatches: cases })
    } catch (error) { report({ verdict: 'INVALID', error: String(error) }) }
    finally { setBusy(false) }
  }
  return <ScrollView style={{ flex: 1, backgroundColor: '#111', padding: 12 }}>
    <Text style={{ color: 'white' }}>Generated Layout fixtures. Full batch and export stress run in one process.</Text>
    {presets.map((preset) => <Button key={preset} title={`Run ${preset}`} disabled={busy} onPress={() => run(preset)} />)}
    <Button title="Run all" disabled={busy} onPress={() => run()} />
    <Button title="Export stress" disabled={busy} onPress={() => run('6grid', true)} />
    {uri && <Image source={{ uri }} style={{ width: 180, height: 320, alignSelf: 'center' }} />}
    {rows.map((row, i) => <Text key={i} selectable style={{ color: 'white', fontSize: 11 }}>{row}</Text>)}
  </ScrollView>
}
