import { describe, expect, it } from 'vitest'
import {
  clipAt,
  deserializeVideo,
  durationPolicyOf,
  isJsonValue,
  isValidProject,
  projectDuration,
  reduceVideo,
  sequenceDuration,
  serializeVideo,
  validateProject,
  VIDEO_MIGRATIONS,
  VIDEO_SCHEMA_VERSION,
  VideoSerializeError,
  type VideoClip,
  type VideoCommand,
  type VideoMigration,
  type VideoProject,
} from '../src'
import { audio, clip, overlay, photo, project, SEC } from './helpers'

/**
 * Video M1 hardening.
 *
 * Five contract gaps found in review, each pinned here before it was fixed.
 * The theme running through them: the reducer promised "valid in, valid out or
 * the same reference" and the serializer promised "plain JSON by construction",
 * and neither promise was actually enforced anywhere — they were properties the
 * code happened to have on the paths that had been tried.
 */

const base = (): VideoProject =>
  project({ clips: [clip('a', 6), clip('b', 4)], overlays: [overlay('t', 2 * SEC, 3 * SEC)], audio: [audio('m', 0, 12)] })

/** Every command below must leave a valid project or change nothing at all. */
function expectNoOpOrValid(before: VideoProject, command: VideoCommand): VideoProject {
  const after = reduceVideo(before, command)
  if (after !== before) {
    expect(
      validateProject(after),
      `${command.type} produced an invalid project instead of a no-op`,
    ).toEqual([])
  }
  return after
}

// ── Finding 1 — the reducer could build invalid projects ────────────────────

