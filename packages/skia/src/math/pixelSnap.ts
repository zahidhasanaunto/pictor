import { type LayerPlacement } from './layout'

/** Round shared edges, not widths, so adjacent opaque cells cannot leave an AA seam. */
export function snapImagePlacement(p: LayerPlacement, pixelsPerUnit: number, enabled: boolean): LayerPlacement {
  if (!enabled || p.rotation !== 0 || p.ax !== 0.5 || p.ay !== 0.5 ||
      !Number.isFinite(pixelsPerUnit) || pixelsPerUnit <= 0) return p
  // A tiny tie epsilon makes algebraically equal edges agree despite floating point order.
  const snap = (value: number) => Math.floor(value * pixelsPerUnit + 0.5 + 1e-7) / pixelsPerUnit
  const left = snap(p.cx - p.width / 2); const right = snap(p.cx + p.width / 2)
  const top = snap(p.cy - p.height / 2); const bottom = snap(p.cy + p.height / 2)
  return { ...p, cx: (left + right) / 2, cy: (top + bottom) / 2, width: right - left, height: bottom - top }
}
