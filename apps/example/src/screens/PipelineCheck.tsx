import {
  createDocumentFromSource,
  EditorProvider,
  POST_PROFILE,
  useEditor,
  type EditorDocument,
  type ImageLayerData,
} from '@pictor-sdk/core'
import { lutsClassic } from '@pictor-sdk/luts-classic'
import { useRenderer, type SkiaRenderer } from '@pictor-sdk/skia'
import { AlphaType, ColorType, drawAsImage, Skia } from '@shopify/react-native-skia'
import React, { useMemo, useState } from 'react'
import { Button, ScrollView, StyleSheet, Text, View } from 'react-native'
import {
  CHANGE_THRESHOLD,
  CORNER_SAMPLE,
  FRAME_CORNERS,
  EDGE_SAMPLES,
  FIXTURE_HEIGHT,
  FIXTURE_WIDTH,
  FLAT_SAMPLES,
  fixtureDataUri,
  PIPELINE_CASES,
  SCALE_TOLERANCE,
  type PipelineCase,
} from '../pipelineFixture'

/**
 * Composed-pipeline check — a permanent, repeatable device fixture.
 *
 * The vitest suites are pure maths in plain Node, so they cannot reach the one
 * place where Skia image filters are actually composed. A real bug lived there
 * undetected until a manual measurement stumbled on it: every stage rendered
 * correctly alone, and any matrix + effects combination rendered the image
 * completely unfiltered.
 *
 * So this screen renders the generated fixture through every stage alone and
 * every combination that matters, at both a preview scale and export scale,
 * samples the documented points and checks the expectations itself. It reports
 * PASS/FAIL per case with the numbers, so a screenshot is the whole record.
 *
 * Run it on a release build after any change to the filter chain.
 */

/** A sampled pixel as 0..255 R, G, B. */
type Rgb = [number, number, number]

/**
 * Mean channel value — what a *brightness* claim is about.
 *
 * Only ever used for brightness. Difference claims go per channel: a tint is
 * close to luminance-neutral by design, so averaging hid a plainly teal sample
 * behind a 3/255 mean change.
 */
const luma = (rgb: Rgb) => Math.round((rgb[0] + rgb[1] + rgb[2]) / 3)

/** The largest per-channel difference — sees a hue shift the mean cannot. */
const channelDelta = (a: Rgb, b: Rgb) => Math.max(...a.map((v, i) => Math.abs(v - b[i]!)))

/** Drop alpha — every colour claim is about the visible channels. */
const rgb = (c: [number, number, number, number]): Rgb => [c[0], c[1], c[2]]

interface Reading {
  /** Sampled pixels at the flat points, preview scale then export scale. */
  preview: Rgb[]
  export: Rgb[]
  /** The edge span, export scale only — the two scales differ in geometry there. */
  edge: number[]
  /** The vignette corner, at both scales. */
  corner: { preview: number; export: number }
  /** Alpha at each frame corner — 255 means no background is showing. */
  frame: number[]
}

interface CaseResult {
  id: string
  label: string
  stages: string
  reading: Reading
  failures: string[]
}

/** Preview scale: small, as a real preview is, and a different ratio from export. */
const PREVIEW_SCALE = 0.25
const EXPORT_SCALE = 1