describe('finding 1 — a successful command always leaves a valid project', () => {
  it('refuses an overlay patch with a zero or negative duration', () => {
    const before = base()
    for (const duration of [0, -1 * SEC]) {
      const after = expectNoOpOrValid(before, { type: 'overlay/patch', id: 't', patch: { duration } })
      expect(after).toBe(before)
    }
  })

  it('refuses an out-of-range opacity on any patch', () => {
    const before = base()
    expect(expectNoOpOrValid(before, { type: 'overlay/patch', id: 't', patch: { opacity: 2 } })).toBe(before)
    expect(expectNoOpOrValid(before, { type: 'clip/patch', id: 'a', patch: { opacity: -0.5 } })).toBe(before)
  })

  it('refuses invalid audio gain and times', () => {
    const before = base()
    expect(expectNoOpOrValid(before, { type: 'audio/patch', id: 'm', patch: { gain: 4 } })).toBe(before)
    expect(expectNoOpOrValid(before, { type: 'audio/patch', id: 'm', patch: { start: -1 } })).toBe(before)
    expect(
      expectNoOpOrValid(before, { type: 'audio/patch', id: 'm', patch: { sourceIn: 5 * SEC, sourceOut: 1 * SEC } }),
    ).toBe(before)
  })

  it('refuses a project patch with zero fps or a degenerate size', () => {
    const before = base()
    expect(expectNoOpOrValid(before, { type: 'project/patch', patch: { fps: 0 } })).toBe(before)
    expect(expectNoOpOrValid(before, { type: 'project/patch', patch: { size: { width: 0, height: 100 } } })).toBe(before)
    expect(
      expectNoOpOrValid(before, { type: 'project/patch', patch: { background: { kind: 'color', color: 'wat' } } }),
    ).toBe(before)
  })

  it('refuses an add that would duplicate an id', () => {
    const before = base()
    // Ids address items across the whole project, so a duplicate does not make
    // a second item — it makes the first one unreachable.
    expect(expectNoOpOrValid(before, { type: 'clip/add', clip: clip('b', 3) })).toBe(before)
    expect(expectNoOpOrValid(before, { type: 'overlay/add', overlay: overlay('a', 0, SEC) })).toBe(before)
    expect(expectNoOpOrValid(before, { type: 'audio/add', item: audio('t', 0, 2) })).toBe(before)
  })

  it('refuses an add of a malformed item', () => {
    const before = base()
    const broken = { ...clip('c', 5), speed: 0 } as VideoClip
    expect(expectNoOpOrValid(before, { type: 'clip/add', clip: broken })).toBe(before)
    expect(expectNoOpOrValid(before, { type: 'clip/add', clip: undefined as unknown as VideoClip })).toBe(before)
  })

  it('refuses a replacement whose source is shorter than the clip minimum', () => {
    // The original bug: a clip trimmed to 5s..8s, replaced by a 2s source, had
    // both edges clamped to 2s — a zero-duration clip that nothing can render.
    const before = project({ clips: [clip('a', 10, { sourceIn: 5 * SEC, sourceOut: 8 * SEC })] })
    const after = expectNoOpOrValid(before, {
      type: 'clip/replace',
      id: 'a',
      source: 'file:///short.mp4',
      metadata: { duration: 500 },
    })
    expect(after).toBe(before)
  })

  it('re-clamps a replacement that is shorter but still usable', () => {
    const before = project({ clips: [clip('a', 10, { sourceIn: 5 * SEC, sourceOut: 8 * SEC })] })
    const after = reduceVideo(before, {
      type: 'clip/replace',
      id: 'a',
      source: 'file:///short.mp4',
      metadata: { duration: 2 * SEC },
    })
    expect(after).not.toBe(before)
    expect(isValidProject(after)).toBe(true)
    const next = after.clips[0]!
    expect(next.sourceOut).toBe(2 * SEC)
    expect(next.sourceOut - next.sourceIn).toBeGreaterThanOrEqual(1_000)
  })

  it('holds for a sweep of hostile patches across every family', () => {
    const before = base()
    const hostile: VideoCommand[] = [
      { type: 'clip/patch', id: 'a', patch: { speed: -1 } },
      { type: 'clip/patch', id: 'a', patch: { sourceIn: Number.NaN } },
      { type: 'clip/patch', id: 'a', patch: { transform: { x: 0.5, y: 0.5, scale: 0, rotation: 0 } } },
      { type: 'clip/patch', id: 'a', patch: { transform: undefined as never } },
      { type: 'overlay/patch', id: 't', patch: { start: -5 } },
      { type: 'overlay/patch', id: 't', patch: { duration: 1.5 } },
      { type: 'overlay/patch', id: 't', patch: { opacity: Number.NaN } },
      { type: 'audio/patch', id: 'm', patch: { gain: -0.1 } },
      { type: 'audio/patch', id: 'm', patch: { fadeIn: -1 } },
      { type: 'project/patch', patch: { fps: Number.POSITIVE_INFINITY } },
      { type: 'project/patch', patch: { size: { width: 100, height: -100 } } },
    ]
    for (const command of hostile) expectNoOpOrValid(before, command)
  })
})

// ── Finding 2 — the persisted JSON boundary ────────────────────────────────

describe('finding 2 — persisted fields are JSON, and it is enforced', () => {
  it('recognises what can and cannot be persisted', () => {
    expect(isJsonValue({ uri: 'file:///a.mp4', tracks: [1, 2], ok: true, none: null })).toBe(true)
    expect(isJsonValue(() => 1)).toBe(false)
    expect(isJsonValue(undefined)).toBe(false)
    expect(isJsonValue(Number.NaN)).toBe(false)
    expect(isJsonValue(new Date())).toBe(false)
    expect(isJsonValue(new Map())).toBe(false)
  })

  it('recognises a BigInt, which JSON.stringify throws on', () => {
    expect(isJsonValue(1n)).toBe(false)
  })

  it('terminates on a cyclic value rather than recursing forever', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    expect(isJsonValue(cyclic)).toBe(false)
  })

  it('rejects a project whose media source is a platform handle', () => {
    // A native handle cannot round-trip. The contract is a serializable
    // *descriptor*; the host keeps its handles in a side table keyed by it.
    const handle = { nativeRef: () => 0 }
    const p = project({ clips: [{ ...clip('a', 4), source: handle as never }] })
    expect(validateProject(p).map((i) => i.path)).toContain('clips[0].source')
  })

  it('rejects overlay data and meta that cannot be persisted', () => {
    const withFn = project({ overlays: [{ ...overlay('t', 0, SEC), data: { render: () => null } as never }] })
    expect(validateProject(withFn).map((i) => i.path)).toContain('overlays[0].data')

    const withMap = project({ clips: [clip('a', 4, { meta: { m: new Map() } as never })] })
    expect(validateProject(withMap).map((i) => i.path)).toContain('clips[0].meta')
  })

  it('refuses to serialize a project it cannot round-trip, instead of losing data', () => {
    // JSON.stringify silently drops a function-valued key and throws on BigInt.
    // Both were previously indistinguishable from success.
    const p = project({ clips: [{ ...clip('a', 4), source: { load: () => null } as never }] })
    expect(() => serializeVideo(p)).toThrow(VideoSerializeError)

    const big = project({ clips: [clip('a', 4, { meta: { size: 1n } as never })] })
    expect(() => serializeVideo(big)).toThrow(VideoSerializeError)
  })

  it('still serializes an ordinary project unchanged', () => {
    const p = base()
    expect(JSON.parse(serializeVideo(p))).toEqual(JSON.parse(JSON.stringify(p)))
  })
})

