import { describe, expect, it } from 'vitest'
import { selectionForChrome } from '../src/math/preview'

const SELECTED = ['layer-1']
const MANY = ['layer-1', 'layer-2']

describe('selectionForChrome', () => {
  it('draws chrome for a selection when the profile allows it', () => {
    expect(selectionForChrome(SELECTED, true, false)).toEqual(SELECTED)
    expect(selectionForChrome(MANY, true, false)).toEqual(MANY)
  })

  it('draws nothing when the profile opts out', () => {
    // STORY_PROFILE sets interaction.layers.selectionChrome: false — its
    // direct-manipulation model has no selected-then-act step, so handles on
    // the base photo would be both wrong and (with a delete target) dangerous
    expect(selectionForChrome(SELECTED, false, false)).toBeUndefined()
    expect(selectionForChrome(MANY, false, false)).toBeUndefined()
  })

  it('never draws chrome on export, however it is configured', () => {
    // invariant 1: export never sees transient interaction state
    expect(selectionForChrome(SELECTED, true, true)).toBeUndefined()
    expect(selectionForChrome(SELECTED, false, true)).toBeUndefined()
  })

  it('draws nothing when nothing is selected', () => {
    expect(selectionForChrome([], true, false)).toBeUndefined()
    expect(selectionForChrome(undefined, true, false)).toBeUndefined()
  })

  it('opting out beats having a selection', () => {
    // the ordering that matters: a profile that says no wins over any selection
    for (const selection of [SELECTED, MANY, [], undefined]) {
      expect(selectionForChrome(selection, false, false)).toBeUndefined()
    }
  })

  it('a profile that says nothing gets chrome', () => {
    // POST_PROFILE has no interaction.layers block, so the canvas passes true —
    // which is why the Post editor shows handles and Story does not
    const fromProfile = (selectionChrome?: boolean) => selectionChrome !== false
    expect(selectionForChrome(SELECTED, fromProfile(undefined), false)).toEqual(SELECTED)
    expect(selectionForChrome(SELECTED, fromProfile(true), false)).toEqual(SELECTED)
    expect(selectionForChrome(SELECTED, fromProfile(false), false)).toBeUndefined()
  })
})
