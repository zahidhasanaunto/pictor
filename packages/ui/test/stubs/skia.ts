import React from 'react'
const passthrough = ({ children }: { children?: React.ReactNode }) =>
  React.createElement(React.Fragment, null, children)
export const Canvas = passthrough
export const Image = passthrough
export type SkImage = unknown
// @pictor-sdk/skia surface used by ui
export const EditorCanvas = passthrough
export const useCanvasMetrics = () => null
export const useRenderer = () => {
  throw new Error('useRenderer stub: not available in node tests')
}
export const samplePixelColor = async () => null
export const useResolvedImageSize = () => null
export const preferResolvedSize = (
  resolved: { width: number; height: number } | null,
  declared: { width: number; height: number } | undefined,
  fallback = { width: 1, height: 1 },
) => {
  if (resolved && resolved.width > 0 && resolved.height > 0) return resolved
  if (declared && declared.width > 0 && declared.height > 0) return declared
  return fallback
}
