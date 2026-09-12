import { type ExportSpec, type Size } from '@pictor-sdk/core'

/** The output size an export will actually produce, after `maxDimension` clamping. */
export interface ResolvedExportSize {
  width: number
  height: number
  /** document → output pixel ratio actually used after clamping */
  scale: number
}

/**
 * Output size = document size × spec.scale, clamped so the longest edge never
 * exceeds spec.maxDimension (aspect preserved). Dimensions round to at least
 * 1px.
 */
export function resolveExportSize(docSize: Size, spec: ExportSpec): ResolvedExportSize {
  let scale = spec.scale ?? 1
  if (scale <= 0) throw new Error(`export scale must be > 0, got ${scale}`)
  const longest = Math.max(docSize.width, docSize.height) * scale
  if (spec.maxDimension !== undefined && longest > spec.maxDimension) {
    scale *= spec.maxDimension / longest
  }
  return {
    width: Math.max(1, Math.round(docSize.width * scale)),
    height: Math.max(1, Math.round(docSize.height * scale)),
    scale,
  }
}
