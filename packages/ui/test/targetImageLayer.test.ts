import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as ui from '../src/index'

/**
 * Which image each panel edits.
 *
 * The semantics live in `@pictor-sdk/core` and are tested there against documents.
 * What is asserted here is the *wiring*: that every panel meaning "the current
 * image" uses the pinned target, that the two capabilities which are genuinely
 * about the base photo say so explicitly rather than inheriting it by accident,
 * and that the pinning is real rather than a re-resolve per render.
 */

const read = (path: string) => readFileSync(`src/${path}`, 'utf8')

/** Panels and surfaces that edit "the image the user is working on". */
const TARGETED = [
  'panels/FilterStrip.tsx',
  'panels/AdjustPanel.tsx',
  'panels/LuxPanel.tsx',
  'panels/ColorPanel.tsx',
  'panels/TiltShiftPanel.tsx',
  'panels/PerspectivePanel.tsx',
  'panels/CropPanel.tsx',
  // A surface must agree with its panel, or the focus ring moves one photo
  // while the sliders edit another.
  'gestures/TiltShiftGestureSurface.tsx',
  'gestures/CropGestureSurface.tsx',
]

/** Capabilities that are about the base photo specifically. */
const BASE_ONLY = ['panels/MediaPanel.tsx', 'gestures/StoryMediaGestureSurface.tsx']

describe('image-editing panels follow the selection', () => {
  it.each(TARGETED)('%s uses the pinned target', (path) => {
    const source = read(path)
    expect(source).toContain('useTargetImageLayer()')
  })

  it.each(TARGETED)('%s no longer resolves the base directly', (path) => {
    // The old helper meant "the first image layer", which with several photos
    // silently keeps editing the base while another is selected.
    //
    // Matched as a *call* — `= useBaseImageLayer()` — because FilterStrip is
    // also where the helper is declared, and it is still exported unchanged.
    expect(read(path)).not.toContain('= useBaseImageLayer()')
  })
})

describe('base-only capabilities say so explicitly', () => {
  it.each(BASE_ONLY)('%s targets the base photo deliberately', (path) => {
    // Story media placement and its derived background are computed from the
    // base photo; following the selection there would be wrong, not merely
    // different. Stated, rather than left to whichever helper was handy.
    const source = read(path)
    expect(source).toContain('useBaseMediaLayer')
    expect(source).not.toContain('useTargetImageLayer')
  })

  it('the derived backdrop is still computed from the bottom layer', () => {
    const backdrop = readFileSync('../skia/src/renderers/mediaBackdrop.tsx', 'utf8')
    expect(backdrop).toContain('doc.layers[0]')
  })
})

describe('the pinning is real', () => {
  const hook = read('panels/useTargetImageLayer.ts')

  it('resolves from the selection only when nothing is pinned yet', () => {
    // Guarded by a ref, so a mount is a session. Re-resolving per render would
    // let a selection change mid-drag redirect the next slider movement.
    expect(hook).toContain('if (pinned.current === null)')
    expect(hook).toContain('resolveTargetImageLayer(document, selection)')
  })

  it('reads the pinned layer for its return value, never re-resolves', () => {
    // `pinnedTargetImageLayer` returns undefined for a deleted, locked or
    // hidden target rather than falling back to the base — falling back would
    // be exactly the silent redirect the pinning prevents.
    expect(hook).toContain('return pinnedTargetImageLayer(document, pinned.current)')
  })

  it('has no effect that could re-resolve later', () => {
    expect(hook).not.toContain('useEffect')
  })
})

describe('the public surface', () => {
  it('keeps useBaseImageLayer exported and unchanged', () => {
    expect(typeof ui.useBaseImageLayer).toBe('function')
  })

  it('adds useTargetImageLayer alongside it', () => {
    expect(typeof ui.useTargetImageLayer).toBe('function')
  })
})
