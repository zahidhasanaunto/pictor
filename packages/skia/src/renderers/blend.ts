import { type BlendMode } from '@pictor-sdk/core'

/** Pictor blend names → Skia blend mode strings ('normal' → 'srcOver'). */
export function toSkiaBlendMode(mode: BlendMode) {
  return (mode === 'normal' ? 'srcOver' : mode) as
    | 'srcOver'
    | Exclude<BlendMode, 'normal'>
}