// ── Finding 3 — seeking to the end asked for the exclusive boundary ────────

describe('finding 3 — the final instant resolves to a real frame', () => {
  it('never returns exactly sourceOut, which is past the trim', () => {
    const p = project({ clips: [clip('a', 6)] })
    const end = sequenceDuration(p)
    const at = clipAt(p, end)!
    expect(at.placement.clip.id).toBe('a')
    expect(at.sourceTime).toBeLessThan(at.placement.clip.sourceOut)
  })

  // How far back it steps, and why a nominal frame is the wrong amount, is
  // pinned by the follow-up block below.

  it('leaves every other instant exactly where it was', () => {
    const p = project({ clips: [clip('a', 6), clip('b', 4)] })
    expect(clipAt(p, 0)!.sourceTime).toBe(0)
    expect(clipAt(p, 3 * SEC)!.sourceTime).toBe(3 * SEC)
    // The seam still hands over to the next clip at its first instant.
    const seam = clipAt(p, 6 * SEC)!
    expect(seam.placement.clip.id).toBe('b')
    expect(seam.sourceTime).toBe(0)
  })
})

// ── Finding 4 — same-value patches allocated, so history recorded nothing ──

describe('finding 4 — a patch that changes nothing returns the same reference', () => {
  const same = (command: VideoCommand, p = base()) => expect(reduceVideo(p, command)).toBe(p)

  it('holds for clip, overlay and audio patches', () => {
    const p = base()
    const a = p.clips[0]!
    same({ type: 'clip/patch', id: 'a', patch: { opacity: a.opacity, speed: a.speed } }, p)
    same({ type: 'clip/patch', id: 'a', patch: { transform: { ...a.transform } } }, p)
    same({ type: 'overlay/patch', id: 't', patch: { start: 2 * SEC, duration: 3 * SEC } }, p)
    same({ type: 'audio/patch', id: 'm', patch: { gain: p.audio[0]!.gain } }, p)
  })

  it('holds for a patch carrying a structurally equal opaque payload', () => {
    // `data` and `meta` are opaque, so identity is the wrong test — a host
    // rebuilding the same payload each render would otherwise fill history.
    const p = project({
      overlays: [{ ...overlay('t', 0, SEC), data: { text: 'hi', style: { bold: true } } }],
    })
    same({ type: 'overlay/patch', id: 't', patch: { data: { text: 'hi', style: { bold: true } } } }, p)
  })

  it('holds for a replacement with the same source and metadata', () => {
    const p = project({ clips: [clip('a', 6)] })
    same({ type: 'clip/replace', id: 'a', source: 'file:///a.mp4', metadata: { duration: 6 * SEC, size: { width: 1920, height: 1080 }, fps: 30 } }, p)
  })

  it('holds for an empty project patch', () => {
    same({ type: 'project/patch', patch: {} })
    same({ type: 'project/patch', patch: { fps: 30 } })
  })

  it('still allocates when something genuinely changes', () => {
    const p = base()
    expect(reduceVideo(p, { type: 'overlay/patch', id: 't', patch: { opacity: 0.5 } })).not.toBe(p)
    expect(reduceVideo(p, { type: 'project/patch', patch: { fps: 60 } })).not.toBe(p)
  })
})

