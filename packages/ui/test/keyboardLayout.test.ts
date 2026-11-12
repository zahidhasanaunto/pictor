import { describe, expect, it } from 'vitest'
import {
  CARET_WIDTH,
  HIDDEN_KEYBOARD,
  composerCaretBox,
  sameCaretLine,
  composerInputOpacity,
  composerContentHeight,
  composerInputBox,
  composerInsets,
  fitCanvasRect,
  isCurrentSession,
} from '../src/composer/keyboardLayout'

describe('composerInsets', () => {
  it('lifts the controls by the keyboard height', () => {
    const insets = composerInsets({ height: 320, duration: 250 })
    expect(insets.bottom).toBe(320)
    expect(insets.keyboardVisible).toBe(true)
    expect(insets.duration).toBe(250)
  })

  it('falls back to the safe area when the keyboard is hidden', () => {
    const insets = composerInsets(HIDDEN_KEYBOARD, 34)
    expect(insets.bottom).toBe(34)
    expect(insets.keyboardVisible).toBe(false)
  })

  it('does not stack the safe area on top of the keyboard', () => {
    // the keyboard already covers the home indicator; adding both leaves a gap
    expect(composerInsets({ height: 320 }, 34).bottom).toBe(320)
  })

  it('carries the safe-area top, which no keyboard ever covers', () => {
    expect(composerInsets({ height: 320 }, 34, 59).top).toBe(59)
    expect(composerInsets(HIDDEN_KEYBOARD, 34, 59).top).toBe(59)
  })

  it('defaults the top to zero, which is what every earlier release drew', () => {
    expect(composerInsets({ height: 320 }).top).toBe(0)
  })

  it('treats a hardware keyboard (height 0) as hidden', () => {
    const insets = composerInsets({ height: 0, duration: 250 }, 0)
    expect(insets.keyboardVisible).toBe(false)
    expect(insets.bottom).toBe(0)
  })

  it('supplies a duration when the platform reports none', () => {
    // Android commonly reports 0
    expect(composerInsets({ height: 300, duration: 0 }).duration).toBeGreaterThan(0)
    expect(composerInsets({ height: 300 }).duration).toBeGreaterThan(0)
  })

  it('clamps an absurd duration', () => {
    expect(composerInsets({ height: 300, duration: 100000 }).duration).toBeLessThanOrEqual(400)
  })

  it('survives nonsense frames', () => {
    expect(composerInsets({ height: Number.NaN }).bottom).toBe(0)
    expect(composerInsets({ height: -50 }).bottom).toBe(0)
    expect(composerInsets({ height: 300, duration: Number.NaN }).duration).toBeGreaterThan(0)
  })

  it('never returns a negative inset', () => {
    expect(composerInsets(HIDDEN_KEYBOARD, -20).bottom).toBe(0)
  })
})

describe('isCurrentSession', () => {
  it('accepts an event from the open session', () => {
    expect(isCurrentSession(3, 3)).toBe(true)
  })

  it('rejects a late event from a closed session', () => {
    // a keyboard event arriving after the next session has opened must not
    // resize the wrong composer
    expect(isCurrentSession(3, 4)).toBe(false)
    expect(isCurrentSession(0, 1)).toBe(false)
  })
})

describe('composerContentHeight', () => {
  const insets = composerInsets({ height: 320 })

  it('leaves the space between chrome and controls', () => {
    expect(composerContentHeight(2400, insets, 120, 80)).toBe(2400 - 120 - 80 - 320)
  })

  it('never goes negative when the keyboard leaves no room', () => {
    expect(composerContentHeight(400, insets, 120, 80)).toBe(0)
  })

  it('grows when the keyboard closes', () => {
    const open = composerContentHeight(2400, insets, 120, 80)
    const closed = composerContentHeight(2400, composerInsets(HIDDEN_KEYBOARD), 120, 80)
    expect(closed).toBeGreaterThan(open)
  })
})

