package dev.pictor.video

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.WritableMap
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/**
 * The JS boundary.
 *
 * Handles are integers into a map this module owns, not objects JS holds. That
 * is the point: a JS object can be collected, and collection runs a finalizer
 * on a thread of the runtime's choosing — which is exactly how the Skia video
 * binding aborts the process. Here, nothing native is reachable from a
 * finalizer at all. [release] is the only teardown, JS calls it explicitly, and
 * a handle that JS forgets leaks a player until [invalidate] rather than
 * crashing.
 *
 * The per-frame calls are synchronous. They are read once per displayed frame,
 * and a Promise per frame would put the scheduler between the audio clock and
 * the picture it is meant to be driving.
 */
class PictorVideoModule(reactContext: ReactApplicationContext) :
    NativePictorVideoSpec(reactContext) {

    private val players = ConcurrentHashMap<Int, PictorVideoPlayer>()
    private val nextHandle = AtomicInteger(1)

    override fun getName() = NAME

    override fun prepare(uri: String, maxImages: Double): Double {
        val player = PictorVideoPlayer.prepare(reactApplicationContext, uri, maxImages.toInt())
        val handle = nextHandle.getAndIncrement()
        players[handle] = player
        return handle.toDouble()
    }

    override fun getInfo(handle: Double): WritableMap? {
        val player = players[handle.toInt()] ?: return null
        return Arguments.createMap().apply {
            putDouble("durationUs", player.durationUs.toDouble())
            putInt("width", player.width)
            putInt("height", player.height)
            putInt("rotation", player.rotation)
            putInt("fps", player.frameRate)
            putInt("sampleRate", player.sampleRate)
            putBoolean("hasAudio", player.hasAudio)
            putBoolean("rateSupported", player.rateSupported)
        }
    }

    override fun play(handle: Double) {
        players[handle.toInt()]?.play()
    }

    override fun pause(handle: Double) {
        players[handle.toInt()]?.pause()
    }

    override fun seek(handle: Double, positionUs: Double) {
        players[handle.toInt()]?.seekTo(positionUs.toLong())
    }

    override fun setRate(handle: Double, rate: Double) {
        players[handle.toInt()]?.setRate(rate.toFloat())
    }

    /**
     * Install the JSI probe as a global on the React runtime.
     *
     * From there JS captures it in a worklet closure and Worklets carries the
     * *same* C++ object into the UI runtime — `SerializableHostObject` holds
     * the shared_ptr rather than copying. This is the supported route; the UI
     * runtime pointer itself is not reachable, since `WorkletRuntimeRegistry`
     * exposes only `isRuntimeAlive`.
     */
    /** Publishes `__pictorVideoSurface` for the UI runtime to drive. */
    override fun installVideoSurface(): Boolean {
        val pointer = reactApplicationContext.javaScriptContextHolder?.get() ?: return false
        if (pointer == 0L) return false
        return runCatching { nativeInstallVideoSurface(pointer) }.getOrDefault(false)
    }

    // ---- Media3 ----------------------------------------------------------
    // Numbers and strings only. ExoPlayer, MediaItem and every other Media3
    // type stops at this boundary.

    private var media3: Media3Player? = null

    override fun media3Prepare(uri: String): Boolean =
        runCatching {
            media3?.release()
            media3 = Media3Player.create(reactApplicationContext, uri)
            true
        }.getOrElse {
            lastMedia3Error = it.message ?: it.toString()
            false
        }

    /** Heap attribution: a player with no video output at all. */
    override fun media3PrepareNoSurface(uri: String): Boolean =
        runCatching {
            media3?.release()
            media3 = Media3Player.create(reactApplicationContext, uri, attachSurface = false)
            true
        }.getOrElse { lastMedia3Error = it.message ?: it.toString(); false }

    /** Heap attribution: reuse the process-scoped player for another source. */
    override fun media3Rebind(uri: String): Boolean =
        runCatching {
            val player = media3 ?: return@runCatching false
            player.rebind(uri)
            true
        }.getOrElse { lastMedia3Error = it.message ?: it.toString(); false }

    /** Heap attribution: end the source but keep the player alive. */
    override fun media3StopKeepingPlayer() { media3?.stopKeepingPlayer() }

    override fun media3Play() { media3?.play() }

    override fun media3Pause() { media3?.pause() }

    override fun media3Seek(positionUs: Double) { media3?.seekTo(positionUs.toLong()) }

    override fun media3SetRate(rate: Double) { media3?.setRate(rate.toFloat()) }

    /** Ask the current player to try its source again after a failure. */
    override fun media3Retry() { media3?.retry() }

    override fun media3Release() {
        media3?.release()
        media3 = null
    }

    override fun media3State(): WritableMap {
        val out = Arguments.createMap()
        val snapshot = media3?.state() ?: mapOf("released" to true)
        for ((key, value) in snapshot) {
            when (value) {
                is Boolean -> out.putBoolean(key, value)
                is Long -> out.putDouble(key, value.toDouble())
                is Int -> out.putInt(key, value)
                is Float -> out.putDouble(key, value.toDouble())
                else -> out.putString(key, value.toString())
            }
        }
        out.putString("error", lastMedia3Error)
        return out
    }

    private var lastMedia3Error: String = ""


    override fun installController(handle: Double): Boolean {
        val player = players[handle.toInt()] ?: return false
        val holder = reactApplicationContext.javaScriptContextHolder ?: return false
        val pointer = holder.get()
        if (pointer == 0L) return false
        return runCatching { nativeInstall(pointer, player.sessionId(), NAME) }
            .getOrDefault(false)
    }

    override fun setStage(handle: Double, stage: Double) {
        players[handle.toInt()]?.setStage(stage.toInt())
    }

    override fun setPosition(handle: Double, positionUs: Double) {
        players[handle.toInt()]?.setPosition(positionUs.toLong())
    }

    override fun release(handle: Double) {
        players.remove(handle.toInt())?.release()
    }

    /**
     * The next frame, or null.
     *
     * `pointer` is a **decimal string** holding an `AHardwareBuffer*`. It is a
     * string because the bridge has no BigInt and the address does not reliably
     * fit a double; JS does `BigInt(pointer)` and hands it to Skia.
     *
     * The buffer is borrowed. The caller owns nothing and must pass `id` back
     * to [releaseFrame] exactly once.
     */
    override fun acquireFrame(handle: Double): WritableMap? {
        val frame = players[handle.toInt()]?.acquireFrame() ?: return null
        return Arguments.createMap().apply {
            putInt("id", frame.slot)
            // Unsigned. JNI hands back a signed jlong, so an address with the
            // high bit set arrives negative, and Skia's `asUint64` rejects it
            // with "Lossy truncation in BigInt64::asUint64" rather than drawing.
            putString("pointer", frame.address.toULong().toString())
            putDouble("ptsUs", frame.ptsUs.toDouble())
            putInt("generation", frame.generation)
            putInt("width", frame.width)
            putInt("height", frame.height)
        }
    }

    override fun releaseFrame(handle: Double, id: Double) {
        players[handle.toInt()]?.releaseFrame(id.toInt())
    }

    override fun audioFramePosition(handle: Double): Double =
        (players[handle.toInt()]?.sampleAudioFramePosition() ?: -1L).toDouble()

    override fun audioNanoTime(handle: Double): Double =
        (players[handle.toInt()]?.lastAudioNanoTime() ?: -1L).toDouble()

    override fun stats(handle: Double): WritableMap? {
        val stats = players[handle.toInt()]?.stats() ?: return null
        return Arguments.createMap().apply {
            for ((key, value) in stats) {
                when (value) {
                    is Long -> putDouble(key, value.toDouble())
                    is Int -> putInt(key, value)
                    is Boolean -> putBoolean(key, value)
                    else -> putString(key, value.toString())
                }
            }
        }
    }

    /**
     * Release everything when the React context goes away.
     *
     * A reload or a host teardown does not give JS a chance to call [release]
     * per handle, and a decoder outliving its context holds a codec the next
     * one may need.
     */
    override fun invalidate() {
        val all = players.values.toList()
        players.clear()
        for (player in all) player.release()
        super.invalidate()
    }

    companion object {
        const val NAME = "PictorVideo"

        init { System.loadLibrary("pictor_video") }

        /** Implemented in `cpp/pictor_video.cpp`. */
        @JvmStatic external fun nativeInstall(runtimePtr: Long, sessionId: Long, tag: String): Boolean

        @JvmStatic external fun nativeInstallVideoSurface(runtimePtr: Long): Boolean
    }
}