async function readPoints(
  renderer: SkiaRenderer,
  doc: EditorDocument,
  scale: number,
  isExport: boolean,
  points: ReadonlyArray<{ x: number; y: number }>,
): Promise<Array<[number, number, number, number]>> {
  const width = Math.max(1, Math.round(doc.size.width * scale))
  const height = Math.max(1, Math.round(doc.size.height * scale))
  // The SAME render path the canvas and the exporter use — differing only by
  // `scale` and `isExport`, exactly as the invariant says.
  const element = renderer.renderDocument(doc, { scale, isExport })
  // Deliberately compare GPU preview with encoded/decoded production export.
  const image = isExport
    ? Skia.Image.MakeImageFromEncoded(Skia.Data.fromBytes(await renderer.exportDocument(doc, { format: 'png', scale })))
    : await drawAsImage(element as never, { width, height })
  if (!image) throw new Error('render surface failed')
  try {
    const pixels = image.readPixels(0, 0, {
      width,
      height,
      colorType: ColorType.RGBA_8888,
      alphaType: AlphaType.Unpremul,
    })
    if (!pixels) throw new Error('readPixels failed')
    const float = pixels instanceof Float32Array
    return points.map(({ x, y }) => {
      const px = Math.min(width - 1, Math.max(0, Math.round(x * width)))
      const py = Math.min(height - 1, Math.max(0, Math.round(y * height)))
      const i = (py * width + px) * 4
      const at = (o: number) => (float ? (pixels[i + o] as number) * 255 : (pixels[i + o] as number))
      return [Math.round(at(0)), Math.round(at(1)), Math.round(at(2)), Math.round(at(3))] as [
        number,
        number,
        number,
        number,
      ]
    })
  } finally {
    image.dispose()
  }
}

function applyCase(doc: EditorDocument, c: PipelineCase): EditorDocument {
  const layer = doc.layers[0]!
  const data = layer.data as ImageLayerData
  return {
    ...doc,
    layers: [
      {
        ...layer,
        data: {
          ...data,
          ...(c.perspective ? { perspective: c.perspective } : {}),
          ...(c.straighten !== undefined ? { straighten: c.straighten } : {}),
          ...(c.tiltShift ? { tiltShift: c.tiltShift } : {}),
          color: {
            adjustments: c.adjustments,
            ...(c.lut ? { lut: c.lut } : {}),
            ...(c.tinting ? { tinting: c.tinting } : {}),
          },
        } satisfies ImageLayerData,
      },
    ],
  }
}

function checkCase(
  c: PipelineCase,
  reading: Reading,
  byId: Map<string, Reading>,
): string[] {
  const failures: string[] = []
  // The fixture is neutral grey, so its source pixel is the same in all three
  // channels.
  const source: Rgb[] = FLAT_SAMPLES.map((s) => [s.source, s.source, s.source])

  reading.export.forEach((rgb, i) => {
    const sample = FLAT_SAMPLES[i]!
    const label = sample.label
    const src = source[i]!
    const value = luma(rgb)
    const moved = channelDelta(rgb, src)
    const delta = value - luma(src)
    if (c.unchangedSteps?.includes(sample.step)) {
      if (moved > 0) {
        failures.push(
          `${label}: must be untouched at ${sample.source}, got ${rgb.join('/')} — a tint escaped its range`,
        )
      }
    } else if (!(c.flatSteps ? c.flatSteps.includes(sample.step) : true)) {
      // Outside the stage's documented range, so the only claim left is the
      // single-render-path one below.
    } else if (c.flat === 'any') {
      // No per-sample claim — see FlatExpectation.
    } else if (c.flat === 'unchanged' && moved > CHANGE_THRESHOLD) {
      failures.push(`${label}: expected the source ${sample.source}, got ${rgb.join('/')}`)
    } else if (c.flat === 'brighter' && delta <= CHANGE_THRESHOLD) {
      failures.push(`${label}: expected brighter than ${sample.source}, got ${value}`)
    } else if (c.flat === 'different' && moved <= CHANGE_THRESHOLD) {
      failures.push(`${label}: expected to differ from ${sample.source}, got ${rgb.join('/')}`)
    }
    // The single-render-path invariant, measured rather than assumed.
    const drift = channelDelta(reading.preview[i]!, rgb)
    if (drift > (c.scaleTolerance ?? SCALE_TOLERANCE)) {
      failures.push(
        `${label}: preview ${reading.preview[i]!.join('/')} ≠ export ${rgb.join('/')}`,
      )
    }
  })

  // A case that silently dropped a stage reads identically to a case without
  // it — which is precisely how the chain bug presented.
  for (const otherId of c.differsFrom) {
    const other = byId.get(otherId)
    if (!other) continue
    const same = reading.export.every((rgb, i) => channelDelta(rgb, other.export[i]!) <= CHANGE_THRESHOLD)
    if (same) failures.push(`flat samples identical to "${otherId}" — a stage was dropped`)
  }

  // Convolution is invisible on flat regions, so it is asserted at the edge.
  if (c.edgeBaseline) {
    const baseline = byId.get(c.edgeBaseline)
    if (baseline) {
      const peak = Math.max(...reading.edge.map((v, i) => Math.abs(v - baseline.edge[i]!)))
      if (peak <= CHANGE_THRESHOLD) {
        failures.push(`edge span moved by at most ${peak} — that stage did nothing`)
      }
    }
  }

  // Vignette darkens the corner and nothing near the centre, so it too is
  // invisible to the flat samples.
  if (c.vignetteBaseline) {
    const baseline = byId.get(c.vignetteBaseline)
    if (baseline && reading.corner.export >= baseline.corner.export - CHANGE_THRESHOLD) {
      failures.push(
        `corner ${reading.corner.export} not darker than ${baseline.corner.export} — the vignette did nothing`,
      )
    }
  }
  // Two focus geometries are only distinguishable at the edge, since the flat
  // samples cannot see a blur on this fixture.
  if (c.edgeDiffersFrom) {
    const other = byId.get(c.edgeDiffersFrom)
    if (other) {
      const peak = Math.max(...reading.edge.map((v, i) => Math.abs(v - other.edge[i]!)))
      if (peak <= CHANGE_THRESHOLD) {
        failures.push(
          `edge span within ${peak} of "${c.edgeDiffersFrom}" — the focus geometry was ignored`,
        )
      }
    }
  }
  // The acceptance criterion for a geometric correction: it must enlarge the
  // image enough that no document background shows at any frame corner.
  if (c.coversFrame) {
    reading.frame.forEach((alpha, i) => {
      if (alpha < 255) {
        failures.push(
          `frame ${FRAME_CORNERS[i]!.label}: alpha ${alpha} — background exposed at the corner`,
        )
      }
    })
  }
  // The spatial uniform is the one thing that could differ by scale.
  if (Math.abs(reading.corner.preview - reading.corner.export) > (c.scaleTolerance ?? SCALE_TOLERANCE)) {
    failures.push(`corner: preview ${reading.corner.preview} ≠ export ${reading.corner.export}`)
  }
  return failures
}

