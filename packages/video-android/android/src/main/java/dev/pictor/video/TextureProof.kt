package dev.pictor.video

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.SurfaceTexture
import android.view.Surface

/**
 * The Java half of the M2D colour-frame proof. **Temporary.**
 *
 * A `SurfaceTexture` can only be built around a texture that already exists in
 * the *calling thread's* current GL context, so every method here is called
 * from the native probe while it runs on the UI runtime with Skia's context
 * current. Nothing on this object may be called from anywhere else.
 *
 * The frames are deliberately not a gradient or a solid colour: a quadrant grid
 * with four saturated colours and an asymmetric marker makes orientation, crop
 * and padding readable from a handful of screenshot pixels, and makes the
 * failure modes that fooled us before — flat green, stale content, a vertical
 * flip — impossible to mistake for success.
 */
internal object TextureProof {

    /** Attach a `SurfaceTexture` to an existing external texture. */
    @JvmStatic
    fun create(textureId: Int, width: Int, height: Int): SurfaceTexture {
        val texture = SurfaceTexture(textureId)
        texture.setDefaultBufferSize(width, height)
        return texture
    }

    @JvmStatic
    fun surfaceOf(texture: SurfaceTexture): Surface = Surface(texture)

    /**
     * Paint one deterministic frame.
     *
     * Variant 0: red top-left, green top-right, blue bottom-left, white
     * bottom-right, with a black bar along the top edge only.
     *
     * Variant 1: the same quadrants rotated one position, and the bar moved to
     * the left edge. Every quadrant changes colour, so a stale frame cannot
     * pass as an updated one, and the bar moving from top to left distinguishes
     * a genuine update from a vertical flip.
     */
    @JvmStatic
    fun paint(surface: Surface, variant: Int) {
        val canvas: Canvas = surface.lockCanvas(null)
        try {
            val w = canvas.width
            val h = canvas.height
            val half = Paint()
            val quadrants = if (variant == 0) {
                intArrayOf(Color.RED, Color.GREEN, Color.BLUE, Color.WHITE)
            } else {
                intArrayOf(Color.WHITE, Color.RED, Color.GREEN, Color.BLUE)
            }
            half.color = quadrants[0]
            canvas.drawRect(0f, 0f, w / 2f, h / 2f, half)
            half.color = quadrants[1]
            canvas.drawRect(w / 2f, 0f, w.toFloat(), h / 2f, half)
            half.color = quadrants[2]
            canvas.drawRect(0f, h / 2f, w / 2f, h.toFloat(), half)
            half.color = quadrants[3]
            canvas.drawRect(w / 2f, h / 2f, w.toFloat(), h.toFloat(), half)

            // The asymmetry. Top edge for variant 0, left edge for variant 1.
            half.color = Color.BLACK
            if (variant == 0) {
                canvas.drawRect(0f, 0f, w.toFloat(), h * 0.08f, half)
            } else {
                canvas.drawRect(0f, 0f, w * 0.08f, h.toFloat(), half)
            }
        } finally {
            surface.unlockCanvasAndPost(canvas)
        }
    }

    /** Pull the newest frame into the texture. GL thread only. */
    @JvmStatic
    fun update(texture: SurfaceTexture) {
        texture.updateTexImage()
    }

    /** The 4×4 texture transform: crop, flip and rotation, in that encoding. */
    @JvmStatic
    fun transform(texture: SurfaceTexture): FloatArray {
        val matrix = FloatArray(16)
        texture.getTransformMatrix(matrix)
        return matrix
    }

    @JvmStatic
    fun timestamp(texture: SurfaceTexture): Long = texture.timestamp

    /** Explicit, in order, on the thread that owns them. Never from a finalizer. */
    @JvmStatic
    fun release(texture: SurfaceTexture, surface: Surface) {
        runCatching { surface.release() }
        runCatching { texture.release() }
    }
}
