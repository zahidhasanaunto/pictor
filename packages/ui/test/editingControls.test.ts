import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const adjust = readFileSync('src/panels/AdjustPanel.tsx', 'utf8')
const crop = readFileSync('src/panels/CropPanel.tsx', 'utf8')

describe('per-adjustment reset', () => {
  it('is offered only once the adjustment is set', () => {
    // no reset affordance on an untouched adjustment — there is nothing to undo
    expect(adjust).toContain('touchedActive ?')
    expect(adjust).toContain('hasAdjustment(adjustments, activeKey)')
  })

  it('clears the active adjustment through the core helper', () => {
    expect(adjust).toContain('adjustmentResetPatch(activeKey)')
  })

  it('opens no batch of its own, so it joins the tool session', () => {
    const body = adjust.slice(adjust.indexOf('const resetActive'), adjust.indexOf('return ('))
    expect(body).not.toContain('beginBatch')
    expect(body).not.toContain('endBatch')
  })

  it('is labelled for assistive technology', () => {
    expect(adjust).toContain('accessibilityLabel={`Reset ${LABELS[activeKey] ?? activeKey}`}')
    expect(adjust).toContain('accessibilityRole="button"')
  })
})

describe('flip controls', () => {
  it('offers both axes', () => {
    expect(crop).toContain("(['horizontal', 'vertical'] as const)")
  })

  it('goes through the core helper rather than hand-rolling the toggle', () => {
    expect(crop).toContain('flipPatch(layer.transform, axis)')
    expect(crop).toContain('isFlipped(layer.transform, axis)')
  })

  it('patches only the transform, leaving crop and straighten alone', () => {
    const body = crop.slice(crop.indexOf('const flip ='), crop.indexOf('return ('))
    expect(body).toContain("type: 'layer/transform'")
    expect(body).not.toContain('crop')
    expect(body).not.toContain('straighten')
  })

  it('opens no batch of its own, so it joins the crop session', () => {
    const body = crop.slice(crop.indexOf('const flip ='), crop.indexOf('return ('))
    expect(body).not.toContain('beginBatch')
    expect(body).not.toContain('endBatch')
  })

  it('exposes state and labels for assistive technology', () => {
    expect(crop).toContain('accessibilityLabel={`Flip ${axis}`}')
    expect(crop).toContain('accessibilityState={{ selected: on }}')
    // the pre-existing rotate control gained a label alongside
    expect(crop).toContain('accessibilityLabel="Rotate 90 degrees"')
  })
})

describe('example boundary', () => {
  it('contains no editor implementation logic for these controls', () => {
    const story = readFileSync('../../apps/example/src/screens/StoryEditor.tsx', 'utf8')
    const post = readFileSync('../../apps/example/src/screens/PostEditor.tsx', 'utf8')
    for (const source of [story, post]) {
      expect(source).not.toContain('flipPatch')
      expect(source).not.toContain('adjustmentResetPatch')
      expect(source).not.toContain('beginBatch')
    }
  })
})