// ── Finding 5 — duration policy ────────────────────────────────────────────

describe('finding 5 — the primary sequence is authoritative by default', () => {
  it('does not let longer music create a tail past the last clip', () => {
    const p = project({ clips: [clip('a', 6), clip('b', 4)], audio: [audio('m', 0, 30)] })
    expect(sequenceDuration(p)).toBe(10 * SEC)
    expect(projectDuration(p)).toBe(10 * SEC)
  })

  it('does not let an overlay outlast the sequence either', () => {
    const p = project({ clips: [clip('a', 5)], overlays: [overlay('t', 4 * SEC, 20 * SEC)] })
    expect(projectDuration(p)).toBe(5 * SEC)
  })

  it('defaults to the Reels policy without the field being stored', () => {
    expect(durationPolicyOf(project())).toBe('sequence')
  })

  it('honours an explicit extend policy for outlasting voice-over', () => {
    const p = project({
      durationPolicy: 'extend',
      clips: [clip('a', 5)],
      audio: [audio('m', 0, 30)],
    })
    expect(durationPolicyOf(p)).toBe('extend')
    expect(projectDuration(p)).toBe(30 * SEC)
  })

  it('reports zero for a project with no clips under either policy', () => {
    expect(projectDuration(project({ overlays: [overlay('t', 0, 5 * SEC)] }))).toBe(0)
    expect(projectDuration(project({ durationPolicy: 'extend', overlays: [overlay('t', 0, 5 * SEC)] }))).toBe(5 * SEC)
  })

  it('rejects an unknown policy at the boundary', () => {
    const p = project({ durationPolicy: 'whenever' as never })
    expect(validateProject(p).map((i) => i.path)).toContain('durationPolicy')
  })
})

// ── Expanded validation ────────────────────────────────────────────────────

describe('validation covers what a host can actually get wrong', () => {
  it('catches a transform holding pixels instead of normalized units', () => {
    const p = project({ clips: [clip('a', 4, { transform: { x: 540, y: 960, scale: 1, rotation: 0 } })] })
    expect(validateProject(p).map((i) => i.path)).toContain('clips[0].transform.x')
  })

  it('still allows an item placed partly off-canvas', () => {
    const p = project({ clips: [clip('a', 4, { transform: { x: -0.1, y: 1.2, scale: 1, rotation: 0 } })] })
    expect(isValidProject(p)).toBe(true)
  })

  it('catches nonsense metadata', () => {
    const bad = project({ clips: [{ ...clip('a', 4), metadata: { duration: -1, fps: 0, size: { width: 0, height: 5 } } }] })
    const paths = validateProject(bad).map((i) => i.path)
    expect(paths).toContain('clips[0].metadata.duration')
    expect(paths).toContain('clips[0].metadata.fps')
    expect(paths).toContain('clips[0].metadata.size')
  })

  it('catches audio trimmed past its source and fades that do not fit', () => {
    const p = project({
      audio: [audio('m', 0, 5, { sourceOut: 30 * SEC })],
    })
    expect(validateProject(p).map((i) => i.path)).toContain('audio[0].sourceOut')

    const fades = project({ audio: [audio('m', 0, 5, { fadeIn: 4 * SEC, fadeOut: 4 * SEC })] })
    expect(validateProject(fades).map((i) => i.path)).toContain('audio[0]')
  })

  it('catches a negative fade', () => {
    const p = project({ audio: [audio('m', 0, 5, { fadeIn: -1 })] })
    expect(validateProject(p).map((i) => i.path)).toContain('audio[0].fadeIn')
  })

  it('catches a bad schema version', () => {
    expect(validateProject({ ...project(), schemaVersion: 0 }).map((i) => i.path)).toContain('schemaVersion')
    expect(validateProject({ ...project(), schemaVersion: 1.5 }).map((i) => i.path)).toContain('schemaVersion')
  })

  it('catches a malformed background', () => {
    expect(validateProject({ ...project(), background: { kind: 'color', color: 'red' } as never }).map((i) => i.path)).toContain('background.color')
    expect(validateProject({ ...project(), background: { kind: 'rainbow' } as never }).map((i) => i.path)).toContain('background')
    expect(isValidProject({ ...project(), background: { kind: 'transparent' } })).toBe(true)
  })

  it('catches a sequence that overflows the timeline in aggregate', () => {
    // Each clip is individually legal; together they exceed what the timeline
    // can address, which no per-item check could see.
    const span = 13 * 3600 * SEC // legal alone (under the 24h limit), not in pairs
    const huge = clip('x', 1, { sourceIn: 0, sourceOut: span })
    const p = project({
      clips: [
        { ...huge, id: 'x', metadata: { duration: span } },
        { ...huge, id: 'y', metadata: { duration: span } },
      ],
    })
    expect(validateProject(p).map((i) => i.path)).toContain('clips')
  })

  it('accepts an ordinary project and a photo clip', () => {
    expect(isValidProject(base())).toBe(true)
    expect(isValidProject(project({ clips: [photo('p')] }))).toBe(true)
  })
})

