import {
  centeredClipRect,
  centeredScrollPx,
  clipDuration,
  createVideoClip,
  createVideoProject,
  formatMicros,
  layout,
  type ClipPlacement,
  type VideoClip,
  type VideoProject,
} from '@pictor-sdk/video-core'
import { describe, expect, it } from 'vitest'
import { filmstripTranslate, filmstripWidth } from '../src/trimFilmstrip'
import { trimBounds } from '../src/trimSession'
import {
  trimHandleShift,
  trimShift,
  trimWidthDelta,
  type TrimVisual,
} from '../src/trimVisual'

/**
 * The timeline's geometry, frozen before the rendering changes.
 *
 * The per-clip animated styles are being replaced by one grouped transform, and
 * a refactor of the most pixel-sensitive file in the package needs something to
 * be wrong against. This is that reference: every number the presentation layer
 * is allowed to use, for every state the brief names, printed as one table.
 *
 * It is deliberately a **table compared as text** rather than a hundred separate
 * assertions. A diff of this file is the audit — if the refactor changes a
 * number, the change shows up as a line, with its state and its clip, rather
 * than as one failing expectation whose neighbours are unknown.
 *
 * ## What this can and cannot catch
 *
 * It locks the *arithmetic*: placements, shifts, width deltas, handle offsets,
 * filmstrip translation and badge text. Those are the authority, and the
 * refactor must not touch them — the presentation layer is forbidden from
 * reproducing any of it.
 *
 * It cannot catch the component applying a correct number to the wrong view.
 * That is what the device screenshots are for, and they are a separate freeze.
 */

const FPS = 30
const MEDIA_US = 10_000_000

const clip = (id: string, over: Partial<VideoClip> = {}): VideoClip =>
  createVideoClip(
    'video',
    { kind: 'uri', uri: `file:///${id}.mp4` },
    { duration: MEDIA_US, size: { width: 1080, height: 1920 }, fps: FPS },
    { id, sourceIn: 0, sourceOut: 2_000_000, ...over },
  )

/** Five clips: enough for a visible prefix, an active clip and two followers. */
const project = (): VideoProject => ({
  ...createVideoProject(),
  clips: [
    clip('a'),
    clip('b', { sourceIn: 500_000, sourceOut: 3_500_000 }),
    clip('c'),
    clip('d', { sourceIn: 1_000_000, sourceOut: 2_200_000 }),
    clip('e'),
  ],
})

const VIEW = { widthPx: 411, pxPerSecond: 40, scrollPx: 0 }
const view = (pxPerSecond: number, scrollPx: number) => ({
  widthPx: VIEW.widthPx,
  pxPerSecond,
  scrollPx,
})

const idle: TrimVisual = {
  active: false,
  clipId: '',
  index: -1,
  edge: 'start',
  deltaPx: 0,
  durationUs: 0,
  sourceInUs: 0,
}

const dragging = (
  placements: ClipPlacement[],
  index: number,
  edge: 'start' | 'end',
  deltaPx: number,
): TrimVisual => {
  const c = placements[index]!.clip
  /*
    Clamped, because the gesture clamps before it writes.

    `TrimVisual.deltaPx` is documented as "already clamped to the source and
    minimum-length bounds", so an unclamped draft is a state the app never
    renders. The first version of this reference froze `dw=-400` and a zero
    length badge — numbers no finger can produce — which would have made the
    clamp rows worthless as a regression baseline.
  */
  const perPx = 1_000_000 / VIEW.pxPerSecond
  const bounds = trimBounds(c, edge)
  const raw = (edge === 'start' ? c.sourceIn : c.sourceOut) + Math.round(deltaPx * perPx)
  const point = Math.max(bounds.lo, Math.min(bounds.hi, raw))
  const sourceIn = edge === 'start' ? point : c.sourceIn
  const sourceOut = edge === 'end' ? point : c.sourceOut
  const clampedDeltaPx = ((point - (edge === 'start' ? c.sourceIn : c.sourceOut)) / perPx)
  return {
    active: true,
    clipId: c.id,
    index,
    edge,
    deltaPx: clampedDeltaPx,
    durationUs: Math.max(0, sourceOut - sourceIn),
    sourceInUs: sourceIn,
  }
}