function Runner() {
  const renderer = useRenderer()
  const { document } = useEditor()
  const [results, setResults] = useState<CaseResult[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [running, setRunning] = useState(false)

  const run = async () => {
    setRunning(true)
    setError(null)
    try {
      const lut = lutsClassic.luts?.[0]
      const points = [...FLAT_SAMPLES, ...EDGE_SAMPLES, CORNER_SAMPLE, ...FRAME_CORNERS]
      // Decode the fixture before the first case renders. Without this the
      // first render draws the missing-asset placeholder and reads back as a
      // uniform grey — which looks exactly like a broken pipeline.
      await renderer.assets.ensure((document.layers[0]!.data as ImageLayerData).source)
      if (lut) await renderer.assets.ensure(lut.source)

      const byId = new Map<string, Reading>()
      const out: CaseResult[] = []

      for (const c of PIPELINE_CASES) {
        const withLut = c.stages.includes('lut') && lut ? { ...c, lut: { id: lut.id, intensity: 1 } } : c
        const doc = applyCase(document, withLut)
        const preview = await readPoints(renderer, doc, PREVIEW_SCALE, false, points)
        const exported = await readPoints(renderer, doc, EXPORT_SCALE, true, points)
        const reading: Reading = {
          preview: preview.slice(0, FLAT_SAMPLES.length).map(rgb),
          export: exported.slice(0, FLAT_SAMPLES.length).map(rgb),
          edge: exported
            .slice(FLAT_SAMPLES.length, FLAT_SAMPLES.length + EDGE_SAMPLES.length)
            .map((c2) => luma(rgb(c2))),
          corner: {
            preview: luma(rgb(preview[FLAT_SAMPLES.length + EDGE_SAMPLES.length]!)),
            export: luma(rgb(exported[FLAT_SAMPLES.length + EDGE_SAMPLES.length]!)),
          },
          frame: exported.slice(-FRAME_CORNERS.length).map((c2) => c2[3]),
        }
        byId.set(c.id, reading)
        out.push({
          id: c.id,
          label: withLut.label,
          stages: c.stages.length ? c.stages.join(' → ') : 'none',
          reading,
          failures: checkCase(withLut, reading, byId),
        })
      }
      setResults(out)
      for (const result of out) console.log(`PIPELINECHECK ${JSON.stringify({ id: result.id, failures: result.failures })}`)
      console.log(`PIPELINECHECK ${JSON.stringify({ verdict: out.some((r) => r.failures.length) ? 'FAIL' : 'PASS', cases: out.length })}`)
    } catch (e) {
      setError(String(e))
      console.log(`PIPELINECHECK ${JSON.stringify({ verdict: 'INVALID', error: String(e) })}`)
    } finally {
      setRunning(false)
    }
  }

  const failed = results?.filter((r) => r.failures.length > 0) ?? []

  return (
    <View>
      <Button title={running ? 'Running…' : 'Run pipeline check'} onPress={run} disabled={running} />
      {error ? <Text style={styles.fail}>{error}</Text> : null}
      {results ? (
        <Text style={failed.length ? styles.fail : styles.pass} testID="pipeline-check-summary">
          {failed.length === 0
            ? `PASS — ${results.length}/${results.length} cases`
            : `FAIL — ${failed.length}/${results.length} cases`}
        </Text>
      ) : null}
      {results?.map((r) => (
        <View key={r.id} style={styles.case}>
          <Text style={r.failures.length ? styles.fail : styles.pass}>
            {r.failures.length ? '✗' : '✓'} {r.label}
          </Text>
          <Text style={styles.detail}>stages: {r.stages}</Text>
          <Text style={styles.detail}>export  [{r.reading.export.map(luma).join(', ')}]</Text>
          <Text style={styles.detail}>
            edge    [{r.reading.edge.join(', ')}] · corner {r.reading.corner.export} · frame α [
            {r.reading.frame.join(', ')}]
          </Text>
          <Text style={styles.detail}>
            preview [{r.reading.preview.map(luma).join(', ')}] · rgb{' '}
            {r.reading.export.map((c2) => c2.join('/')).join('  ')}
          </Text>
          {r.failures.map((f) => (
            <Text key={f} style={styles.fail}>
              {'  '}· {f}
            </Text>
          ))}
        </View>
      ))}
    </View>
  )
}

export function PipelineCheck() {
  const initialDocument = useMemo(
    () =>
      createDocumentFromSource(
        POST_PROFILE,
        { uri: fixtureDataUri() },
        { width: FIXTURE_WIDTH, height: FIXTURE_HEIGHT },
      ),
    [],
  )

  return (
    <EditorProvider profile={POST_PROFILE} plugins={[lutsClassic]} initialDocument={initialDocument}>
      <ScrollView style={styles.root} contentContainerStyle={styles.content}>
        <Text style={styles.title}>Composed pipeline check</Text>
        <Text style={styles.detail}>
          Generated {FIXTURE_WIDTH}×{FIXTURE_HEIGHT} step wedge · samples at stripe centres{' '}
          {FLAT_SAMPLES.map((s) => s.step).join(', ')} at y 0.6, and a ±6 document-pixel span across
          the black|white edge at x 0.25, y 0.1 · preview {PREVIEW_SCALE}× vs export {EXPORT_SCALE}×.
        </Text>
        <Runner />
      </ScrollView>
    </EditorProvider>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  content: { padding: 12, paddingBottom: 48 },
  title: { color: '#fff', fontSize: 18, fontWeight: '700', marginBottom: 6 },
  case: { marginTop: 10 },
  detail: { color: '#888', fontSize: 12 },
  pass: { color: '#4c8', fontSize: 14, fontWeight: '600' },
  fail: { color: '#f66', fontSize: 13 },
})
