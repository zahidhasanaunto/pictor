import React from 'react'
const AnimatedView = ({ children }: { children?: React.ReactNode }) =>
  React.createElement(React.Fragment, null, children)
/**
 * Enough of `createAnimatedComponent` to render in Node.
 *
 * The animated props are dropped: in a test runtime there is no UI thread to
 * apply them, and a component that renders its committed value is exactly what
 * the layout assertions want to read.
 */
const createAnimatedComponent = (Component: unknown) => Component
export default { View: AnimatedView, createAnimatedComponent }
export const useSharedValue = <T,>(value: T) => ({ value })
export const useDerivedValue = <T,>(fn: () => T) => ({ value: fn() })
export const useAnimatedStyle = <T,>(fn: () => T) => fn()
export const useAnimatedProps = <T,>(fn: () => T) => fn()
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
