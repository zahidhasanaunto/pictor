import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { railItemsWithoutIcon } from './railItemScan'
import { describe, expect, it } from 'vitest'
import { editorLayout } from '../src/editorLayout'

/**
 * Geometry **and** presence, because geometry alone scored a perfect match on a
 * screen that was visibly missing three rows.
 *
 * Every measured offset already agreed with `editorLayout` to within 0.2 dp
 * while the ruler, both utility rows and the add-media button were simply not
 * rendered. The layout reserved their space at exactly the right place and the
 * screen passed nothing into the slots, so the numbers were right and the editor
 * was wrong. A comparison that cannot tell those apart is not a comparison.
 *
 * So this file asserts two different things:
 *
 * - the computed rects still match the measurement document, to the dp; and
 * - the screen actually **fills** every region the layout reserves. Reserved and
 *   empty must fail, which is the case that previously passed.
 *
 * The presence half reads the example's source. That is a blunt instrument — it
 * proves a slot is wired, not that pixels landed — but it is the check that
 * would have caught the real defect, and it costs no device.
 */

const ROOT = join(__dirname, '..', '..', '..')
const SCREEN = join(ROOT, 'apps', 'example', 'src', 'screens', 'ReelsEditor.tsx')

/** The reference viewport and its insets, from the measurement document. */
const REFERENCE = { width: 411, height: 914 }
const REFERENCE_INSETS = { top: 52, bottom: 0, left: 0, right: 0 }

const layout = () => editorLayout({ ...REFERENCE, insets: REFERENCE_INSETS })
const round = (n: number) => Math.round(n)

/** The example screen, with comments stripped. */
function screenSource(): string {
  const raw = readFileSync(SCREEN, 'utf8')
  // Comments are prose about the code, and this file's history includes two
  // false passes caused by matching a word inside a doc comment.
  return raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

describe('the measured geometry still holds', () => {
  it('places every region where the reference put it', () => {
    const l = layout()
    expect(round(l.preview.y)).toBe(52)
    expect(round(l.preview.height)).toBe(492)
    expect(round(l.transport.y)).toBe(544)
    expect(round(l.ruler.y)).toBe(600)
    expect(round(l.ruler.height)).toBe(32)
    expect(round(l.track.y)).toBe(642)
    expect(round(l.track.height)).toBe(54)
    expect(round(l.utilityRows[0]!.y)).toBe(699)
    expect(round(l.utilityRows[1]!.y)).toBe(739)
    expect(round(l.utilityRows[0]!.height)).toBe(36)
    expect(round(l.rail.y)).toBe(820)
  })

  it('reserves two utility rows, which is what the reference shows', () => {
    expect(layout().utilityRows).toHaveLength(2)
  })
})

describe('every reserved region is filled', () => {
  /**
   * The slots the shell offers, and whether the screen passes anything.
   *
   * `ruler={` rather than `ruler` — the bare word appears in prose and in the
   * layout type, and matching those is how a presence check quietly becomes a
   * spelling check.
   */
  const SLOTS = ['topBar=', 'preview=', 'transport=', 'ruler=', 'track=', 'utilityRow=', 'rail=']

  it('passes a renderer to each one', () => {
    const source = screenSource()
    const missing = SLOTS.filter((slot) => !source.includes(slot))
    expect(missing).toEqual([])
  })

  it('fails if a region is reserved and left empty', () => {
    // The defect this file exists for, stated as a test of the test: a screen
    // that omits the ruler slot must not pass.
    const withoutRuler = screenSource().replace(/ruler=/g, 'notTheRuler=')
    const missing = SLOTS.filter((slot) => !withoutRuler.includes(slot))
    expect(missing).toEqual(['ruler='])
  })
})

describe('the elements the screenshot comparison found absent', () => {
  const source = () => screenSource()

  it('renders a ruler with real ticks, not a placeholder', () => {
    expect(source()).toContain('VideoTimeRuler')
  })

  it('renders both utility rows', () => {
    const text = source()
    expect(text).toContain('VideoUtilityRow')
    expect(text).toContain('Add audio')
    expect(text).toContain('Add text')
  })

  it('renders the add-media control', () => {
    expect(source()).toContain('VideoAddMediaButton')
  })

  it('shows position over duration, not duration alone', () => {
    // The measured readout is a pair. A single `formatMicros(durationUs)` was
    // what shipped, and it reads as a position that never moves.
    expect(source()).toMatch(/formatMicros\(playheadUs\)\}\s*\/\s*\{formatMicros\(durationUs\)/)
  })

  it('has a top bar Close and a Next', () => {
    const text = source()
    expect(text).toContain('VideoBarAction')
    expect(text).toContain('"Close"')
    expect(text).toContain('"Next"')
  })

  it('gives every rail item an icon rather than an empty square', () => {
    // Each entry in either rail must carry one. An `icon:`-less item renders as
    // a bare rounded rectangle, which is what the reference comparison flagged.
    const text = source()
    const items = [...text.matchAll(/id: '([a-z-]+)'/g)].map((m) => m[1])
    expect(items.length).toBeGreaterThan(6)
    /*
      Scanned by counting braces, not by a regex. The obvious pattern stops at
      the first `}` — which lands inside `${...}` the moment a label
      interpolates a value, matching a fragment that cannot contain the `icon:`
      that follows. It reported three good items as iconless; see
      `railItemScan.ts`.

      The diagnostics-only entries are the documented exceptions. `fixtures`
      loads the bundled clips and `music` the bundled audio bed: both are
      compiled out of a shipped build, and neither has an icon because neither
      is part of the product's rail. A third one appearing here is a question,
      not a formality.
    */
    const withoutIcon = railItemsWithoutIcon(text)
    expect(withoutIcon).toEqual(['fixtures', 'music'])
  })
})

describe('what is not built yet says so', () => {
  it('marks a row that is not built yet disabled rather than dead', () => {
    // A control that looks live and does nothing is worse than one plainly off.
    const text = screenSource()
    expect(text).toContain('disabledHint')
    expect(text).toMatch(/Text tools are not available yet/)
  })

  it('wires Add audio to a real picker rather than leaving it a placeholder', () => {
    /*
      This used to assert "Audio tools are not available yet", for the same
      reason the Next test below used to assert the opposite of what it now
      does: an honest dead control beats a live one that does nothing. There is
      an audio picker now, so the honest thing changed.

      The two disabled states it keeps are the ones that are still true — a
      picker already open, and a timeline with nothing to add music to.
    */
    const source = screenSource()
    expect(source).toMatch(/onPress=\{audioPicker\.onPress\}/)
    expect(source).toMatch(/Add a clip before adding music/)
    expect(source).not.toMatch(/Audio tools are not available yet/)
  })

  it('wires Next to a real export rather than faking completion', () => {
    /*
      This used to assert the opposite — that Next was present and disabled with
      "Export is not available yet" — because a live button doing nothing is
      worse than an honest dead one. There is an exporter now, so the honest
      thing changed: the button starts one, and the two disabled states it keeps
      are the ones that are still true.
    */
    const source = screenSource()
    expect(source).toMatch(/onPress=\{startExport\}/)
    expect(source).toMatch(/An export is already running/)
    expect(source).toMatch(/Add a clip to export/)
    expect(source).not.toMatch(/Export is not available yet/)
  })
})
