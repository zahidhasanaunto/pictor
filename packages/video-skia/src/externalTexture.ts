/**
 * Drawing an Android external texture through Skia.
 *
 * Two things here are compatibility facts rather than design, both established
 * on a Pixel 7 against the pinned `@shopify/react-native-skia@2.2.12`, and both
 * cheap to get wrong in ways that still look like video.
 *
 * @experimental
 */

/** `GL_TEXTURE_EXTERNAL_OES`. What a `SurfaceTexture` binds to. */
export const GL_TEXTURE_EXTERNAL_OES = 0x8d65

/** `GL_TEXTURE_2D`, for controls that need an ordinary texture. */
export const GL_TEXTURE_2D = 0x0de1

export const GL_RGBA8 = 0x8058

/**
 * `glProtected` must be `0` or `1` — **never a boolean**.
 *
 * `JsiTextureInfo::fromValue` reads the field with `asNumber()`, so passing
 * `false` throws `Exception in HostFunction: Value is false, expected a number`
 * *before Skia ever sees the texture*. Read quickly that looks like the texture
 * being rejected, and it is not.
 */
export const GL_NOT_PROTECTED = 0

/** The texture description `MakeImageFromNativeTextureUnstable` expects. */
export interface ExternalTextureInfo {
  glTarget: number
  glID: number
  glFormat: number
  glProtected: number
}

/** Describe an external-OES texture for Skia, with the field types it wants. */
export function externalTextureInfo(textureId: number): ExternalTextureInfo {
  'worklet'
  return {
    glTarget: GL_TEXTURE_EXTERNAL_OES,
    glID: textureId,
    glFormat: GL_RGBA8,
    glProtected: GL_NOT_PROTECTED,
  }
}

/** A Skia transform, in the shape `<Group transform>` accepts. */
export type TextureTransform = [
  { translateX: number },
  { translateY: number },
  { scaleX: number },
  { scaleY: number },
]

/**
 * Turn `SurfaceTexture.getTransformMatrix` into a Skia transform.
 *
 * **The matrix's sign is not applied, only its span.** That 4×4 is written for
 * a GL shader whose `v` runs bottom-up, so its vertical flip — `sy −1`, `ty 1`
 * on every device seen so far — *is* the bottom-left origin. Skia samples an
 * external texture into top-left image space and has already accounted for it,
 * so applying the sign as well flips the picture twice.
 *
 * That was measured, not reasoned: applying the sign produced a mirrored
 * quadrant grid whose top black bar appeared along the bottom, while a bar on
 * the left edge stayed left — a vertical-only fault, which is exactly what a
 * double flip looks like.
 *
 * The crop still has to be honoured, so the visible region is taken as
 * `[min(t, t+s), min + |s|]` and mapped onto the destination square. That is
 * what carries a 1088→1080 alignment crop, and it reduces to the identity when
 * there is none.
 */
export function textureTransform(
  matrix: readonly number[],
  width: number,
  height: number = width,
): TextureTransform {
  'worklet'
  const sx = matrix[0] ?? 1
  const sy = matrix[5] ?? 1
  const tx = matrix[12] ?? 0
  const ty = matrix[13] ?? 0
  const spanX = Math.abs(sx) || 1
  const spanY = Math.abs(sy) || 1
  const minX = Math.min(tx, tx + sx)
  const minY = Math.min(ty, ty + sy)
  // Inlined rather than a helper call. A worklet calling another worklet in
  // the same module is not reliably captured into the serialized closure, and
  // the failure is a bare "undefined is not a function" from inside this
  // function on the UI runtime. Also normalises negative zero, which is a
  // surprising thing to hand a renderer.
  const dx = (-minX * width) / spanX
  const dy = (-minY * height) / spanY
  return [
    { translateX: dx === 0 ? 0 : dx },
    { translateY: dy === 0 ? 0 : dy },
    { scaleX: 1 / spanX },
    { scaleY: 1 / spanY },
  ]
}
