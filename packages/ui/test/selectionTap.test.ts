import { describe, expect, it } from 'vitest'
import { selectedLayerTapId } from '../src/gestures/selectionTap'

describe('selectedLayerTapId', () => {
  it('selects on the first tap without editing', () => {
    expect(selectedLayerTapId({ id: 'text-1' }, false)).toBeNull()
  })

  it('edits on a tap of a layer that was already selected', () => {
    expect(selectedLayerTapId({ id: 'text-1' }, true)).toBe('text-1')
  })

  it('does nothing for an empty hit', () => {
    expect(selectedLayerTapId(null, true)).toBeNull()
  })

  it('does not edit a locked layer', () => {
    expect(selectedLayerTapId({ id: 'text-1', locked: true }, true)).toBeNull()
  })

  it('keeps the layer id, so the host can decide what is editable', () => {
    // the SDK stays type-agnostic: emoji and stickers are filtered above it
    expect(selectedLayerTapId({ id: 'sticker-1' }, true)).toBe('sticker-1')
  })
})
