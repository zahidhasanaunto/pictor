import React from 'react'
const passthrough = ({ children }: { children?: React.ReactNode }) =>
  React.createElement(React.Fragment, null, children)
export const Canvas = passthrough
export const Image = passthrough
export type SkImage = unknown
// @pictor/skia surface used by ui
export const EditorCanvas = passthrough
export const useCanvasMetrics = () => null
export const useRenderer = () => {
  throw new Error('useRenderer stub: not available in node tests')
}
export const samplePixelColor = async () => null
