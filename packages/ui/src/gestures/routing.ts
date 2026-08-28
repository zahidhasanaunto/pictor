/**
 * Which gesture surface owns the canvas.
 *
 * Precedence is decided by the active tool and nothing else, so it is a pure
 * function that can be tested without mounting anything — and so the rule is
 * stated in one place rather than implied by JSX nesting.
 */
export type GestureSurfaceKind = 'media' | 'draw' | 'crop' | 'tilt' | 'text' | 'overlay'

/**
 * Resolve the surface for the active tool.
 *
 * - `text` — the full-screen composer owns the screen, so **no** canvas surface
 *   is mounted at all. Not mounting is the strongest form of "disabled": there
 *   is no recogniser to arbitrate with, so a tap meant for the caret cannot
 *   start a canvas gesture, and a drag begins immediately once composing ends.
 * - `media` — the base photo tool owns the surface, so the photo moves and
 *   overlays are inert.
 * - `draw` — drawing owns the surface, so strokes are never interpreted as
 *   layer drags.
 * - `crop` — the Post crop surface.
 * - `tilt` — placing the selective-focus region, which needs the whole canvas;
 *   overlay hit-testing would steal the drag to whatever sits under the finger.
 * - anything else (including no active tool) — overlay hit-testing, which
 *   excludes the base photo, so dragging text or a sticker cannot move it.
 */
export function resolveGestureSurface(activeTool: string | null | undefined): GestureSurfaceKind {
  switch (activeTool) {
    case 'text':
      return 'text'
    case 'media':
      return 'media'
    case 'draw':
      return 'draw'
    case 'crop':
      return 'crop'
    case 'tilt':
      return 'tilt'
    default:
      return 'overlay'
  }
}
