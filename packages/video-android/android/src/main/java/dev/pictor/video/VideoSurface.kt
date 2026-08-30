package dev.pictor.video

import android.graphics.SurfaceTexture
import android.os.Handler
import android.os.HandlerThread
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
        // Listener first: nothing may arrive once the surface is gone.
        runCatching { texture.setOnFrameAvailableListener(null) }
        runCatching { surface.release() }
        runCatching { texture.release() }
        runCatching { frames?.quitSafely() }
        frames = null
    }

    /**
     * Raise a flag when a frame lands, rather than doing work on the producer's
     * thread. The UI runtime consumes it on its own tick.
     */
    /**
     * One thread for the surface's whole life, not one per session.
     *
     * `onFrameAvailable` used to arrive on the main looper, which put UI
     * scheduling delay inside the delivery measurement and did avoidable work
     * on the thread that draws. This thread is created with the surface and
     * quits with it, so sessions come and go without touching it.
     */
    @Volatile
    private var frames: HandlerThread? = null

    @JvmStatic
    fun watch(texture: SurfaceTexture, flag: java.util.concurrent.atomic.AtomicBoolean) {
        val thread = frames ?: HandlerThread("pictor-frame-available")
            .also { it.start(); frames = it }
        texture.setOnFrameAvailableListener(
            {
                // Records availability and signals; nothing more. updateTexImage
                // and every Skia call stay on the UI/GL runtime, because that is
                // where the context lives.
                FrameClock.markAvailable()
                flag.set(true)
            },
            Handler(thread.looper),
        )
    }

    /**
     * Stop callbacks before anything they touch goes away.
     *
     * Detaching is not optional on source replacement: a callback that lands
     * after the generation moved would stamp availability for a frame of a clip
     * that no longer exists.
     */
    @JvmStatic
    fun unwatch(texture: SurfaceTexture) {
        texture.setOnFrameAvailableListener(null)
    }
}
