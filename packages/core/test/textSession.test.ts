import { describe, expect, it } from 'vitest'
import {
  DEFAULT_TEXT_SIZE,
  MAX_TEXT_SIZE,
  MIN_TEXT_SIZE,
  clampTextSize,
  collapseTextSpans,
  createTextDraft,
  editableTextLayer,
  fontChoices,
  fontLabel,
  SYSTEM_FONT_FAMILY,
  isBlankText,
  needsSpanCollapse,
  patchTextSpan,
  resolveTextSession,
  textSpanOf,
  textValueOf,
} from '../src/textSession'
import { STORY_PROFILE, type Layer, type TextLayerData } from '../src/types'

function text(id: string, value: string, extra: Partial<TextLayerData> = {}): Layer {
  return {
    id,
    type: 'text',
    transform: { x: 0.5, y: 0.4, scale: 1, rotation: 0 },
    opacity: 1,
    blendMode: 'normal',
    data: {
      spans: [{ text: value, fontFamily: 'System', fontSize: 0.07, color: '#ffffff' }],
      align: 'center',
      maxWidth: 0.9,
      ...extra,
    } satisfies TextLayerData,
  }
}

const IMAGE: Layer = {
  id: 'img',
  type: 'image',
  transform: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
  opacity: 1,
  blendMode: 'normal',
  data: { source: {}, intrinsic: { width: 100, height: 100 }, color: { adjustments: {} } },
}

describe('editableTextLayer', () => {
  it('finds the selected text layer', () => {
    const layers = [IMAGE, text('t1', 'hello')]
    expect(editableTextLayer(layers, ['t1'])?.id).toBe('t1')
  })

  it('ignores a selection that is not text', () => {
    expect(editableTextLayer([IMAGE, text('t1', 'hi')], ['img'])).toBeUndefined()
  })

  it('ignores an empty or absent selection', () => {
    expect(editableTextLayer([IMAGE, text('t1', 'hi')], [])).toBeUndefined()
    expect(editableTextLayer([IMAGE, text('t1', 'hi')], ['nope'])).toBeUndefined()
  })

  it('ignores a locked or hidden text layer', () => {
    const locked = { ...text('t1', 'hi'), locked: true }
    const hidden = { ...text('t2', 'hi'), hidden: true }
    expect(editableTextLayer([locked], ['t1'])).toBeUndefined()
    expect(editableTextLayer([hidden], ['t2'])).toBeUndefined()
  })

  it('takes the first selected text layer when several are selected', () => {
    const layers = [text('t1', 'a'), text('t2', 'b')]
    expect(editableTextLayer(layers, ['t2', 't1'])?.id).toBe('t2')
  })
})

describe('resolveTextSession', () => {
  it('edits the selected layer rather than creating a duplicate', () => {
    const session = resolveTextSession([IMAGE, text('t1', 'hello')], ['t1'])
    expect(session.kind).toBe('existing')
    expect(session.layerId).toBe('t1')
    expect(session.initialValue).toBe('hello')
  })

  it('creates a draft when nothing editable is selected', () => {
    const session = resolveTextSession([IMAGE], ['img'])
    expect(session.kind).toBe('draft')
    expect(session.initialValue).toBe('')
  })

  it('a draft starts empty, never with placeholder content', () => {
    // 'Tap to edit' used to be persisted into the document by TextPanel
    const session = resolveTextSession([], [])
    expect(session.initialValue).toBe('')
    expect(session.kind).toBe('draft')
  })
})

describe('isBlankText', () => {
  it('treats empty and whitespace-only as blank', () => {
    for (const value of ['', ' ', '\n', '\t', '   \n  ']) expect(isBlankText(value)).toBe(true)
  })

  it('treats real content as not blank', () => {
    for (const value of ['a', ' a ', '।', '🙂', '0']) expect(isBlankText(value)).toBe(false)
  })
})