// ── Follow-up review — three contract issues found after the first pass ────

describe('follow-up 1 — required JSON fields are required', () => {
  it('rejects a clip with no source', () => {
    const p = project({ clips: [{ ...clip('a', 4), source: undefined as never }] })
    expect(validateProject(p).map((i) => i.path)).toContain('clips[0].source')
  })

  it('rejects an overlay with no data', () => {
    const p = project({ overlays: [{ ...overlay('t', 0, SEC), data: undefined as never }] })
    expect(validateProject(p).map((i) => i.path)).toContain('overlays[0].data')
  })

  it('rejects an audio item with no source', () => {
    const p = project({ audio: [{ ...audio('m', 0, 4), source: undefined as never }] })
    expect(validateProject(p).map((i) => i.path)).toContain('audio[0].source')
  })

  it('still allows an absent optional meta, and still checks a present one', () => {
    expect(isValidProject(project({ clips: [clip('a', 4)] }))).toBe(true)
    const withMeta = project({ clips: [clip('a', 4, { meta: { take: 2 } })] })
    expect(isValidProject(withMeta)).toBe(true)
    const bad = project({ clips: [clip('a', 4, { meta: { when: new Date() } as never })] })
    expect(validateProject(bad).map((i) => i.path)).toContain('clips[0].meta')
  })

  it('refuses an add command carrying an item with a missing required field', () => {
    const before = base()
    const noSource = { ...clip('c', 5), source: undefined as never }
    expect(expectNoOpOrValid(before, { type: 'clip/add', clip: noSource })).toBe(before)
    const noData = { ...overlay('u', 0, SEC), data: undefined as never }
    expect(expectNoOpOrValid(before, { type: 'overlay/add', overlay: noData })).toBe(before)
  })

  it('refuses to serialize a project with a missing required field', () => {
    const p = project({ clips: [{ ...clip('a', 4), source: undefined as never }] })
    expect(() => serializeVideo(p)).toThrow(VideoSerializeError)
  })

  it('null is a source, and absence is not', () => {
    // `null` round-trips and is a value a host may legitimately mean.
    expect(isValidProject(project({ clips: [{ ...clip('a', 4), source: null }] }))).toBe(true)
  })
})

