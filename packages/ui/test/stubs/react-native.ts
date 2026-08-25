// Minimal react-native stub for node tests: components render nothing; the
// tests exercise logic, not native views.
import React from 'react'
const passthrough = (name: string) => {
  const C = ({ children }: { children?: React.ReactNode }) =>
    React.createElement(React.Fragment, null, children)
  C.displayName = name
  return C
}
export const View = passthrough('View')
export const Text = passthrough('Text')
export const Pressable = passthrough('Pressable')
export const ScrollView = passthrough('ScrollView')
export const ActivityIndicator = passthrough('ActivityIndicator')
export const Image = passthrough('Image')
export const TextInput = passthrough('TextInput')
export const StyleSheet = {
  absoluteFill: {},
  create: <T,>(styles: T): T => styles,
}
export type LayoutChangeEvent = { nativeEvent: { layout: { width: number; height: number } } }
export type StyleProp<T> = T | undefined
export type ViewStyle = Record<string, unknown>
