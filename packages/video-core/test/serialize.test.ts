import { describe, expect, it } from 'vitest'
import {
  deserializeVideo,
  isValidProject,
  runVideoMigrations,
  serializeVideo,
  validateProject,
  VideoDeserializeError,
  VIDEO_SCHEMA_VERSION,
  type VideoMigration,
  type VideoProject,
} from '../src'
import { audio, clip, overlay, project, SEC } from './helpers'

const full = () =>
  project({
    clips: [clip('a', 4), clip('b', 6, { speed: 2 })],
    overlays: [overlay('o', 1 * SEC, 2 * SEC)],
    audio: [audio('m', 0, 30)],
  })

describe('round trips', () => {
  it('returns a deeply equal project', () => {
    const before = full()
    expect(deserializeVideo(serializeVideo(before))).toEqual(before)
  })

  it('survives repeated round trips unchanged', () => {
    // Stability, not just correctness once: a project reopened and resaved many
    // times must not drift.
    let current = full()
    for (let i = 0; i < 5; i++) current = deserializeVideo(serializeVideo(current))
    expect(current).toEqual(full())
  })

  it('keeps every time as an integer', () => {
    const restored = deserializeVideo(serializeVideo(full()))
    const times = [
      ...restored.clips.flatMap((c) => [c.sourceIn, c.sourceOut]),
      ...restored.overlays.flatMap((o) => [o.start, o.duration]),
      ...restored.audio.flatMap((a) => [a.start, a.sourceIn, a.sourceOut]),
    ]
    for (const t of times) expect(Number.isInteger(t)).toBe(true)
  })

  it('preserves an unknown overlay type and its payload untouched', () => {
    // The open arm of the type union: a project made with a plugin still loads
    // in a host without it.
    const withPlugin = project({
      clips: [clip('a', 4)],
      overlays: [overlay('o', 0, SEC, { type: 'acme.poll' as never, data: { q: 'ship it?' } } as never)],
    })
    const restored = deserializeVideo(serializeVideo(withPlugin))
    expect(restored.overlays[0]).toEqual(withPlugin.overlays[0])
  })
})

describe('refusing what it cannot vouch for', () => {
  it('rejects non-JSON', () => {
    expect(() => deserializeVideo('{nope')).toThrow(VideoDeserializeError)
  })

  it('rejects a non-object', () => {
    expect(() => deserializeVideo('42')).toThrow(VideoDeserializeError)
    expect(() => deserializeVideo('null')).toThrow(VideoDeserializeError)
  })

  it('rejects a project from a newer build', () => {
    const future = JSON.stringify({ ...full(), schemaVersion: VIDEO_SCHEMA_VERSION + 1 })
    expect(() => deserializeVideo(future)).toThrow(/newer than this build/)
  })

  it('rejects an invalid project, listing every reason', () => {
    // Failing at the boundary beats failing halfway through an export.
    const broken = JSON.stringify({
      ...full(),
      clips: [{ ...clip('a', 4), sourceOut: 1.5, speed: 0 }],
    })
    expect(() => deserializeVideo(broken)).toThrow(/integer number of microseconds/)
    expect(() => deserializeVideo(broken)).toThrow(/positive number/)
  })

  it('rejects a version it has no migration for', () => {
    const old = JSON.stringify({ ...full(), schemaVersion: 0 })
    expect(() => deserializeVideo(old)).toThrow(/no migration from schema version 0/)
  })
})

describe('migrations', () => {
  const bump: VideoMigration = {
    from: 0,
    to: 1,
    up: (p) => ({ ...p, fps: p.fps ?? 30 }),
  }

  it('run forward until the project is current', () => {
    const old = JSON.stringify({ ...full(), fps: undefined, schemaVersion: 0 })
    const restored = deserializeVideo(old, [bump])
    expect(restored.schemaVersion).toBe(VIDEO_SCHEMA_VERSION)
    expect(restored.fps).toBe(30)
  })

  it('leave a current project alone', () => {
    const current = full()
    expect(runVideoMigrations(current, [bump])).toBe(current)
  })

  it('refuse to loop forever on a migration that does not advance', () => {
    const stuck: VideoMigration = { from: 0, to: 0, up: (p) => p }
    expect(() => runVideoMigrations({ schemaVersion: 0 }, [stuck])).toThrow(/did not converge/)
  })
})

describe('validation', () => {
  it('passes a well-formed project', () => {
    expect(validateProject(full())).toEqual([])
    expect(isValidProject(full())).toBe(true)
  })

  it('names a fractional time as the invariant it violates', () => {
    const bad = { ...full(), overlays: [{ ...overlay('o', 0, SEC), start: 1.5 }] } as VideoProject
    expect(validateProject(bad)).toContainEqual({
      path: 'overlays[0].start',
      message: 'must be an integer number of microseconds',
    })
  })

  it('catches a clip trimmed past the end of its source', () => {
    const bad = { ...full(), clips: [clip('a', 4, { sourceOut: 99 * SEC })] } as VideoProject
    expect(validateProject(bad).some((i) => /past the end/.test(i.message))).toBe(true)
  })

  it('catches duplicate ids across different lists', () => {
    // Every command addresses items by id alone, so uniqueness has to hold
    // across the whole project rather than within each list.
    const bad = {
      ...full(),
      clips: [clip('same', 4)],
      overlays: [overlay('same', 0, SEC)],
    } as VideoProject
    expect(validateProject(bad).some((i) => /duplicate id/.test(i.message))).toBe(true)
  })

  it('catches a canvas or frame rate that cannot be rendered', () => {
    const bad = { ...full(), size: { width: 0, height: 100 }, fps: 0 } as VideoProject
    const paths = validateProject(bad).map((i) => i.path)
    expect(paths).toContain('size')
    expect(paths).toContain('fps')
  })

  it('survives a completely malformed input without throwing', () => {
    expect(() => validateProject(null as never)).not.toThrow()
    expect(validateProject(null as never)).toHaveLength(1)
    expect(() => validateProject({ id: 'x' } as never)).not.toThrow()
  })
})
