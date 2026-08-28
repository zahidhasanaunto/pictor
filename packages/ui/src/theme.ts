import { createContext, useContext } from 'react'

/**
 * Theming is one token object on context — no style props on individual
 * components (ARCHITECTURE.md). Override any subset via <Editor theme={…}>.
 */
export interface EditorTheme {
  colors: {
    background: string
    surface: string
    text: string
    textMuted: string
    accent: string
    danger: string
    track: string
    thumb: string
  }
  radii: { sm: number; md: number; lg: number }
  spacing: { xs: number; sm: number; md: number; lg: number }
  font: { size: number; sizeSm: number; weight: '400' | '500' | '600' | '700' }
}

/** The bundled dark theme. Every value is overridable; see {@link mergeTheme}. */
export const defaultTheme: EditorTheme = {
  colors: {
    background: '#000000',
    surface: '#121212',
    text: '#ffffff',
    textMuted: '#9a9a9a',
    accent: '#3897f0',
    danger: '#ed4956',
    track: '#3a3a3a',
    thumb: '#ffffff',
  },
  radii: { sm: 6, md: 10, lg: 16 },
  spacing: { xs: 4, sm: 8, md: 14, lg: 22 },
  font: { size: 15, sizeSm: 12, weight: '600' },
}

/** A theme override — any subset of any group, the rest falling back to the default. */
export type PartialTheme = {
  [K in keyof EditorTheme]?: Partial<EditorTheme[K]>
}

/** Apply an override onto the default theme, one group at a time. */
export function mergeTheme(overrides?: PartialTheme): EditorTheme {
  if (!overrides) return defaultTheme
  return {
    colors: { ...defaultTheme.colors, ...overrides.colors },
    radii: { ...defaultTheme.radii, ...overrides.radii },
    spacing: { ...defaultTheme.spacing, ...overrides.spacing },
    font: { ...defaultTheme.font, ...overrides.font },
  }
}

/** Carries the resolved theme. `<Editor>` provides it; components read it with {@link useTheme}. */
export const ThemeContext = createContext<EditorTheme>(defaultTheme)
/** The theme in effect. Defaults outside an `<Editor>` rather than throwing. */
export function useTheme(): EditorTheme {
  return useContext(ThemeContext)
}
