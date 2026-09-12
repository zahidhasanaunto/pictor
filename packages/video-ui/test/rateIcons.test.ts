import { availablePreviewRates, composeRate } from '@pictor-sdk/video-core'
import { railItemsWithoutIcon } from './railItemScan'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Three rates, three icons, and the rail's geometry untouched.
 *
 * The rail previously drew one gauge glyph for 0.5×, 1× and 2×, leaving the
 * label to carry every distinction. An icon set whose members differ only under
 * inspection is, to a glance, one icon repeated — so the row scanned as three
 * identical buttons.
 *
 * What must *not* change is anything the finger relies on: the 70 dp pitch, the
 * item width, the labels, the accessibility roles, and the inset selected
 * border. A visual slice that moved a control would be a worse trade than the
 * ambiguity it fixed.
 */

const SRC = join(__dirname, '..', 'src')
const SCREEN = join(__dirname, '..', '..', '..', 'apps', 'example', 'src', 'screens')

const code = (path: string) =>
  readFileSync(path, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')

const icons = () => code(join(SRC, 'icons.tsx'))
const rail = () => code(join(SRC, 'VideoToolRail.tsx'))
const screen = () => code(join(SCREEN, 'ReelsEditor.tsx'))

describe('the three rates have three icons', () => {
  it('exports one per direction', () => {
    const text = icons()
    for (const name of ['IconRateSlow', 'IconRateNormal', 'IconRateFast']) {
      expect(text, name).toContain(`export function ${name}`)
    }
  })

  it('gives each a different needle angle', () => {
    // The whole distinction. Equal angles would restore the defect while
    // looking like three icons in the source.
    const text = icons()
    const angles = [...text.matchAll(/angle="(-?\d+)deg"/g)].map((m) => m[1])
    expect(angles).toHaveLength(3)
    expect(new Set(angles).size).toBe(3)
  })

  it('keeps the angles far enough apart to read at 20 dp', () => {
    const text = icons()
    const angles = [...text.matchAll(/angle="(-?\d+)deg"/g)]
      .map((m) => Number(m[1]))
      .sort((a, b) => a - b)
    for (let i = 1; i < angles.length; i += 1) {
      expect(angles[i]! - angles[i - 1]!).toBeGreaterThanOrEqual(40)
    }
  })

  it('puts unity upright, with slow and fast on either side', () => {
    const text = icons()
    expect(text).toMatch(/IconRateSlow[\s\S]{0,120}angle="-\d+deg"/)
    expect(text).toMatch(/IconRateNormal[\s\S]{0,120}angle="0deg"/)
    expect(text).toMatch(/IconRateFast[\s\S]{0,120}angle="\d+deg"/)
  })

  it('shares one body, so the three cannot drift apart', () => {
    const text = icons()
    expect(text).toContain('function RateDial')
    // Each is a thin wrapper, not its own drawing.
    for (const name of ['IconRateSlow', 'IconRateNormal', 'IconRateFast']) {
      const body = new RegExp(`export function ${name}[\\s\\S]{0,200}?\\n\\}`).exec(text)![0]
      expect(body, name).toContain('RateDial')
    }
  })

  it('is drawn from views, with no asset or third-party artwork', () => {
    const text = icons()
    expect(text).not.toMatch(/require\(.*\.(png|svg|jpg)/)
    expect(text).not.toMatch(/<Image/)
    expect(text).not.toMatch(/<Svg|<Path/)
  })
})

describe('the screen picks the icon from the rate, not a fixed list', () => {
  it('chooses by comparison with unity', () => {
    // A host offering 0.25× or 4× still gets a sensible needle.
    const text = screen()
    expect(text).toMatch(/rate < 1/)
    expect(text).toMatch(/rate > 1/)
  })

  it('gives every rail item an icon', () => {
    const text = screen()
    const withoutIcon = railItemsWithoutIcon(text)
    // Both diagnostics-only: `fixtures` loads the bundled clips, `music` the
    // bundled audio bed. Neither ships, and neither is part of the rail.
    expect(withoutIcon).toEqual(['fixtures', 'music'])
  })
})

describe('the rail geometry is untouched', () => {
  it('keeps the measured pitch and item width', () => {
    const text = rail()
    expect(text).toContain('const DEFAULT_PITCH = 70')
    expect(text).toContain('const DEFAULT_ITEM_WIDTH = 58')
  })

  it('keeps the selected border inset rather than outset', () => {
    // An outset border would grow the item and shift the pitch on selection.
    const text = rail()
    expect(text).toContain('borderWidth: 1.5')
    expect(text).toMatch(/width: 44,\s*height: 44/)
  })

  it('still reports role and state for every item', () => {
    const text = rail()
    expect(text).toContain('accessibilityRole="button"')
    expect(text).toContain('disabled: item.disabled === true')
    expect(text).toContain('selected: item.selected === true')
  })

  it('still restores scroll position when the item set changes', () => {
    // The swap between global and clip rails replaces every child, and a
    // ScrollView resets to the start when that happens.
    const text = rail()
    expect(text).toContain('onContentSizeChange={restore}')
    expect(text).toContain('scrollTo({ x: scrollX.current, animated: false })')
  })
})

describe('a constrained rate is absent, never clamped', () => {
  it('drops a rate the clip speed cannot reach', () => {
    // 6x clip previewed at 2x asks for 12x against a ceiling of 10. The button
    // is not offered, rather than offered and quietly doing something else.
    const offered = availablePreviewRates(6, [0.5, 1, 2])
    expect(offered).not.toContain(2)
    expect(offered).toEqual([0.5, 1])
  })

  it('keeps a rate that lands exactly on the ceiling', () => {
    // 5x at 2x is 10x, which is the ceiling and not beyond it. Written down
    // because the first version of this test assumed otherwise and failed —
    // the boundary belongs to the allowed side.
    expect(composeRate(5, 2).constrained).toBe(false)
    expect(availablePreviewRates(5, [0.5, 1, 2])).toEqual([0.5, 1, 2])
  })

  it('drops everything above unity on a very fast clip', () => {
    expect(availablePreviewRates(20, [0.5, 1, 2])).toEqual([0.5])
  })

  it('offers all three at unity speed', () => {
    expect(availablePreviewRates(1, [0.5, 1, 2])).toEqual([0.5, 1, 2])
  })

  it('never offers a rate whose composition is constrained', () => {
    for (const speed of [0.25, 0.5, 1, 2, 4, 5, 5.5, 6, 8, 10, 20]) {
      for (const rate of availablePreviewRates(speed, [0.5, 1, 2])) {
        expect(composeRate(speed, rate).constrained, `${speed}x at ${rate}x`).toBe(false)
      }
    }
  })

  it('never clamps a rate it did offer', () => {
    // The property that matters: an offered button does what its label says.
    for (const speed of [1, 2, 5, 6, 20]) {
      for (const rate of availablePreviewRates(speed, [0.5, 1, 2])) {
        expect(composeRate(speed, rate).rate).toBeCloseTo(speed * rate, 6)
      }
    }
  })
})