describe('fitCanvasRect', () => {
  const STORY = { width: 1080, height: 1920 }

  it('fits a tall document by height and centres it', () => {
    const rect = fitCanvasRect({ width: 411, height: 640 }, STORY)
    expect(rect.height).toBeCloseTo(640, 6)
    expect(rect.width).toBeCloseTo(640 * (1080 / 1920), 6)
    expect(rect.left).toBeGreaterThan(0)
    expect(rect.top).toBeCloseTo(0, 6)
  })

  it('fits by width when the container is tall and narrow', () => {
    const rect = fitCanvasRect({ width: 300, height: 2000 }, STORY)
    expect(rect.width).toBeCloseTo(300, 6)
    expect(rect.top).toBeGreaterThan(0)
  })

  it('preserves the document aspect exactly', () => {
    for (const container of [
      { width: 411, height: 640 },
      { width: 1000, height: 500 },
      { width: 50, height: 50 },
    ]) {
      const rect = fitCanvasRect(container, STORY)
      expect(rect.width / rect.height).toBeCloseTo(1080 / 1920, 10)
    }
  })

  it('never exceeds the container', () => {
    const rect = fitCanvasRect({ width: 411, height: 640 }, STORY)
    expect(rect.width).toBeLessThanOrEqual(411)
    expect(rect.height).toBeLessThanOrEqual(640)
  })

  it('is zero for a container that has not been measured yet', () => {
    // this is what made the composer's input zero-width and swallow keystrokes
    expect(fitCanvasRect({ width: 0, height: 0 }, STORY)).toEqual({
      width: 0,
      height: 0,
      left: 0,
      top: 0,
    })
    expect(fitCanvasRect({ width: 411, height: 640 }, { width: 0, height: 0 }).width).toBe(0)
  })
})

describe('composerInputBox', () => {
  const STORY = { width: 1080, height: 1920 }
  // 411x914 is a phone; the story canvas fits to 514 wide, which overflows it,
  // so `fitCanvasRect` contains it instead: 411 wide, 731 tall, centred.
  const CONTAINER = { width: 411, height: 914 }
  const REQUEST = {
    container: CONTAINER,
    document: STORY,
    fontSize: 0.08,
    lineHeight: 1.2,
    centerY: 0.42,
    lines: 1,
  }

  it('is the height of the text, not the height of the canvas', () => {
    // A canvas-tall box only ever looked right on Android, where
    // textAlignVertical centred its content. iOS has no such property, so the
    // caret sat at the top of the screen and the glyphs halfway down.
    const box = composerInputBox(REQUEST)
    const canvasHeight = 731.5555555555555
    expect(box.height).toBeLessThan(canvasHeight / 4)
    expect(box.height).toBeCloseTo(box.lineHeight, 6)
  })

  it('centres the box on the layer, so the first line lands on the glyphs', () => {
    const box = composerInputBox(REQUEST)
    const canvas = fitCanvasRect(CONTAINER, STORY)
    expect(box.top + box.height / 2).toBeCloseTo(canvas.top + 0.42 * canvas.height, 6)
  })

  it('prefers the measurement from the renderer over the line-count estimate', () => {
    const measured = composerInputBox({
      ...REQUEST,
      // three drawn lines in document pixels
      measured: { width: 800, height: 300 },
    })
    expect(measured.height).toBeCloseTo(300 * (411 / STORY.width), 6)
    expect(measured.height).toBeGreaterThan(composerInputBox(REQUEST).height)
  })

  it('grows with the value until a measurement arrives', () => {
    const one = composerInputBox(REQUEST)
    const three = composerInputBox({ ...REQUEST, lines: 3 })
    expect(three.height).toBeCloseTo(one.height * 3, 6)
  })

  it('never grows past the canvas', () => {
    const box = composerInputBox({ ...REQUEST, lines: 400 })
    const canvas = fitCanvasRect(CONTAINER, STORY)
    expect(box.height).toBeLessThanOrEqual(canvas.height)
  })

  it('keeps the box on screen for a layer at the very bottom', () => {
    // the caret has to stay reachable; drifting off the layer beats off screen
    const box = composerInputBox({ ...REQUEST, centerY: 1 })
    expect(box.top).toBeGreaterThanOrEqual(0)
    expect(box.top + box.height).toBeLessThanOrEqual(CONTAINER.height)
  })

  it('survives a container that has not been measured yet', () => {
    const box = composerInputBox({ ...REQUEST, container: { width: 0, height: 0 } })
    expect(box.width).toBeGreaterThan(0)
    expect(box.height).toBeGreaterThan(0)
  })

  it('uses a host-supplied cover rectangle instead of a contain fit', () => {
    // A story canvas fills the viewport and clips the sides. Fitting the
    // input with contain would push it down by the letterbox inset.
    const cover = { width: 514, height: 914, left: -51, top: 0 }
    const box = composerInputBox({ ...REQUEST, canvas: cover })
    expect(box.width).toBe(514)
    expect(box.left).toBe(-51)
    expect(box.top + box.height / 2).toBeCloseTo(0.42 * 914, 6)
  })
})