describe('createTextDraft', () => {
  const draft = createTextDraft(STORY_PROFILE)

  it('is centred at a sensible Story default', () => {
    expect(draft.transform.x).toBeCloseTo(0.5, 10)
    expect(draft.transform.scale).toBe(1)
    expect(draft.transform.rotation).toBe(0)
    expect(draft.transform.y).toBeGreaterThan(0.2)
    expect(draft.transform.y).toBeLessThan(0.8)
  })

  it('starts with empty text and a normalized size', () => {
    const data = draft.data as TextLayerData
    expect(data.spans).toHaveLength(1)
    expect(data.spans[0]!.text).toBe('')
    expect(data.spans[0]!.fontSize).toBe(DEFAULT_TEXT_SIZE)
    expect(data.spans[0]!.fontSize).toBeLessThan(1)
    expect(data.maxWidth).toBeLessThanOrEqual(1)
  })

  it('gives every draft a distinct id', () => {
    expect(createTextDraft(STORY_PROFILE).id).not.toBe(createTextDraft(STORY_PROFILE).id)
  })
})

describe('clampTextSize', () => {
  it('holds the normalized range', () => {
    expect(clampTextSize(0)).toBe(MIN_TEXT_SIZE)
    expect(clampTextSize(1)).toBe(MAX_TEXT_SIZE)
    expect(clampTextSize(-5)).toBe(MIN_TEXT_SIZE)
    expect(clampTextSize(DEFAULT_TEXT_SIZE)).toBe(DEFAULT_TEXT_SIZE)
  })

  it('stays a fraction of document width, never pixels', () => {
    expect(MAX_TEXT_SIZE).toBeLessThan(1)
    expect(MIN_TEXT_SIZE).toBeGreaterThan(0)
  })

  it('survives a non-finite input', () => {
    expect(clampTextSize(Number.NaN)).toBe(DEFAULT_TEXT_SIZE)
    expect(clampTextSize(Number.POSITIVE_INFINITY)).toBe(MAX_TEXT_SIZE)
  })
})

describe('patchTextSpan', () => {
  const data = (text('t', 'hello').data as TextLayerData)

  it('patches the first span and keeps the rest', () => {
    const multi: TextLayerData = {
      ...data,
      spans: [data.spans[0]!, { ...data.spans[0]!, text: '2' }],
    }
    const patched = patchTextSpan(multi, { color: '#ff0000' })
    expect(patched.spans[0]!.color).toBe('#ff0000')
    expect(patched.spans[1]).toEqual(multi.spans[1])
  })

  it('does not mutate its input', () => {
    const before = JSON.parse(JSON.stringify(data))
    patchTextSpan(data, { color: '#000000' })
    expect(data).toEqual(before)
  })

  it('leaves other span fields alone', () => {
    const patched = patchTextSpan(data, { fontFamily: 'Serif' })
    expect(patched.spans[0]!.fontSize).toBe(data.spans[0]!.fontSize)
    expect(patched.spans[0]!.color).toBe(data.spans[0]!.color)
  })

  it('is a no-op on data with no spans', () => {
    const empty: TextLayerData = { ...data, spans: [] }
    expect(patchTextSpan(empty, { color: '#fff' })).toEqual(empty)
  })
})

describe('textValueOf / textSpanOf', () => {
  it('reads the concatenated span text', () => {
    expect(textValueOf(text('t', 'hello').data as TextLayerData)).toBe('hello')
  })

  it('joins multiple spans', () => {
    const data = text('t', 'a').data as TextLayerData
    const multi: TextLayerData = { ...data, spans: [data.spans[0]!, { ...data.spans[0]!, text: 'b' }] }
    expect(textValueOf(multi)).toBe('ab')
  })

  it('is empty for no spans', () => {
    const data = text('t', 'x').data as TextLayerData
    expect(textValueOf({ ...data, spans: [] })).toBe('')
    expect(textSpanOf({ ...data, spans: [] })).toBeUndefined()
  })

  it('preserves newlines and non-Latin text', () => {
    expect(textValueOf(text('t', 'line1\nদুই').data as TextLayerData)).toBe('line1\nদুই')
  })
})

