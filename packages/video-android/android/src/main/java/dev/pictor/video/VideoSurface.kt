package dev.pictor.video

import android.graphics.SurfaceTexture
import android.view.Surface

/**
 * The Java half of the persistent presentation surface.
 *
 * A `SurfaceTexture` binds to the *calling thread's* current GL context, so
 * every method here is called from native code running on the UI runtime with
 * Skia's context current — the arrangement the context probe verified. Nothing
 * here may be called from anywhere else.
 *
 * The `Surface` is registered so a player can render into it without any of
 * this crossing Pictor's public API: the adapter hands Media3 an Android
 * `Surface`, and Pictor sees a texture id and a transform.
 */
internal object VideoSurface {

    /**
     * The surface the current session renders into.
     *
     * Set from native once the texture exists, read by the player when it
     * attaches. Volatile because those are different threads.
     */
    @Volatile
    private var current: Surface? = null

    @JvmStatic
    fun register(surface: Surface) {
        current = surface
    }

    @JvmStatic
    fun currentSurface(): Surface? = current

    @JvmStatic
    fun clear() {
        current = null
    }

    /** Attach a `SurfaceTexture` to an existing external texture. */
    @JvmStatic
    fun create(textureId: Int, width: Int, height: Int): SurfaceTexture {
        val texture = SurfaceTexture(textureId)
        texture.setDefaultBufferSize(width, height)
        return texture
    }

    @JvmStatic
    fun surfaceOf(texture: SurfaceTexture): Surface = Surface(texture)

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
        current = null
        runCatching { surface.release() }
        runCatching { texture.release() }
    }

    /**
     * Raise a flag when a frame lands, rather than doing work on the producer's
     * thread. The UI runtime consumes it on its own tick.
     */
    @JvmStatic
    fun watch(texture: SurfaceTexture, flag: java.util.concurrent.atomic.AtomicBoolean) {
        texture.setOnFrameAvailableListener {
            // Stamped on the same monotonic clock as the metadata and the
            // anchor, so delivery latency is a subtraction rather than an
            // estimate. The flag stays for the renderer's cheap "anything new?"
            // check; the timestamp is what the sample needs.
            FrameClock.markAvailable()
            flag.set(true)
        }
    }
}
