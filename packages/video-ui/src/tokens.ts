/**
 * The editor's semantic surface: what a colour or a label *means*, not what it is.
 *
 * ## Where these values come from, and where they do not
 *
 * The measurement document records geometry in dp and, for appearance, only
 * **roles**: a 2 dp accent surround on a selected clip, the trim length "in the
 * accent colour" against a scrub's "ordinary colour", a "thin white line"
 * playhead, a "light on dark" Done pill, an active rail mode "emphasised by
 * weight". It deliberately records no hex values and no type sizes, because
 * `every icon and colour in Pictor is Pictor's own` — the reference is measured
 * for layout and interaction, never sampled for artwork.
 *
 * So the *structure* here is taken from the reference and the *values* are
 * Pictor's, carried over from the palette the example already shipped. Nothing
 * in this file is a new invented number: the sizes are the ones the components
 * were already using, gathered into one place so they can be reasoned about
 * together instead of drifting apart across nine files.
 *
 * That distinction matters more than it looks. A token set that claimed to be
 * "the reference's typography" would be a fabrication dressed as a measurement,
 * and the next person would treat it as authority.
 *
 * ## Why semantic rather than literal
 *
 * `textSecondary` survives a host retheming the editor; `#c8c8c8` scattered
 * through nine components does not. More practically, the disabled treatment was
 * three different opacities in three files — 0.35, 0.38 and 0.4 — which is not a
 * design decision, it is what happens when the same idea is typed out three
 * times.
 *
 * @experimental
 */

import { resolveTheme, type TimelineTheme } from './components'

/**
 * How strongly a control reads.
 *
 * Opacity rather than a second set of colours: an editor over live video has no
 * fixed backdrop, so a "disabled grey" that works over black fails over a bright
 * frame. Dimming the real colour keeps the relationship at every backdrop.
 *
 * @experimental
 */
export const EMPHASIS = {
  /** Full strength. Primary actions and live values. */
  full: 1,
  /** Present but subordinate — labels beside their control, minor ruler marks. */
  secondary: 0.7,
  /**
   * Off, and visibly so.
   *
   * One value, because it was three (0.35, 0.38, 0.4) across the top bar, the
   * utility rows and the tool rail — close enough to look like a mistake and far
   * enough apart to be one.
   */
  disabled: 0.38,
  /** Minor ruler marks, which must recede without vanishing. */
  faint: 0.3,
} as const

/**
 * Type, gathered from the components that already used it.
 *
 * The reference records label *content* (`5s`, `0:02 / 0:07`) and that the
 * active rail item is emphasised by weight; it records no sizes. These are the
 * sizes Pictor already rendered, named so the relationships are visible: the
 * readout is the largest text in the control stack, rail and card labels share a
 * size, and ruler ticks are the smallest thing that stays legible.
 *
 * @experimental
 */
export const TYPE = {
  /** `0:02 / 0:07`, and the trim length that replaces it. */
  readout: { fontSize: 13 },
  /** Beneath a rail icon, and the hint line in the reorder sheet. */
  label: { fontSize: 11 },
  /** `Add audio`, `Add text`. */
  utility: { fontSize: 13 },
  /** Inside a clip, and on a reorder card. */
  badge: { fontSize: 11 },
  /** Ruler tick labels. The smallest type in the editor. */
  tick: { fontSize: 10 },
  /** The Done pill, and other affirmative actions. */
  action: { fontSize: 15, fontWeight: '600' },
  /** Under a top-bar icon. */
  barAction: { fontSize: 10 },
} as const

/**
 * The wash under text that sits on unpredictable imagery.
 *
 * A constant rather than a theme entry: it is a *legibility* device, not a
 * colour choice, and a host that retints the editor still needs its labels
 * readable over whatever frame happens to be underneath.
 *
 * @experimental
 */
export const SCRIM = 'rgba(0,0,0,0.45)'

/** A resolved, semantic palette. @experimental */
export interface EditorTokens {
  /** Behind everything. */
  background: string
  /** A clip's body, and the fill behind a rail icon. */
  surface: string
  /** A clip's edge when it is not selected. */
  border: string
  /**
   * Selection, the live trim length, and anything currently in force.
   *
   * The reference uses one accent for all three, which is what makes "this is
   * the thing you are editing" readable without a legend.
   */
  accent: string
  /** The playhead. Measured as a thin white line. */
  playhead: string
  /** Trim handles. */
  handle: string
  /** Values, and anything a person reads rather than glances at. */
  text: string
  /** Labels beside their control. Same colour, less emphasis. */
  textSecondary: string
  /** Off. Applied as emphasis, not as a different colour — see {@link EMPHASIS}. */
  textDisabled: string
  /**
   * A wash under text that sits on unpredictable imagery.
   *
   * White on a poster frame is unreadable often enough that the label needs its
   * own ground, and a scrim is cheaper than a text shadow.
   */
  scrim: string
}

/**
 * Resolve a host's theme into the semantic set.
 *
 * Built on `resolveTheme` rather than beside it, so the existing
 * `TimelineTheme` stays the single thing a host overrides and no component ends
 * up reading two palettes that can disagree.
 *
 * @experimental
 */
export function editorTokens(theme?: TimelineTheme): EditorTokens {
  const base = resolveTheme(theme)
  return {
    background: base.background,
    surface: base.clip,
    border: base.clipBorder,
    accent: base.clipSelected,
    playhead: base.playhead,
    handle: base.handle,
    text: base.text,
    textSecondary: base.text,
    textDisabled: base.text,
    scrim: SCRIM,
  }
}