describe('font choices', () => {
  it('always offers the system face first', () => {
    const choices = fontChoices([])
    expect(choices).toHaveLength(1)
    expect(choices[0]!.family).toBe(SYSTEM_FONT_FAMILY)
  })

  it('keeps the system face available alongside plugin fonts', () => {
    // text must never be left without a usable font while a custom face loads
    const choices = fontChoices([{ family: 'AcmeSans', label: 'Acme Sans' }])
    expect(choices.map((c) => c.family)).toEqual([SYSTEM_FONT_FAMILY, 'AcmeSans'])
    expect(choices[1]!.label).toBe('Acme Sans')
  })

  it('falls back to the family name when a plugin supplies no label', () => {
    expect(fontChoices([{ family: 'AcmeSans' }])[1]!.label).toBe('AcmeSans')
    expect(fontLabel({ family: 'X' })).toBe('X')
    expect(fontLabel({ family: 'X', label: '  ' })).toBe('X')
    expect(fontLabel({ family: 'X', label: 'Nice Name' })).toBe('Nice Name')
  })

  it('does not list the system face twice', () => {
    const choices = fontChoices([{ family: SYSTEM_FONT_FAMILY, label: 'Ignored' }])
    expect(choices).toHaveLength(1)
    expect(choices[0]!.label).toBe('System')
  })
})

describe('span collapse policy', () => {
  const multi = (): TextLayerData => ({
    spans: [
      { text: 'Hello ', fontFamily: 'System', fontSize: 0.07, color: '#ffffff' },
      { text: 'world', fontFamily: 'Serif', fontSize: 0.05, color: '#ff0000' },
    ],
    align: 'center',
    maxWidth: 0.9,
  })

  it('joins every span into the first, keeping the first span style', () => {
    const collapsed = collapseTextSpans(multi())
    expect(collapsed.spans).toHaveLength(1)
    expect(collapsed.spans[0]!.text).toBe('Hello world')
    expect(collapsed.spans[0]!.fontFamily).toBe('System')
    expect(collapsed.spans[0]!.fontSize).toBe(0.07)
  })

  it('prevents the duplication that whole-layer editing would cause', () => {
    // reading joins all spans but writing targets only the first, so editing
    // "Hello world" -> "Hello world!" without collapsing renders
    // "Hello world!world"
    const uncollapsed = patchTextSpan(multi(), { text: 'Hello world!' })
    expect(textValueOf(uncollapsed)).toBe('Hello world!world')

    const collapsed = patchTextSpan(collapseTextSpans(multi()), { text: 'Hello world!' })
    expect(textValueOf(collapsed)).toBe('Hello world!')
  })

  it('leaves single-span and empty data untouched', () => {
    const single = text('t', 'hi').data as TextLayerData
    expect(collapseTextSpans(single)).toBe(single)
    const none: TextLayerData = { ...single, spans: [] }
    expect(collapseTextSpans(none)).toBe(none)
  })

  it('does not mutate its input', () => {
    const data = multi()
    const before = JSON.parse(JSON.stringify(data))
    collapseTextSpans(data)
    expect(data).toEqual(before)
  })

  it('keeps layer-level styling', () => {
    const data: TextLayerData = {
      ...multi(),
      align: 'left',
      fill: { color: '#000', radius: 0.01, padding: 0.01, mode: 'solid' },
      stroke: { color: '#fff', width: 0.002 },
      shadow: { color: '#000', blur: 0.01, dx: 0.002, dy: 0.002 },
    }
    const collapsed = collapseTextSpans(data)
    expect(collapsed.align).toBe('left')
    expect(collapsed.fill).toEqual(data.fill)
    expect(collapsed.stroke).toEqual(data.stroke)
    expect(collapsed.shadow).toEqual(data.shadow)
  })

  it('needsSpanCollapse identifies exactly the multi-span case', () => {
    expect(needsSpanCollapse(multi())).toBe(true)
    expect(needsSpanCollapse(text('t', 'hi').data as TextLayerData)).toBe(false)
    expect(needsSpanCollapse({ ...multi(), spans: [] })).toBe(false)
  })

  it('preserves newlines and non-Latin text across the join', () => {
    const data: TextLayerData = {
      ...multi(),
      spans: [
        { text: 'এক\n', fontFamily: 'System', fontSize: 0.07, color: '#fff' },
        { text: 'দুই 🙂', fontFamily: 'System', fontSize: 0.07, color: '#fff' },
      ],
    }
    expect(textValueOf(collapseTextSpans(data))).toBe('এক\nদুই 🙂')
  })
})
