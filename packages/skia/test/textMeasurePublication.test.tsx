/// <reference lib="dom" />
// @vitest-environment jsdom
import React, { StrictMode, Suspense, useEffect, useState } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTextMeasurePublisher } from '../src/textMeasureStore'
import { CommitTextMeasurements } from '../src/CommitTextMeasurements'

afterEach(cleanup)

describe('committed text geometry', () => {
  it('keeps render-local measurements private until commit, including pruning', () => {
    const publisher = createTextMeasurePublisher()
    const listener = vi.fn()
    publisher.store.subscribe(listener)
    publisher.store.set('old', { width: 1, height: 1 })
    listener.mockClear()
    const frame = publisher.begin()
    frame.store.set('new', { width: 0.5, height: 0.2 })
    frame.store.set('second', { width: 0.3, height: 0.1 })
    expect(frame.store.get('new')).toEqual({ width: 0.5, height: 0.2 })
    expect(publisher.store.get('new')).toBeUndefined()
    expect(publisher.store.get('old')).toBeDefined()
    expect(listener).not.toHaveBeenCalled()
    const snapshots: unknown[] = []
    const unsubscribe = publisher.store.subscribe(() => snapshots.push({
      old: publisher.store.get('old'),
      first: publisher.store.get('new'),
      second: publisher.store.get('second'),
    }))
    frame.commit()
    expect(publisher.store.get('old')).toBeUndefined()
    expect(publisher.store.get('second')).toBeDefined()
    expect(listener).toHaveBeenCalledTimes(1)
    expect(snapshots).toEqual([{
      old: undefined,
      first: { width: 0.5, height: 0.2 },
      second: { width: 0.3, height: 0.1 },
    }])
    frame.commit()
    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
    publisher.begin().commit()
    expect(publisher.store.get('new')).toBeUndefined()
    expect(snapshots).toHaveLength(1)
  })

  it('does not publish suspended/abandoned render geometry', () => {
    const publisher = createTextMeasurePublisher()
    const listener = vi.fn()
    publisher.store.subscribe(listener)
    const suspended = new Promise(() => {})
    function Abort(): never { throw suspended }
    const frame = publisher.begin()
    frame.store.set('aborted', { width: 0.8, height: 0.2 })
    render(<Suspense fallback={<span>waiting</span>}>
      <CommitTextMeasurements commit={frame.commit}><Abort /></CommitTextMeasurements>
    </Suspense>)
    expect(screen.getByText('waiting')).toBeDefined()
    expect(publisher.store.get('aborted')).toBeUndefined()
    expect(listener).not.toHaveBeenCalled()
  })

  it('updates sibling hit geometry after commit, deduplicates StrictMode, and handles edits/remount', () => {
    const publisher = createTextMeasurePublisher()
    let insideDrawing = false
    const notifications: boolean[] = []
    publisher.store.subscribe(() => notifications.push(insideDrawing))
    function HitGeometry() {
      const [, refresh] = useState(0)
      useEffect(() => {
        const update = () => refresh(v => v + 1)
        const unsubscribe = publisher.store.subscribe(update)
        update() // catch a commit that preceded subscription
        return unsubscribe
      }, [])
      return <output>{publisher.store.get('text')?.height ?? 'unmeasured'}</output>
    }
    function Drawing({ height }: { height: number }) {
      insideDrawing = true
      const frame = publisher.begin()
      frame.store.set('text', { width: 0.5, height })
      insideDrawing = false
      return <CommitTextMeasurements commit={frame.commit}><span>picture</span></CommitTextMeasurements>
    }
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const tree = (height: number) => <StrictMode><HitGeometry /><Drawing height={height} /></StrictMode>
      const view = render(tree(0.2))
      expect(screen.getByRole('status').textContent).toBe('0.2')
      view.rerender(tree(0.4))
      expect(screen.getByRole('status').textContent).toBe('0.4')
      view.rerender(tree(0.4))
      expect(notifications).toEqual([false, false])
      view.unmount()
      render(tree(0.6))
      expect(screen.getByRole('status').textContent).toBe('0.6')
      expect(notifications).toEqual([false, false, false])
      expect(errors.mock.calls.filter(call => String(call[0]).includes('Cannot update'))).toEqual([])
    } finally { errors.mockRestore() }
  })
})