describe('follow-up 2 — the final instant asks for a time, not a frame index', () => {
  it('asks for the last microsecond inside the window, whatever the frame rate', () => {
    // Subtracting a nominal frame is wrong when the trim does not land on a
    // frame boundary, and wrong again for a variable-rate source. The decoder
    // contract is "nearest decodable frame at or before the request", so the
    // last instant inside the window is both sufficient and exact.
    const p = project({ clips: [clip('a', 6)] })
    const at = clipAt(p, sequenceDuration(p))!
    expect(at.sourceTime).toBe(6 * SEC - 1)
  })

  it('does not skip a real frame when the trim falls between frames', () => {
    // Frames at 0, 33_333 and 66_666 µs; trimmed at 80_000. Stepping back a
    // nominal 30fps frame asks for 46_667 and lands on 33_333, skipping the
    // 66_666 frame that is genuinely inside the window.
    const unaligned = clip('a', 1, { sourceIn: 0, sourceOut: 80_000 })
    const p = project({ clips: [{ ...unaligned, metadata: { duration: SEC, fps: 30 } }] })
    const at = clipAt(p, sequenceDuration(p))!
    expect(at.sourceTime).toBe(79_999)
    expect(at.sourceTime).toBeGreaterThan(66_666)
  })

  it('needs no frame rate at all', () => {
    const noFps = clip('a', 6)
    const p = project({ clips: [{ ...noFps, metadata: { duration: 6 * SEC } }] })
    expect(clipAt(p, sequenceDuration(p))!.sourceTime).toBe(6 * SEC - 1)
  })

  it('never steps back past sourceIn', () => {
    const tiny = clip('a', 10, { sourceIn: 4 * SEC, sourceOut: 4 * SEC + 1 })
    const p = project({ clips: [{ ...tiny, metadata: { duration: 10 * SEC } }] })
    expect(clipAt(p, sequenceDuration(p))!.sourceTime).toBe(4 * SEC)
  })
})

describe('follow-up 3 — the duration-policy change is a schema change', () => {
  it('writes the current schema version', () => {
    expect(VIDEO_SCHEMA_VERSION).toBe(2)
    expect(project().schemaVersion).toBe(2)
  })

  it('migrates a v1 document to the behaviour it was written under', () => {
    // A v1 document had no policy field and was interpreted as "extend".
    // Reading it as "sequence" would silently shorten someone's video.
    const v1 = JSON.stringify({ ...project({ clips: [clip('a', 4)], audio: [audio('m', 0, 30)] }), schemaVersion: 1, durationPolicy: undefined })
    const loaded = deserializeVideo(v1)
    expect(loaded.schemaVersion).toBe(2)
    expect(durationPolicyOf(loaded)).toBe('extend')
    expect(projectDuration(loaded)).toBe(30 * SEC)
  })

  it('leaves a new project on the Reels default', () => {
    const fresh = project({ clips: [clip('a', 4)], audio: [audio('m', 0, 30)] })
    expect(durationPolicyOf(deserializeVideo(serializeVideo(fresh)))).toBe('sequence')
  })

  it('exposes the built-in migrations and runs them without being asked', () => {
    expect(VIDEO_MIGRATIONS.some((m) => m.from === 1 && m.to === 2)).toBe(true)
  })

  it('still runs a host migration alongside the built-in ones', () => {
    const future: VideoMigration[] = [{ from: 2, to: 3, up: (p) => ({ ...p, meta: { seen: true } }) }]
    const v1 = JSON.stringify({ ...project({ clips: [clip('a', 4)] }), schemaVersion: 1 })
    // Target stays at the build's version, so the host step is available but
    // not required; the built-in v1→v2 step must still have run.
    expect(deserializeVideo(v1, future).schemaVersion).toBe(2)
  })

  it('rejects a document left at an older version', () => {
    const stale = { ...project({ clips: [clip('a', 4)] }), schemaVersion: 1 }
    expect(validateProject(stale).map((i) => i.path)).toContain('schemaVersion')
  })
})

describe('follow-up 3b — overflow is checked against the effective duration', () => {
  it('catches audio that pushes an extend project past the timeline limit', () => {
    const span = 20 * 3600 * SEC
    const p = project({
      durationPolicy: 'extend',
      clips: [clip('a', 4)],
      audio: [{ ...audio('m', 0, 1), start: span, sourceIn: 0, sourceOut: span, metadata: { duration: span } }],
    })
    expect(validateProject(p).map((i) => i.path)).toContain('clips')
  })

  it('does not flag the same project under the sequence policy', () => {
    const span = 20 * 3600 * SEC
    const p = project({
      clips: [clip('a', 4)],
      audio: [{ ...audio('m', 0, 1), start: span, sourceIn: 0, sourceOut: span, metadata: { duration: span } }],
    })
    // The picture ends at 4s, so nothing overflows — the sound is simply trimmed.
    expect(validateProject(p).filter((i) => i.path === 'clips')).toEqual([])
  })
})
