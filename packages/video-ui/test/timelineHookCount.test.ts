import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The timeline's animated cost, pinned to the clip count it does not depend on.
 *
 * A hundred clips used to mean a hundred animated styles, and the editor died
 * at that count. The arithmetic says it never needed them: a trim moves the
 * dragged clip's width, its filmstrip and its badge, its two handles, and every
 * clip after it *by one shared amount* — `timelineGeometryReference.test.ts`
 * freezes exactly that, and it is the reason one transform can carry all the
 * followers.
 *
 * These are source tests rather than render tests because the property is
 * structural: it is about which components may contain a hook at all, and a
 * render test would only ever prove it for the clip count it happened to use.
 */

const source = readFileSync(
  join(__dirname, '..', 'src', 'VideoCenteredTimeline.tsx'),
  'utf8',
)

/**
 * Code with the prose taken out.
 *
 * The first version of these tests matched `trim` inside a doc comment that
 * merely *described* the follower shift, and failed a component that does not
 * touch it. A test about what the code does must not read what the code says.
 */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ')
}

/** The body of a top-level function declaration, by name, without its prose. */
function body(name: string): string {
  const start = source.indexOf(`function ${name}(`)
  expect(start, `${name} should exist`).toBeGreaterThan(-1)
  const rest = source.slice(start + 1)
  const next = rest.search(/\n(\/\*\*\n| \* |function |const [A-Z])/)
  return code(next < 0 ? source.slice(start) : source.slice(start, start + 1 + next))
}

const HOOKS = /use(AnimatedStyle|AnimatedProps|AnimatedReaction|DerivedValue|FrameCallback)\s*\(/g

describe('the timeline costs the same at two clips and at five hundred', () => {
  it('gives the unselected clip no animated hook of any kind', () => {
    /*
      The whole refactor, as one assertion. `StaticClip` is what a hundred
      unselected clips mount, so a hook here is a hook per clip — and a mapper
      per clip is what the 100-clip failure was.
    */
    expect(body('StaticClip').match(HOOKS)).toBeNull()
  })

  it('reaches for no shared value from the unselected clip', () => {
    // Not merely "no hook": reading `trim.value` outside a worklet would be a
    // different way to pay per clip.
    expect(body('StaticClip')).not.toContain('trim')
  })

  it('moves every follower with one transform, not one each', () => {
    const group = body('FollowerGroup')
    expect(group.match(HOOKS)).toHaveLength(1)
    // Asked at the first follower's index, because `trimShift` gives the same
    // answer for all of them — that is what makes one transform correct rather
    // than only cheap.
    expect(group).toContain('trimShift(trim.value, index + 1)')
  })

  it('keeps the selected clip to its three, and the handles to one each', () => {
    expect(body('ActiveClip').match(HOOKS)).toHaveLength(3)
    expect(body('AnimatedHandle').match(HOOKS)).toHaveLength(1)
  })

  it('asks trimShift at both the dragged index and the first follower', () => {
    /*
      Not a duplicate. A start drag moves the dragged clip and leaves the
      followers alone; an end drag pins the dragged clip and moves the
      followers. `trimShift` encodes both, and exactly one of the two answers is
      non-zero for any given drag — so the group cannot serve the active clip
      and the active clip cannot serve the group.

      Asserted because the first version of this refactor deleted the active
      clip's transform, believing the dragged clip never moves. It does, on a
      start drag, and the frozen `s+20` reference said so by 17168 pixels.
    */
    const active = body('ActiveClip')
    const bodyStyle = active.slice(active.indexOf('const bodyStyle'))
    expect(bodyStyle).toContain('trimShift(trim.value, index)')
    expect(body('FollowerGroup')).toContain('trimShift(trim.value, index + 1)')
  })

  it('mounts exactly one ActiveClip, chosen by selection rather than by drag', () => {
    /*
      Pre-mounted on purpose. Swapping a static clip for an animated one at
      touch-down would mount three hooks and a filmstrip in the frame the finger
      lands, which is the most expensive moment to spend anything.
    */
    expect(source).toContain('const selectedIndex = placements.findIndex')
    expect(source).toContain('d.index === selectedIndex')
    expect(source.match(/<ActiveClip\b/g)).toHaveLength(1)
    expect(source.match(/<FollowerGroup\b/g)).toHaveLength(1)
  })

  it('accounts for every animated hook in the file', () => {
    /*
      Eight per timeline, none of them per clip:

      | where | count |
      | the window publisher, in the timeline itself | 1 |
      | the track's translation | 1 |
      | the follower group | 1 |
      | the active clip: width, filmstrip, badge | 3 |
      | the handle, one site mounted twice | 1 site, 2 live |

      Seven sites in the source, eight hooks alive at once — the handle is one
      component rendered for each edge. The distinction is worth keeping: the
      source count is what this test can police, and the live count is what the
      device pays.

      The research note counted seven live because it was about the trim
      animation; the window publisher is the filmstrip-windowing reaction and is
      equally O(1), so it is counted here rather than left as a discrepancy.

      What matters is not the number but that nothing is missing from the list:
      a hook introduced anywhere else in this file fails here, and a hook in a
      per-clip component is a mapper per clip.
    */
    const sites =
      1 +
      (body('Track').match(HOOKS) ?? []).length +
      (body('FollowerGroup').match(HOOKS) ?? []).length +
      (body('ActiveClip').match(HOOKS) ?? []).length +
      (body('AnimatedHandle').match(HOOKS) ?? []).length
    expect(sites).toBe(7)
    expect([...code(source).matchAll(HOOKS)]).toHaveLength(sites)
    // Live at once: the handle site is mounted for both edges.
    const HANDLES_PER_CLIP = 2
    expect(sites - 1 + HANDLES_PER_CLIP).toBe(8)
  })
})
