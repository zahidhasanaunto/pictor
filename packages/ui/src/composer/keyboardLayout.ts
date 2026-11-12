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
  /**
   * Distance from the top of the screen to place the Cancel/Done bar.
   *
   * The composer cannot work this out for itself: reading the safe area needs
   * `react-native-safe-area-context`, and this package takes no dependency the
   * host has not already chosen. So the host supplies it, and a host that does
   * not gets 0 — which is what every release before this one drew.
   */
  top: number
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
  safeAreaTop = 0,
): ComposerInsets {
  const height = Number.isFinite(frame.height) ? Math.max(0, frame.height) : 0
  const visible = height > 0
  const raw = frame.duration
  const duration =
    raw === undefined || !Number.isFinite(raw) || raw <= 0
      ? FALLBACK_DURATION
      : Math.min(MAX_DURATION, raw)
  return {
    // The keyboard never covers the top, so this one is the safe area and
    // nothing else.
    top: Number.isFinite(safeAreaTop) ? Math.max(0, safeAreaTop) : 0,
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

export interface Box {
  width: number
  height: number
}

export interface CanvasRect {
  /** Size of the fitted canvas inside the container. */
  width: number
  height: number
  /** Offset of the canvas inside the container, which centres it. */
  left: number
  top: number
}

/**
 * Where the canvas sits inside a container, fitted to the document's aspect.
 *
 * The composer needs this to lay its input over the text it is editing, and it
 * cannot ask the canvas: `useCanvasMetrics` is provided by `EditorCanvas` to
 * its own children, and the composer is a sibling of the canvas, not a child.
 * Reading it there returns `null` — which, when used as a width, silently
 * produced a zero-width input that swallowed every keystroke.
 *
 * So the fit is recomputed here from the same rule `EditorCanvas` uses:
 * contain, then centre.
 */
export function fitCanvasRect(container: Box, document: Box): CanvasRect {
  if (container.width <= 0 || container.height <= 0 || document.width <= 0 || document.height <= 0) {
    return { width: 0, height: 0, left: 0, top: 0 }
  }
  const scale = Math.min(container.width / document.width, container.height / document.height)
  const width = document.width * scale
  const height = document.height * scale
  return {
    width,
    height,
    left: (container.width - width) / 2,
    top: (container.height - height) / 2,
  }
}

export interface InputBoxRequest {
  /** The composer's own bounds. */
  container: Box
  /** Document size, for the canvas fit. */
  document: Box
  /** Font size as a fraction of document width, as the layer stores it. */
  fontSize: number
  /** Line height as a multiple of the font size. */
  lineHeight: number
  /** The layer's normalized vertical centre. */
  centerY: number
  /** The drawn text box in document pixels, once the renderer has measured it. */
  measured?: Box | null
  /** Lines in the value — the estimate used until a measurement arrives. */
  lines: number
  /**
   * The canvas rectangle, when the host already knows it.
   *
   * A host that draws a *cover* canvas (a story filling the screen, with the
   * sides clipped) cannot use a contain fit here: the glyphs would sit one
   * inset below the caret. Such a host passes the rectangle it draws into.
   * Omitted means contain, which is what the bare editor does.
   */
  canvas?: CanvasRect
}

export interface InputBox extends CanvasRect {
  fontSize: number
  lineHeight: number
}

/**
 * Where to put the invisible `TextInput` that carries the caret.
 *
 * The box has to be **the size of the text**, not the size of the canvas. A
 * full-height input only looked right on Android, where `textAlignVertical`
 * pushed its content to the middle; that property does not exist on iOS, so
 * there the caret sat at the top of the screen while the glyphs it belonged to
 * were halfway down. Sizing the box to the text puts the first line at the top
 * of the box on every platform, and the box itself where the glyphs are.
 *
 * The renderer's measurement is preferred because it is the box that actually
 * draws. Before the first measurement arrives — the frame a layer is created —
 * the line count is the estimate, which is exact until a line wraps.
 */
export function composerInputBox(request: InputBoxRequest): InputBox {
  const provided = request.canvas
  const canvas =
    provided && provided.width > 0 && provided.height > 0
      ? provided
      : fitCanvasRect(request.container, request.document)
  const fontSize = Math.max(1, request.fontSize * canvas.width)
  const lineHeight = Math.max(1, fontSize * request.lineHeight)

  const scale = request.document.width > 0 ? canvas.width / request.document.width : 0
  const measuredHeight =
    request.measured && request.measured.height > 0 ? request.measured.height * scale : 0
  const estimated = lineHeight * Math.max(1, request.lines)
  // At least one line, never taller than the canvas: a box that overflows the
  // screen puts the caret off it again, which is the bug this replaced.
  const height = Math.min(
    Math.max(lineHeight, measuredHeight > 0 ? measuredHeight : estimated),
    Math.max(lineHeight, canvas.height),
  )

  const centre = canvas.top + request.centerY * canvas.height
  // Keep the box on screen even for a layer dragged to an edge — the caret has
  // to be reachable, and a few points of drift beats an unreachable caret.
  const top = Math.min(
    Math.max(0, centre - height / 2),
    Math.max(0, request.container.height - height),
  )

  return {
    left: canvas.left,
    width: Math.max(1, canvas.width),
    top,
    height: Math.max(1, height),
    fontSize,
    lineHeight,
  }
}

/** A line rectangle as React Native's `onTextLayout` reports it, in dp. */
export interface CaretLine {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Whether two layout reports describe the same caret line.
 *
 * `onTextLayout` can fire again after the state update it causes. The composer
 * uses this to return the previous object for an unchanged line, so React can
 * bail out instead of re-rendering from inside its own layout pass.
 */
export function sameCaretLine(previous: CaretLine | null, next: CaretLine | null): boolean {
  return (
    previous === next ||
    (previous !== null &&
      next !== null &&
      previous.x === next.x &&
      previous.y === next.y &&
      previous.width === next.width &&
      previous.height === next.height)
  )
}

export interface CaretRect {
  left: number
  top: number
  width: number
  height: number
}

/** Width of the drawn caret, in dp. Two points reads at phone density. */
export const CARET_WIDTH = 2

/**
 * Opacity of the native input's glyphs.
 *
 * Android's IME paints composing text black even when the input's colour is
 * transparent, so the whole input is hidden there and only the Skia layer is
 * visible. Other platforms keep the native input's own glyphs aligned under the
 * Skia layer; there is no composing ghost to hide.
 */
export function composerInputOpacity(platform: string): number {
  return platform === 'android' ? 0 : 1
}

/**
 * Place the visible caret at the end of a measured line.
 *
 * The native input is fully hidden on Android because its IME paints composing
 * glyphs black even when its text colour is transparent. Hiding it also hides
 * the native caret, so the composer draws one over the same glyphs. A hidden
 * `Text` containing the text before the selection is laid out with the input's
 * own width and style; the last line's end is where the caret belongs.
 *
 * Returns null until a line has been measured, rather than guessing a position
 * and then jumping when the measurement arrives.
 */
export function composerCaretBox(box: InputBox, line: CaretLine | null): CaretRect | null {
  if (
    !line ||
    !Number.isFinite(line.x) ||
    !Number.isFinite(line.y) ||
    !Number.isFinite(line.width) ||
    !Number.isFinite(line.height)
  ) {
    return null
  }
  const height = Math.max(1, line.height || box.lineHeight)
  return {
    left: box.left + line.x + line.width - CARET_WIDTH / 2,
    top: box.top + line.y,
    width: CARET_WIDTH,
    height,
  }
}
