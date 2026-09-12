import {
  hitTestOverlays,
  resolveVideoScene,
  type OverlayHit,
  type ProjectPoint,
  type SceneOverlay,
  type Size,
  type VideoProject,
} from '@pictor-sdk/video-core'

/**
 * Turning a tap on the preview into an overlay selection.
 *
 * ## Why the scene is resolved again here
 *
 * The compositor resolves a scene per latched frame on the UI runtime, and a
 * tap arrives on the JS runtime with no access to that. Rather than keep a
 * parallel description of where things are, this calls **the same resolver**
 * at the same instant: `resolveVideoScene(project, playheadUs)` is
 * deterministic, so the commands it returns here are the commands that were
 * drawn there. Nothing about placement is decided in this file.
 *
 * ## Why sizes come from the renderer
 *
 * A measured size is the one part of an overlay's box the resolver cannot know
 * — it depends on the font, the text and the layout. The renderer's prepared
 * entry holds it, and it is the same entry `draw` paints from, so the box that
 * was hit is the box that was painted. Reading it from anywhere else would be a
 * second measurement that agrees until a font changes.
 *
 * An overlay with no prepared entry is `pending` or `invalid`: it painted
 * nothing and is therefore not selectable.
 */

/** The preview's on-screen rectangle, in device pixels. */
export interface FittedRect {
  x: number
  y: number
  width: number
  height: number
}

/** What the renderer prepared, as much of it as selection needs. */
export interface PreparedSizes {
  /** The measured project-space box, or `undefined` when nothing was prepared. */
  (overlayId: string): Size | undefined
}

/**
 * A tap in the preview's coordinates, in project units.
 *
 * `null` when the preview has no area, which happens for a frame during layout
 * and would otherwise divide by zero.
 */
export function previewPointToProject(
  point: { x: number; y: number },
  fitted: FittedRect,
  projectSize: Size,
): ProjectPoint | null {
  if (!(fitted.width > 0) || !(fitted.height > 0)) return null
  if (!(projectSize.width > 0) || !(projectSize.height > 0)) return null
  // The canvas draws the whole project into the fitted rect, so the mapping is
  // that one scale and nothing else. Aspect is already reconciled by whoever
  // computed `fitted`.
  return {
    x: ((point.x - fitted.x) / fitted.width) * projectSize.width,
    y: ((point.y - fitted.y) / fitted.height) * projectSize.height,
  }
}

/** The text overlay commands on screen at this instant, in paint order. */
export function textCommandsAt(
  project: VideoProject,
  playheadUs: number,
  kind = 'text',
): SceneOverlay[] {
  const scene = resolveVideoScene(project, playheadUs)
  const out: SceneOverlay[] = []
  for (const command of scene.commands) {
    if (command.op === 'overlay' && command.kind === kind) out.push(command)
  }
  return out
}

/**
 * Which overlay a tap selects, or `null` for a tap on nothing.
 *
 * A `null` result is a deselection, and deselection never touches the project —
 * selection is screen state, not document state, so there is no command to
 * dispatch and no history entry to make.
 */
export function selectionForTap(options: {
  project: VideoProject
  playheadUs: number
  point: { x: number; y: number }
  fitted: FittedRect
  sizeOf: PreparedSizes
  kind?: string
}): OverlayHit | null {
  const kind = options.kind ?? 'text'
  const projectPoint = previewPointToProject(options.point, options.fitted, options.project.size)
  if (!projectPoint) return null
  return hitTestOverlays(
    textCommandsAt(options.project, options.playheadUs, kind),
    options.sizeOf,
    projectPoint,
    { kinds: [kind] },
  )
}

/** An overlay's painted box, as a screen-space axis-aligned rectangle. */
export interface OverlayScreenBox {
  overlayId: string
  z: number
  x: number
  y: number
  width: number
  height: number
}

/**
 * Where each drawable overlay sits on screen.
 *
 * For accessibility nodes and a selection outline — **not** for hit testing.
 * This is the axis-aligned bound of a box that may be rotated, so it is larger
 * than the overlay whenever one is, and using it to decide taps would select a
 * rotated overlay from a corner where nothing is drawn. {@link selectionForTap}
 * inverts the real transform instead.
 */
export function overlayScreenBoxes(
  project: VideoProject,
  playheadUs: number,
  fitted: FittedRect,
  sizeOf: PreparedSizes,
  kind = 'text',
): OverlayScreenBox[] {
  const projectSize = project.size
  if (!(projectSize.width > 0) || !(projectSize.height > 0)) return []
  const sx = fitted.width / projectSize.width
  const sy = fitted.height / projectSize.height

  const boxes: OverlayScreenBox[] = []
  for (const command of textCommandsAt(project, playheadUs, kind)) {
    const size = sizeOf(command.overlayId)
    if (!size || !(size.width > 0) || !(size.height > 0)) continue
    if (!(command.opacity > 0)) continue

    const [a, b, c, d, tx, ty] = command.matrix
    const hw = size.width / 2
    const hh = size.height / 2
    // The four corners of the centred box, through the same 2×2 the compositor
    // concatenates, then the same offset it translates by.
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const [ux, uy] of [
      [-hw, -hh],
      [hw, -hh],
      [hw, hh],
      [-hw, hh],
    ] as const) {
      const px = a * ux + c * uy + tx
      const py = b * ux + d * uy + ty
      if (px < minX) minX = px
      if (px > maxX) maxX = px
      if (py < minY) minY = py
      if (py > maxY) maxY = py
    }

    boxes.push({
      overlayId: command.overlayId,
      z: command.z,
      x: fitted.x + minX * sx,
      y: fitted.y + minY * sy,
      width: (maxX - minX) * sx,
      height: (maxY - minY) * sy,
    })
  }
  return boxes
}

/** A label a person can act on, from the overlay's own text. */
export function overlayLabel(project: VideoProject, overlayId: string): string {
  const overlay = project.overlays.find((o) => o.id === overlayId)
  const data = overlay?.data as { spans?: Array<{ text?: string }> } | undefined
  const text = data?.spans?.map((s) => s?.text ?? '').join('') ?? ''
  const trimmed = text.trim()
  // The id is not a label. It is in the node's testID for the harness, and a
  // person hears the words they typed.
  if (trimmed.length === 0) return 'Text overlay'
  return `Text: ${trimmed.length > 40 ? `${trimmed.slice(0, 40)}…` : trimmed}`
}
