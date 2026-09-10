import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/**
 * Harness flags cannot be committed switched on.
 *
 * ## Why this is a test and not a convention
 *
 * `DIAGNOSTICS` and `TEXT_GATE` were documented as "flipped by hand for a gate
 * and reverted before committing", which is a note asking a person to remember
 * something at the exact moment they are thinking about something else. The
 * failure is quiet in the worst way: the app still works, so nothing prompts a
 * second look, and the shipped example grows a diagnostics overlay that costs
 * four renders a second, a tool rail carrying `·rel` and `·tg`, and two font
 * faces that exist only to fail.
 *
 * A gate run flips them locally and `git status` shows one file. This makes
 * `pnpm verify` — which CI runs — the thing that refuses to let that file be
 * committed while they are on, so the boundary is enforced rather than
 * remembered.
 *
 * Reading the source rather than importing the module is deliberate: the screen
 * pulls in Skia, Reanimated and Gesture Handler, none of which load in Node,
 * and the question here is textual anyway.
 */

const SCREEN = fileURLToPath(new URL('../src/screens/ReelsEditor.tsx', import.meta.url))
const TRACE_STRIP = fileURLToPath(
  new URL('../src/screens/MusicTraceStrip.tsx', import.meta.url),
)

/**
 * The literal a top-level `const NAME = <literal>` is assigned.
 *
 * `export` is optional in the pattern: a flag that other modules read has to be
 * exported, and a guard that only recognised unexported ones would return null
 * for it — which reads as "the flag is gone" and passes the wrong assertion.
 */
function constantValue(source: string, name: string): string | null {
  const match = new RegExp(`^(?:export )?const ${name} = (.+)$`, 'm').exec(source)
  return match ? match[1]!.replace(/\s*$/, '') : null
}

describe('the diagnostics boundary', () => {
  const source = readFileSync(SCREEN, 'utf8')

  it('finds both flags, so a rename cannot silently disable this test', () => {
    // Without this, deleting or renaming a flag would make the assertions below
    // vacuously pass and the guard would be gone with no failure anywhere.
    expect(constantValue(source, 'DIAGNOSTICS')).not.toBeNull()
    expect(constantValue(source, 'TEXT_GATE')).not.toBeNull()
  })

  it('ships with the diagnostics overlay off', () => {
    expect(constantValue(source, 'DIAGNOSTICS')).toBe('false')
  })

  it('finds the music trace flag, and ships with it off', () => {
    /*
      Kept in the repository rather than rebuilt for each run, because two of
      the defects the Music gates found were in the *measurement* — a harness
      reconstructed by hand is a harness that differs from the one whose numbers
      it is being compared against.
    */
    const strip = readFileSync(TRACE_STRIP, 'utf8')
    expect(constantValue(strip, 'MUSIC_TRACE')).not.toBeNull()
    expect(constantValue(strip, 'MUSIC_TRACE')).toBe('false')
  })

  it('finds the music probe flag, and ships with it off', () => {
    // The bisect strip is kept for the same reason the trace strip is: the
    // failure is intermittent, and rebuilding the harness per attempt is how
    // two runs stop being comparable.
    const screen = readFileSync(
      fileURLToPath(new URL('../src/screens/MusicAcceptance.tsx', import.meta.url)),
      'utf8',
    )
    expect(constantValue(screen, 'MUSIC_PROBE')).not.toBeNull()
    expect(constantValue(screen, 'MUSIC_PROBE')).toBe('false')
  })

  it('ships with the text gate faces off', () => {
    /*
      When this fails during a gate run, that is the guard working — the flag is
      meant to be on locally and off in the commit. Flip it back before
      committing; do not weaken this test.
    */
    expect(constantValue(source, 'TEXT_GATE')).toBe('false')
  })

  it('keeps the gate-only rail controls behind the flag', () => {
    // The controls themselves must stay conditional, so that flipping the flag
    // is genuinely sufficient to remove them.
    expect(source).toMatch(/const textGateTools: VideoToolItem\[\] = TEXT_GATE/)
  })
})
