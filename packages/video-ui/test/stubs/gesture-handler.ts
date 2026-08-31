import React from 'react'
const chain = () => {
  const g: any = {}
  for (const k of ['onBegin', 'onStart', 'onUpdate', 'onEnd', 'onFinalize', 'onTouchesDown', 'onTouchesUp', 'minPointers', 'minDistance', 'maxDistance', 'numberOfTaps', 'enabled', 'activeOffsetX', 'shouldCancelWhenOutside']) {
    g[k] = () => g
  }
  return g
}
export const Gesture = {
  Tap: chain,
  Pan: chain,
  Pinch: chain,
  Rotation: chain,
  Simultaneous: (...gs: unknown[]) => gs,
  Race: (...gs: unknown[]) => gs,
  Exclusive: (...gs: unknown[]) => gs,
}
export const GestureDetector = ({ children }: { children?: React.ReactNode }) =>
  React.createElement(React.Fragment, null, children)
export const GestureHandlerRootView = GestureDetector
