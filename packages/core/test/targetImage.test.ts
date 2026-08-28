import { describe, expect, it } from 'vitest'
import {
  baseImageLayer,
  isEditableImageTarget,
  pinnedTargetImageLayer,
  resolveTargetImageLayer,
  type EditorDocument,
  type Layer,
} from '../src'
import { doc, imageLayer } from './helpers'

const overlay = (id: string, over: Partial<Layer> = {}): Layer => ({
  ...imageLayer(id),
  ...over,
})

const text = (id: string): Layer => ({
  id,
  type: 'text',
  transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
  opacity: 1,
  blendMode: 'normal',
  data: { spans: [], align: 'center', maxWidth: 0.8 },
})

/** base photo, a text overlay, then two photo overlays — topmost last. */
const scene = (): EditorDocument =>
  doc(imageLayer('base'), text('caption'), overlay('photo-a'), overlay('photo-b'))

describe('isEditableImageTarget', () => {
  it('accepts a plain image layer', () => {
    expect(isEditableImageTarget(imageLayer('a'))).toBe(true)
  })

  it('rejects anything that is not an editable image', () => {
    expect(isEditableImageTarget(undefined)).toBe(false)
    expect(isEditableImageTarget(text('t'))).toBe(false)
    expect(isEditableImageTarget(overlay('a', { locked: true }))).toBe(false)
    expect(isEditableImageTarget(overlay('a', { hidden: true }))).toBe(false)
  })
})

describe('resolveTargetImageLayer — run once, when a panel opens', () => {
  it('targets a selected image overlay', () => {
    expect(resolveTargetImageLayer(scene(), ['photo-a'])?.id).toBe('photo-a')
  })

  it('falls back to the base when nothing is selected', () => {
    expect(resolveTargetImageLayer(scene(), [])?.id).toBe('base')
  })

  it('falls back to the base when the selection is text', () => {
    expect(resolveTargetImageLayer(scene(), ['caption'])?.id).toBe('base')
  })

  it('falls back to the base when the selected id no longer exists', () => {
    expect(resolveTargetImageLayer(scene(), ['deleted'])?.id).toBe('base')
  })

  it('falls back to the base when the selected image is locked or hidden', () => {
    const locked = doc(imageLayer('base'), overlay('photo', { locked: true }))
    const hidden = doc(imageLayer('base'), overlay('photo', { hidden: true }))
    expect(resolveTargetImageLayer(locked, ['photo'])?.id).toBe('base')
    expect(resolveTargetImageLayer(hidden, ['photo'])?.id).toBe('base')
  })

  it('picks the topmost when several images are selected, never all of them', () => {
    // Bulk editing is not designed yet, so one explicit target — and the
    // topmost is the one the user sees on top and the one a tap would have hit.
    const target = resolveTargetImageLayer(scene(), ['photo-a', 'photo-b'])
    expect(target?.id).toBe('photo-b')
  })

  it('ignores a locked image higher in the stack and takes the next selected one', () => {
    const d = doc(imageLayer('base'), overlay('photo-a'), overlay('photo-b', { locked: true }))
    expect(resolveTargetImageLayer(d, ['photo-a', 'photo-b'])?.id).toBe('photo-a')
  })

  it('targets the base when the base itself is what is selected', () => {
    expect(resolveTargetImageLayer(scene(), ['base'])?.id).toBe('base')
  })

  it('is undefined for a document with no image at all', () => {
    expect(resolveTargetImageLayer(doc(text('caption')), [])).toBeUndefined()
  })
})

describe('single-photo documents are unaffected', () => {
  it('always resolves to the only photo, whatever is selected', () => {
    // The existing Post and Story flows must not change: with one image there
    // is only one possible answer, and it is the same one as before.
    const single = doc(imageLayer('base'), text('caption'))
    for (const selection of [[], ['base'], ['caption'], ['nope']]) {
      expect(resolveTargetImageLayer(single, selection)?.id).toBe('base')
    }
  })

  it('agrees with the old base-layer helper in that case', () => {
    const single = doc(imageLayer('base'), text('caption'))
    expect(resolveTargetImageLayer(single, ['caption'])).toBe(baseImageLayer(single))
  })
})

describe('pinnedTargetImageLayer — the session never redirects', () => {
  it('re-reads the pinned layer, so edits during a session land on it', () => {
    const d = scene()
    expect(pinnedTargetImageLayer(d, 'photo-a')?.id).toBe('photo-a')
  })

  it('does not follow a selection change', () => {
    // The failure this prevents: the user drags a slider, the selection changes
    // underneath, and the next movement lands on a different photo.
    const d = scene()
    const pinned = 'photo-a'
    // Whatever the selection now says, the pinned id is what is edited.
    expect(resolveTargetImageLayer(d, ['photo-b'])?.id).toBe('photo-b')
    expect(pinnedTargetImageLayer(d, pinned)?.id).toBe('photo-a')
  })

  it('returns undefined rather than falling back when the target is deleted', () => {
    // Falling back *here* would be exactly the silent redirect that pinning
    // exists to prevent: the next slider movement would edit the base photo.
    const withoutIt = doc(imageLayer('base'), overlay('photo-b'))
    expect(pinnedTargetImageLayer(withoutIt, 'photo-a')).toBeUndefined()
  })

  it('returns undefined when the target becomes locked or hidden mid-session', () => {
    const locked = doc(imageLayer('base'), overlay('photo-a', { locked: true }))
    const hidden = doc(imageLayer('base'), overlay('photo-a', { hidden: true }))
    expect(pinnedTargetImageLayer(locked, 'photo-a')).toBeUndefined()
    expect(pinnedTargetImageLayer(hidden, 'photo-a')).toBeUndefined()
  })

  it('is undefined before a session has pinned anything', () => {
    expect(pinnedTargetImageLayer(scene(), null)).toBeUndefined()
  })

  it('reopening resolves the new selection', () => {
    // A panel closing and reopening is a new session, so it picks up whatever
    // is selected then.
    const d = scene()
    const first = resolveTargetImageLayer(d, ['photo-a'])!.id
    const second = resolveTargetImageLayer(d, ['photo-b'])!.id
    expect(first).toBe('photo-a')
    expect(second).toBe('photo-b')
  })
})
