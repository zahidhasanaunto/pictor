import { readFileSync } from 'node:fs'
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
    for (const tool of ['media', 'filter', 'lux', 'adjust', 'color', 'tilt', 'perspective', 'crop', 'draw', 'sticker', 'layout', 'layers']) {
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

describe('tap outside finishes editing', () => {
  const source = readFileSync('src/composer/TextComposer.tsx', 'utf8')

  it('puts a full-canvas tap under the input with a movement limit', () => {
    // The input and controls are later siblings, so they stay above this. The
    // gesture fails once the finger travels, so a drag is not a dismiss.
    const backdrop = source.indexOf('accessibilityLabel="Finish editing text"')
    const input = source.lastIndexOf('<TextInput')
    expect(backdrop).toBeGreaterThan(-1)
    expect(backdrop).toBeLessThan(input)
    const slice = source.slice(backdrop, input)
    expect(source).toContain('<Pressable')
    expect(source).toContain('onPressIn')
    expect(slice).toContain('Math.hypot(dx, dy) > 8')
    expect(slice).toContain('if (!tapMoved.current) onDone()')
  })

  it('hides the native input glyphs on Android so only Skia draws text', () => {
    expect(source).toContain("opacity: Platform.OS === 'android' ? 0 : 1")
  })
})

describe('style controls cover what the renderer supports', () => {
  // The renderer supports stroke and shadow, so the default composer exposes
  // them rather than leaving capability the UI cannot reach.
  // vitest runs with the package root as cwd
  const source = readFileSync('src/composer/TextComposer.tsx', 'utf8')

  it('offers every style the milestone requires', () => {
    for (const label of [
      'Text size',
      'Alignment',
      'Text background',
      'Text outline',
      'Text shadow',
      'Font ',
      'Text colour ',
    ]) {
      expect(source).toContain(label)
    }
  })

  it('drives them through the public session API, not through dispatch', () => {
    // a replacement composer must be able to do everything the default does
    expect(source).toContain('session.styleText')
    expect(source).toContain('session.styleSpan')
    expect(source).toContain('session.setSize')
    expect(source).not.toContain("dispatch({ type: 'layer/")
  })

  it('keeps stroke and shadow lengths normalized', () => {
    // fractions of document width, so they scale into the export
    expect(source).toMatch(/STROKE_WIDTHS = \[undefined, 0\.\d+, 0\.\d+\]/)
    expect(source).toMatch(/blur: 0\.\d+, dx: 0\.\d+, dy: 0\.\d+/)
  })

  it('marks toggled styles as selected for assistive technology', () => {
    expect(source).toContain('accessibilityState={{ selected: Boolean(data?.stroke) }}')
    expect(source).toContain('accessibilityState={{ selected: Boolean(data?.shadow) }}')
    expect(source).toContain('accessibilityState={{ selected: Boolean(data?.fill) }}')
  })

  it('restores focus after a style change so the caret survives', () => {
    expect(source).toContain('keepFocus')
    for (const control of ['cycleAlign', 'cycleFill', 'cycleStroke', 'cycleShadow']) {
      const body = source.slice(source.indexOf(`const ${control} =`))
      expect(body.slice(0, 500)).toContain('keepFocus')
    }
  })
})
