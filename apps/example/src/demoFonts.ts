import { type EditorPlugin } from '@pictor-sdk/core'

/**
 * The host owns the font catalog — Pictor ships none.
 *
 * These entries name families the platform already provides, so the example
 * demonstrates font switching without committing any third-party font file.
 * A real app would point `source` at a bundled face:
 *
 * ```ts
 * fonts: [{ family: 'AcmeSans', label: 'Acme Sans', source: require('./fonts/AcmeSans.ttf') }]
 * ```
 *
 * A font with no loadable `source` is simply not registered with Skia; the
 * family name still reaches the paragraph builder, which resolves it through
 * the platform font manager, and anything unresolvable falls back to the system
 * face rather than rendering blank.
 */
export const demoFonts: EditorPlugin = {
  id: 'example.fonts',
  fonts: [
    { family: 'serif', label: 'Serif', source: undefined },
    { family: 'monospace', label: 'Mono', source: undefined },
    { family: 'sans-serif-condensed', label: 'Condensed', source: undefined },
  ],
}
