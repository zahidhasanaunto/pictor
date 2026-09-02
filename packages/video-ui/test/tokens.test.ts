import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { EMPHASIS, SCRIM, TYPE, editorTokens } from '../src/tokens'

/**
 * The tokens, and the thing they exist to prevent.
 *
 * The disabled treatment was 0.35 in the top bar, 0.38 in the utility rows,
 * 0.40 in the tool rail and 0.45 on the add-media button. Nobody decided that;
 * it is what four separate typings of the same idea produce. These tests fail if
 * a component starts carrying its own copy again.
 */

const SRC = join(__dirname, '..', 'src')
const read = (name: string) => readFileSync(join(SRC, name), 'utf8')

/** Source with comments removed — prose about a value is not a use of it. */
const code = (name: string) =>
  read(name)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')

const TOKENISED = [
  'VideoToolRail.tsx',
  'VideoUtilityRow.tsx',
  'VideoTimeRuler.tsx',
  'VideoReorderSheet.tsx',
]

describe('emphasis is decided once', () => {
  it('offers one disabled value, not four', () => {
    expect(EMPHASIS.disabled).toBeGreaterThan(0)
    expect(EMPHASIS.disabled).toBeLessThan(EMPHASIS.secondary)
  })

  it('orders the steps so each is visibly weaker than the last', () => {
    expect(EMPHASIS.full).toBeGreaterThan(EMPHASIS.secondary)
    expect(EMPHASIS.secondary).toBeGreaterThan(EMPHASIS.disabled)
    expect(EMPHASIS.disabled).toBeGreaterThan(EMPHASIS.faint)
    expect(EMPHASIS.faint).toBeGreaterThan(0)
  })

  it('keeps disabled controls perceivable rather than nearly invisible', () => {
    // A control dimmed past legibility is indistinguishable from one that is
    // absent, which is the opposite of what a disabled state is for: the user
    // should be able to read what is not available yet.
    expect(EMPHASIS.disabled).toBeGreaterThanOrEqual(0.3)
  })

  it('is used by every component that had its own copy', () => {
    for (const file of TOKENISED) {
      const text = code(file)
      // No bare opacity literals in the range the disabled treatment used.
      const strays = [...text.matchAll(/opacity:\s*0\.\d+/g)].map((m) => m[0])
      expect(strays, `${file} carries its own opacity`).toEqual([])
    }
  })
})

describe('type is decided once', () => {
  it('names every size the editor uses', () => {
    for (const style of Object.values(TYPE)) {
      expect(style.fontSize).toBeGreaterThan(0)
    }
  })

  it('keeps the smallest text large enough to read', () => {
    // The ruler tick label is the floor. Below ~9 dp it stops being a label and
    // becomes texture.
    expect(TYPE.tick.fontSize).toBeGreaterThanOrEqual(9)
  })

  it('makes the readout the most prominent value in the control stack', () => {
    expect(TYPE.readout.fontSize).toBeGreaterThan(TYPE.label.fontSize)
    expect(TYPE.readout.fontSize).toBeGreaterThan(TYPE.tick.fontSize)
  })

  it('leaves no bare fontSize behind in the tokenised components', () => {
    for (const file of TOKENISED) {
      const strays = [...code(file).matchAll(/fontSize:\s*\d+/g)].map((m) => m[0])
      expect(strays, `${file} carries its own fontSize`).toEqual([])
    }
  })
})

describe('the palette is the host theme, resolved', () => {
  it('maps every semantic role to a colour', () => {
    const t = editorTokens()
    for (const [role, value] of Object.entries(t)) {
      expect(typeof value, role).toBe('string')
      expect(value.length, role).toBeGreaterThan(0)
    }
  })

  it('follows a host override rather than a private default', () => {
    const t = editorTokens({ clipSelected: '#00ff00', background: '#123456' })
    expect(t.accent).toBe('#00ff00')
    expect(t.background).toBe('#123456')
  })

  it('uses one accent for selection and for the live trim value', () => {
    // The reference gives both the same colour, which is what makes "this is
    // what you are editing" legible without a key.
    const t = editorTokens({ clipSelected: '#abcdef' })
    expect(t.accent).toBe('#abcdef')
  })

  it('keeps the scrim translucent, or it is a panel rather than a wash', () => {
    expect(SCRIM).toMatch(/^rgba\(/)
    const alpha = Number(/rgba\([^)]*,\s*([\d.]+)\)/.exec(SCRIM)![1])
    expect(alpha).toBeGreaterThan(0)
    expect(alpha).toBeLessThan(1)
  })
})

describe('the token file states its own provenance', () => {
  it('records that colour and type are Pictor’s, not the reference’s', () => {
    // The measurement document deliberately carries no hex values and no type
    // sizes. A token set that implied otherwise would be a fabrication dressed
    // as a measurement, and the next reader would treat it as authority.
    const text = read('tokens.ts')
    expect(text).toMatch(/records no hex values and no type sizes/)
    expect(text).toMatch(/Pictor's own/)
  })
})
