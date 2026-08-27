import { describe, expect, it, vi } from 'vitest'
import { createTextMeasureStore, preferMeasuredSize } from '../src/textMeasureStore'

describe('text measure store', () => {
  it('records and returns what the renderer measured', () => {
    const store = createTextMeasureStore()
    store.set('t1', { width: 0.9, height: 0.3 })
    expect(store.get('t1')).toEqual({ width: 0.9, height: 0.3 })
  })

  it('is empty for a layer that has not been drawn', () => {
    expect(createTextMeasureStore().get('nope')).toBeUndefined()
  })

  it('notifies when a measurement changes', () => {
    const store = createTextMeasureStore()
    const listener = vi.fn()
    store.subscribe(listener)
    store.set('t1', { width: 0.9, height: 0.3 })
    expect(listener).toHaveBeenCalledTimes(1)
    store.set('t1', { width: 0.9, height: 0.5 })
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('does not notify when the measurement is unchanged', () => {
    // the renderer re-measures every frame; notifying each time would
    // re-render the gesture surface continuously
    const store = createTextMeasureStore()
    const listener = vi.fn()
    store.set('t1', { width: 0.9, height: 0.3 })
    store.subscribe(listener)
    for (let i = 0; i < 60; i++) store.set('t1', { width: 0.9, height: 0.3 })
    expect(listener).not.toHaveBeenCalled()
  })

  it('ignores a degenerate measurement', () => {
    const store = createTextMeasureStore()
    store.set('t1', { width: 0, height: 0.3 })
    store.set('t2', { width: 0.9, height: 0 })
    expect(store.get('t1')).toBeUndefined()
    expect(store.get('t2')).toBeUndefined()
  })

  it('forgets a removed layer and notifies once', () => {
    const store = createTextMeasureStore()
    const listener = vi.fn()
    store.set('t1', { width: 0.9, height: 0.3 })
    store.subscribe(listener)
    store.forget('t1')
    expect(store.get('t1')).toBeUndefined()
    expect(listener).toHaveBeenCalledTimes(1)
    store.forget('t1')
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('unsubscribes cleanly', () => {
    const store = createTextMeasureStore()
    const listener = vi.fn()
    store.subscribe(listener)()
    store.set('t1', { width: 0.9, height: 0.3 })
    expect(listener).not.toHaveBeenCalled()
  })
})

describe('preferMeasuredSize', () => {
  const estimate = { width: 0.5, height: 0.2 }

  it('prefers the renderer measurement', () => {
    expect(preferMeasuredSize({ width: 0.9, height: 0.31 }, estimate)).toEqual({
      width: 0.9,
      height: 0.31,
    })
  })

  it('falls back to the estimate before the layer is drawn', () => {
    expect(preferMeasuredSize(undefined, estimate)).toBe(estimate)
  })

  it('ignores a degenerate measurement', () => {
    expect(preferMeasuredSize({ width: 0, height: 0 }, estimate)).toBe(estimate)
  })
})
