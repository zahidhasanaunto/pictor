import React from 'react'
const AnimatedView = ({ children }: { children?: React.ReactNode }) =>
  React.createElement(React.Fragment, null, children)
export default { View: AnimatedView }
export const useSharedValue = <T,>(value: T) => ({ value })
export const useDerivedValue = <T,>(fn: () => T) => ({ value: fn() })
export const useAnimatedStyle = <T,>(fn: () => T) => fn()
export const useFrameCallback = (_fn: () => void, _auto?: boolean) => ({
  setActive: (_on: boolean) => {},
})
export const withTiming = <T,>(value: T) => value
export const runOnJS = <T extends (...args: never[]) => unknown>(fn: T) => fn
export const useAnimatedRef = <T,>() => {
  const ref = { current: null as T | null }
  return ref
}
/** No layout in Node: callers must treat null as "origin unknown, use 0". */
export const measure = (_ref: unknown) => null
