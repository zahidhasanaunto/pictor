import React from 'react'
const AnimatedView = ({ children }: { children?: React.ReactNode }) =>
  React.createElement(React.Fragment, null, children)
export default { View: AnimatedView }
export const useSharedValue = <T,>(value: T) => ({ value })
export const useDerivedValue = <T,>(fn: () => T) => ({ value: fn() })
export const withTiming = <T,>(value: T) => value
