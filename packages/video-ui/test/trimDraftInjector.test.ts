import { createVideoClip, type VideoClip } from '@pictor-sdk/video-core'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { clearTrimDraft, injectTrimDraft } from '../src/trimDraftInjector'
import type { TrimVisual, TrimVisualValue } from '../src/trimVisual'

/**
 * Holding an exact draft, so its pixels can be photographed.
 *
 * The committed build has diagnostics off, so every acceptance path here is
 * verified by source rather than by execution — which is the point: a control
 * that could run in a shipped build is the defect this is guarding against.
 */

const clip = (over: Partial<VideoClip> = {}): VideoClip =>
  createVideoClip(
    'video',
    { kind: 'uri', uri: 'file:///a.mp4' },
    { duration: 10_000_000, size: { width: 1080, height: 1920 }, fps: 30 },
    { id: 'a', sourceIn: 1_000_000, sourceOut: 4_000_000, ...over },
  )

const shared = (): TrimVisualValue => {
  let current: TrimVisual = {
    active: false,
    clipId: '',
    index: -1,
    edge: 'start',
    deltaPx: 0,
    durationUs: 0,
    sourceInUs: 0,
  }
  return {
    get value() {
      return current
    },
    set value(next: TrimVisual) {
      current = next
    },
  } as TrimVisualValue
}

describe('the release boundary', () => {
  it('refuses to inject in a build without diagnostics', () => {
    // The committed constant is false, so this is the shipped behaviour.
    const value = shared()
    expect(
      injectTrimDraft(value, { clip: clip(), index: 0, edge: 'start', deltaPx: -10, pxPerSecond: 40 }),
    ).toBe('diagnostics are not enabled in this build')
    expect(value.value.active).toBe(false)
  })

  it('writes nothing at all when clearing in a release build', () => {
    const value = shared()
    const before = value.value
    clearTrimDraft(value)
    expect(value.value).toBe(before)
  })

  it('guards both entry points on the compile-time constant', () => {
    /*
      Read from source, because behaviour cannot distinguish "refused" from
      "never compiled in" — and the claim is about the shipped binary. Both
      functions check before touching anything.
    */
    const code = readFileSync(join(__dirname, '..', 'src', 'trimDraftInjector.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1')
    for (const fn of ['injectTrimDraft', 'clearTrimDraft']) {
      const body = code.slice(code.indexOf(`export function ${fn}`))
      const firstStatement = body
        .slice(body.indexOf('{'))
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l !== '' && l !== '{')[0]
      expect(firstStatement).toMatch(/TIMELINE_DIAGNOSTICS/)
    }
  })

  it('dispatches nothing and touches no store', () => {
    const code = readFileSync(join(__dirname, '..', 'src', 'trimDraftInjector.ts'), 'utf8')
    // It writes one shared value. A project edit here would make the reference
    // describe a state the renderer reached by a different route.
    expect(code).not.toMatch(/dispatch|useVideo|store\./)
    expect([...code.matchAll(/value\.value =/g)]).toHaveLength(2)
  })
})

describe('what it refuses rather than clamps', () => {
  /*
    Every one of these is checked before the constant would matter in a
    diagnostics build, and the refusal strings are the contract the harness
    reports. A clamp would photograph a different draft from the one the
    manifest records, which is the one failure this freeze cannot tolerate.
  */
  const code = readFileSync(join(__dirname, '..', 'src', 'trimDraftInjector.ts'), 'utf8')

  it.each([
    ['an empty clip id', 'the clip id is empty'],
    ['a fractional or negative index', 'the index is not a whole number at or above zero'],
    ['an edge that is neither', 'the edge must be start or end'],
    ['a non-finite delta', 'the delta is not finite'],
    ['a non-positive scale', 'the scale must be a positive number'],
    ['a delta past the tested bounds', 'the delta is outside the tested trim bounds'],
  ])('names %s', (_label, message) => {
    expect(code).toContain(message)
  })

  it('bounds the delta with the model, not with a number of its own', () => {
    // `trimBounds` is what the gesture clamps against, so a delta this accepts
    // is one a finger could have produced.
    expect(code).toMatch(/const bounds = trimBounds\(clip, edge\)/)
    expect(code).toMatch(/point < bounds\.lo \|\| point > bounds\.hi/)
  })
})