describe('composerInputOpacity', () => {
  it('hides the native glyphs on Android so only Skia draws text', () => {
    expect(composerInputOpacity('android')).toBe(0)
  })

  it('leaves the aligned native glyphs visible on other platforms', () => {
    expect(composerInputOpacity('ios')).toBe(1)
  })
})

describe('composerCaretBox', () => {
  const STORY = { width: 1080, height: 1920 }
  const CONTAINER = { width: 411, height: 914 }
  const box = composerInputBox({
    container: CONTAINER,
    document: STORY,
    fontSize: 0.08,
    lineHeight: 1.2,
    centerY: 0.42,
    lines: 1,
  })

  it('places the caret at the end of the measured line', () => {
    const caret = composerCaretBox(box, { x: 120, y: 4, width: 90, height: 30 })
    expect(caret).toEqual({
      left: box.left + 120 + 90 - CARET_WIDTH / 2,
      top: box.top + 4,
      width: CARET_WIDTH,
      height: 30,
    })
  })

  it('follows a line that grew as the user typed', () => {
    const short = composerCaretBox(box, { x: 100, y: 0, width: 10, height: 30 })!
    const long = composerCaretBox(box, { x: 100, y: 0, width: 200, height: 30 })!
    expect(long.left).toBeGreaterThan(short.left)
  })

  it('tracks a wrapped second line instead of staying on the first', () => {
    const first = composerCaretBox(box, { x: 0, y: 0, width: 300, height: 30 })!
    const second = composerCaretBox(box, { x: 0, y: 30, width: 120, height: 30 })!
    expect(second.top).toBe(first.top + 30)
    expect(second.left).toBeLessThan(first.left)
  })

  it('waits for a measurement instead of guessing', () => {
    // a guessed caret would jump when the real line arrives
    expect(composerCaretBox(box, null)).toBeNull()
    expect(composerCaretBox(box, { x: 0, y: 0, width: Number.NaN, height: 30 })).toBeNull()
  })

  it('uses the line height when the platform reports none', () => {
    const caret = composerCaretBox(box, { x: 0, y: 0, width: 0, height: 0 })!
    expect(caret.height).toBe(box.lineHeight)
  })
})

describe('sameCaretLine', () => {
  it('keeps the previous measurement when the line has not changed', () => {
    const line = { x: 1, y: 2, width: 3, height: 4 }
    expect(sameCaretLine(line, { ...line })).toBe(true)
    expect(sameCaretLine(null, null)).toBe(true)
  })

  it('accepts a changed line and rejects a missing one', () => {
    const line = { x: 1, y: 2, width: 3, height: 4 }
    expect(sameCaretLine(line, { ...line, width: 5 })).toBe(false)
    expect(sameCaretLine(line, null)).toBe(false)
    expect(sameCaretLine(null, line)).toBe(false)
  })
})
