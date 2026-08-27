/**
 * Keyboard layout maths for the text composer.
 *
 * Split from the component so it can be tested without mounting a keyboard,
 * and kept free of any React Native import so it runs in plain Node.
 *
 * The rule this encodes: **the canvas never moves.** Milestone 2 established
 * that changing canvas metrics mid-interaction moves the ground under the
 * gesture; the same is true of a caret. So the keyboard's height becomes an
 * inset for the composer's *controls*, and nothing else in the editor reacts to
 * it.
 *
 * @experimental
 */

export interface KeyboardFrame {
  /** Height of the keyboard in dp; 0 when hidden or when a hardware keyboard is attached. */
  height: number
  /** Milliseconds the platform will take to move it. Android often reports 0. */
  duration?: number
}

export interface ComposerInsets {
  /** Distance from the bottom of the screen to place the control bar. */
  bottom: number
  /** True while the keyboard occupies screen space. */
  keyboardVisible: boolean
  /** Animation duration to match the platform's own, clamped to something sane. */
  duration: number
}

export const HIDDEN_KEYBOARD: KeyboardFrame = { height: 0 }

/** Longest keyboard animation we will follow; beyond this the UI feels stuck. */
const MAX_DURATION = 400
/** Android frequently reports 0; a short move still reads better than a jump. */
const FALLBACK_DURATION = 180

/**
 * Where the composer's controls sit, given the keyboard and the safe area.
 *
 * When the keyboard is up it already covers the home indicator, so the bottom
 * safe-area inset must *not* be added on top of it — doing so leaves a visible
 * gap between the controls and the keyboard on iOS.
 */
export function composerInsets(
  frame: KeyboardFrame,
  safeAreaBottom = 0,
): ComposerInsets {
  const height = Number.isFinite(frame.height) ? Math.max(0, frame.height) : 0
  const visible = height > 0
  const raw = frame.duration
  const duration =
    raw === undefined || !Number.isFinite(raw) || raw <= 0
      ? FALLBACK_DURATION
      : Math.min(MAX_DURATION, raw)
  return {
    bottom: visible ? height : Math.max(0, safeAreaBottom),
    keyboardVisible: visible,
    duration,
  }
}

/**
 * Whether a keyboard event belongs to the session that is listening.
 *
 * Keyboard events arrive asynchronously and can land after a session has
 * closed — or, worse, after the *next* one has opened. Sessions carry a
 * monotonic token so a late event from an earlier session is ignored rather
 * than resizing the wrong composer.
 */
export function isCurrentSession(eventToken: number, currentToken: number): boolean {
  return eventToken === currentToken
}

/**
 * Space available for the text itself, between the top chrome and the controls.
 *
 * Returns 0 rather than a negative number when the keyboard leaves no room —
 * a caller sizing a view with this must not be handed a negative height.
 */
export function composerContentHeight(
  screenHeight: number,
  insets: ComposerInsets,
  topChrome: number,
  controlsHeight: number,
): number {
  return Math.max(0, screenHeight - topChrome - controlsHeight - insets.bottom)
}
