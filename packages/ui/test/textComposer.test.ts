import { describe, expect, it } from 'vitest'
import { mergeSlots } from '../src/Editor'
import { BUILTIN_PANELS, resolvePanel } from '../src/ToolPanelHost'
import { resolveGestureSurface } from '../src/gestures/routing'

describe('text composer slot', () => {
  it('is a default slot, so the editor ships one', () => {
    expect(mergeSlots().TextComposer).toBeTypeOf('function')
  })

  it('can be replaced without touching the canvas or the editor', () => {
    const Custom = () => null
    const slots = mergeSlots({ TextComposer: Custom })
    expect(slots.TextComposer).toBe(Custom)
    expect(slots.CanvasStage).toBe(mergeSlots().CanvasStage)
    expect(slots.TopBar).toBe(mergeSlots().TopBar)
    expect(slots.ToolPanelHost).toBe(mergeSlots().ToolPanelHost)
  })

  it('can be removed entirely, leaving text to a host surface', () => {
    expect(mergeSlots({ TextComposer: null }).TextComposer).toBeNull()
  })
})

describe('text tool has no bottom-sheet panel', () => {
  it('is not in the built-in panel map', () => {
    // the composer IS the text tool's UI; a panel here would open a second
    // history batch alongside the session's and render underneath it
    expect(BUILTIN_PANELS.text).toBeUndefined()
    expect(resolvePanel('text', undefined)).toBeNull()
  })

  it('still resolves panels for every other built-in tool', () => {
    for (const tool of ['media', 'filter', 'adjust', 'crop', 'draw', 'sticker', 'layout', 'layers']) {
      expect(resolvePanel(tool, undefined)).toBeTypeOf('function')
    }
  })

  it('a plugin may still supply its own text panel', () => {
    const Panel = () => null
    expect(resolvePanel('text', Panel)).toBe(Panel)
  })
})

describe('composing disables canvas gestures', () => {
  it('routes to the composer, not to any canvas surface', () => {
    expect(resolveGestureSurface('text')).toBe('text')
  })

  it('overlay, media, draw and crop are all inactive while composing', () => {
    const surface = resolveGestureSurface('text')
    for (const other of ['overlay', 'media', 'draw', 'crop']) expect(surface).not.toBe(other)
  })

  it('drag is available again the moment composing ends', () => {
    // finishing clears the active tool, which routes straight back to overlay —
    // there is no intermediate state in which dragging is dead
    expect(resolveGestureSurface(null)).toBe('overlay')
  })
})