/** One state's geometry, as the presentation layer would receive it. */
function describeState(
  label: string,
  p: VideoProject,
  selectedIndex: number | null,
  trim: TrimVisual,
  v: { widthPx: number; pxPerSecond: number; scrollPx: number },
): string {
  const placements = layout(p)
  const lines: string[] = [`── ${label}`]
  placements.forEach((placement, index) => {
    const rect = centeredClipRect(placement, v)
    const shift = trimShift(trim, index)
    const widthDelta = trimWidthDelta(trim, placement.clip.id)
    /*
      Relative to whichever clip is the pivot: the dragged one during a trim,
      the selected one otherwise. Labelling everything "follow" when nothing is
      selected would make the reference read as though a shift were possible
      where none is.
    */
    const pivot = trim.active ? trim.index : (selectedIndex ?? -1)
    const role =
      pivot < 0 ? 'static ' : index === pivot ? 'active ' : index < pivot ? 'prefix ' : 'follow '
    lines.push(
      `  ${role}${placement.clip.id} x=${rect.x.toFixed(1)} w=${rect.width.toFixed(1)}` +
        ` shift=${shift.toFixed(1)} dw=${widthDelta.toFixed(1)}`,
    )
  })
  if (selectedIndex !== null) {
    const active = placements[selectedIndex]!
    for (const edge of ['start', 'end'] as const) {
      lines.push(
        `  handle ${edge} shift=${trimHandleShift(trim, active.clip.id, selectedIndex, edge).toFixed(1)}`,
      )
    }
    // The filmstrip is positioned in *source* time, so its translation is
    // recorded rather than only its rectangle.
    const origin = {
      startUs: active.clip.sourceIn,
      endUs: active.clip.sourceOut,
      speed: active.clip.speed,
      pxPerSecond: v.pxPerSecond,
    }
    lines.push(`  strip width=${filmstripWidth(origin).toFixed(1)}`)
    lines.push(
      `  strip translate=${filmstripTranslate(
        origin,
        trim.active && trim.clipId === active.clip.id ? trim.sourceInUs : active.clip.sourceIn,
      ).toFixed(1)}`,
    )
    // The badge shows the live length during a drag and the committed one
    // otherwise, which is a different number and worth freezing as text.
    lines.push(
      `  badge=${formatMicros(
        trim.active && trim.clipId === active.clip.id ? trim.durationUs : clipDuration(active.clip),
      )}`,
    )
  }
  return lines.join('\n')
}

/** Every state the brief names, for one selection. */
function reference(selectedIndex: number | null): string {
  const p = project()
  const placements = layout(p)
  const at = (us: number) => centeredScrollPx(us, view(VIEW.pxPerSecond, 0))
  const out: string[] = []
  const v = (px = VIEW.pxPerSecond, scroll = 0) => view(px, scroll)

  out.push(describeState('idle', p, null, idle, v()))
  if (selectedIndex === null) return out.join('\n')

  out.push(describeState('selected', p, selectedIndex, idle, v()))
  out.push(describeState('playback offset', p, selectedIndex, idle, v(VIEW.pxPerSecond, at(1_500_000))))
  out.push(describeState('scrub offset', p, selectedIndex, idle, v(VIEW.pxPerSecond, at(4_250_000))))
  out.push(describeState('trim start -40', p, selectedIndex, dragging(placements, selectedIndex, 'start', -40), v()))
  out.push(describeState('trim end +40', p, selectedIndex, dragging(placements, selectedIndex, 'end', 40), v()))
  out.push(describeState('trim end reversal -20', p, selectedIndex, dragging(placements, selectedIndex, 'end', -20), v()))
  // Deliberately past the source and past the minimum: the drafts a clamp
  // produces are what the presentation has to render, not the raw finger.
  out.push(describeState('clamp source', p, selectedIndex, dragging(placements, selectedIndex, 'start', -400), v()))
  out.push(describeState('clamp minimum', p, selectedIndex, dragging(placements, selectedIndex, 'end', -400), v()))
  out.push(describeState('pinch in', p, selectedIndex, idle, v(96)))
  out.push(describeState('pinch out', p, selectedIndex, idle, v(12)))
  return out.join('\n')
}

describe('the geometry reference, frozen before the rendering refactor', () => {
  it.each([
    ['first', 0],
    ['middle', 2],
    ['last', 4],
  ])('is unchanged for a %s-clip selection', (_name, index) => {
    /*
      Written as one table on purpose. A refactor that moves a clip by a pixel
      shows up here as a line naming the state and the clip, which is what makes
      a changed baseline auditable rather than merely failing.
    */
    expect(reference(index)).toMatchSnapshot()
  })

  it('is unchanged with nothing selected', () => {
    expect(reference(null)).toMatchSnapshot()
  })

  it('gives every follower the same shift, which is why one group suffices', () => {
    const p = project()
    const placements = layout(p)
    const trim = dragging(placements, 1, 'end', 40)
    const shifts = placements.map((_, index) => trimShift(trim, index))
    expect(shifts.slice(0, 1)).toEqual([0])
    expect(shifts[1]).toBe(0)
    // Clips 2, 3 and 4 move together, by one number.
    expect(new Set(shifts.slice(2))).toEqual(new Set([40]))
  })

  it('gives every prefix clip no shift at all', () => {
    const p = project()
    const placements = layout(p)
    const trim = dragging(placements, 3, 'start', -40)
    expect(placements.slice(0, 3).map((_, i) => trimShift(trim, i))).toEqual([0, 0, 0])
  })
})
