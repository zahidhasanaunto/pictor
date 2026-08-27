import { useEditorStore, type LuxAnalysis, type LuxAnalyzer } from '@pictor/core'
import { useEffect, useState } from 'react'
import { analyzeLux } from './luxAnalysis'
import { createRenderer } from './renderer'
import { rendererForStore } from './rendererStore'

interface AnalysisState {
  source: unknown
  analysis: LuxAnalysis
}

/**
 * The Lux proposal for an image source, or `null` until it decodes.
 *
 * Keyed by source, exactly like {@link useResolvedImageSize}: swapping images
 * reports `null` immediately rather than lending the new photograph the old
 * one's proposal. Resolution goes through the editor's shared asset cache, so
 * this costs one histogram of a 96 px thumbnail and no extra decode.
 *
 * This is a *proposal*, not document state. Nothing renders from it — the UI
 * writes it into the document when the user first engages Lux, and the render
 * path reads it from there forever after.
 *
 * @experimental
 */
export function useLuxAnalysis(source: unknown, analyzer?: LuxAnalyzer): LuxAnalysis | null {
  const store = useEditorStore()
  const renderer = rendererForStore(store, createRenderer)
  const [state, setState] = useState<AnalysisState | null>(null)

  useEffect(() => {
    if (source == null) return
    let cancelled = false
    const read = () => {
      if (cancelled) return
      const image = renderer.assets.resolve(source)
      if (!image) return
      const analysis = analyzeLux(image, analyzer)
      if (!analysis || cancelled) return
      // The analyzer is deterministic, so re-running on an unrelated cache
      // notification must not produce a new object and re-render forever.
      setState((current) =>
        current && current.source === source && sameAnalysis(current.analysis, analysis)
          ? current
          : { source, analysis },
      )
    }
    read()
    const unsubscribe = renderer.assets.subscribe(read)
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [renderer, source, analyzer])

  return state && state.source === source ? state.analysis : null
}

function sameAnalysis(a: LuxAnalysis, b: LuxAnalysis): boolean {
  return (
    a.shadowLift === b.shadowLift &&
    a.highlightRecovery === b.highlightRecovery &&
    a.contrastGain === b.contrastGain &&
    a.saturationGain === b.saturationGain
  )
}
