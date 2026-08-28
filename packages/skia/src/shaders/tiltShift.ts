/**
 * Selective focus: mix a sharp image with a blurred copy of it.
 *
 * A true variable-radius blur would need one convolution per pixel radius; this
 * blurs once at the maximum and crossfades, which is what makes the two
 * properties that matter exact rather than approximate. At mask 0 the result is
 * `image.eval(xy)` with no arithmetic applied to it at all, so the focus region
 * is **bit-identical** to the unblurred render; and the crossfade is monotonic
 * in the mask, so sharpness falls monotonically outward.
 *
 * All geometry arrives in document pixels — the layer's local space, which is
 * what runtime-shader image filters evaluate in at every preview and export
 * scale — so preview and export agree by construction.
 */
export const TILT_SHIFT_SHADER_SOURCE = `
uniform shader image;
uniform shader blurred;
uniform float mode;      // 0 radial, 1 linear
uniform float2 center;   // document px
uniform float radius;    // document px, fully sharp within
uniform float feather;   // document px of transition; 0 is a hard edge
uniform float2 normal;   // unit vector normal to the band; linear only

half4 main(float2 xy) {
  float2 d = xy - center;
  float dist = mode < 0.5 ? length(d) : abs(dot(d, normal));
  float t;
  if (feather <= 0.0) {
    t = dist <= radius ? 0.0 : 1.0;
  } else {
    t = smoothstep(radius, radius + feather, dist);
  }
  // Exactly the sharp sample when t is 0 — the focus region is untouched.
  if (t <= 0.0) { return image.eval(xy); }
  if (t >= 1.0) { return blurred.eval(xy); }
  return mix(image.eval(xy), blurred.eval(xy), half(t));
}
`
