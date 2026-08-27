import { describe, expect, it } from 'vitest'
import {
  HIDDEN_KEYBOARD,
  composerContentHeight,
  composerInsets,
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
