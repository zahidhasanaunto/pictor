import {
  type EditorDocument,
  type EditorRegistry,
} from '@pictor/core'
import { type ReactNode } from 'react'
import { type AssetCache } from './assets'

/**
 * Selection chrome (dashed bbox + handles). Placeholder in Phase 2 — the real
 * chrome lands with Phase 3 interaction.
 */
let impl: ((doc: EditorDocument, selection: string[], registry: EditorRegistry, assets: AssetCache) => ReactNode) | null = null

export function setSelectionChromeRenderer(fn: typeof impl): void {
  impl = fn
}

export function renderSelectionChrome(
  doc: EditorDocument,
  selection: string[],
  registry: EditorRegistry,
  assets: AssetCache,
): ReactNode {
  return impl ? impl(doc, selection, registry, assets) : null
}
