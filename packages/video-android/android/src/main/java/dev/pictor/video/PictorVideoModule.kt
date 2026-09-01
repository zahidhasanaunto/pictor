package dev.pictor.video

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.WritableMap

/**
 * The JS boundary.
 *
 * One process-scoped player, because that is what the architecture is: Media3
 * renders into a presentation surface that outlives any single source, and a
 * map of handles would imply several players sharing one texture.
 *
 * Nothing native is reachable from a finalizer. Teardown is [media3Release] or
 * [invalidate], both explicit and both on the player's own thread — collection
 * running a finalizer on a thread of the runtime's choosing is exactly how the
 * Skia video binding aborts the process.
 *
 * No call here is per frame. Frames reach the renderer through the
 * `__pictorVideoSurface` host object on the UI runtime; these are controls and
 * a throttled snapshot.
 */
class PictorVideoModule(reactContext: ReactApplicationContext) :
    NativePictorVideoSpec(reactContext) {

    override fun getName() = NAME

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

    /**
     * Replace the playlist on the process-scoped player.
     *
     * Creates the player if there is not one yet, so a host can open a
     * multi-clip project without a separate prepare step.
     */
    override fun media3SetPlaylist(
        uris: ReadableArray,
        bounds: ReadableArray,
        startWindow: Double,
        startPositionUs: Double,
    ): Boolean =
        runCatching {
            val sources = ArrayList<String>(uris.size())
            for (i in 0 until uris.size()) sources.add(uris.getString(i) ?: "")
            val numbers = DoubleArray(bounds.size()) { bounds.getDouble(it) }
            if (sources.isEmpty()) {
                media3?.stopKeepingPlayer()
                return@runCatching true
            }
            val player = media3 ?: Media3Player.create(
                reactApplicationContext,
                sources.first(),
            ).also { media3 = it }
            player.setPlaylist(sources, numbers, startWindow.toInt(), startPositionUs.toLong())
            true
        }.getOrElse {
            // Logged as well as stored. A playlist that fails to load shows up
            // as a black preview and nothing else, and "no output and no
            // explanation" is the hardest kind of failure to chase.
            lastMedia3Error = it.message ?: it.toString()
            android.util.Log.e(NAME, "media3SetPlaylist failed: $lastMedia3Error", it)
            false
        }

    /** Seek in the player's own coordinates: window index plus offset. */
    override fun media3SeekToWindow(windowIndex: Double, positionUs: Double) {
        media3?.seekToWindow(windowIndex.toInt(), positionUs.toLong())
    }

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

    // ---- Thumbnails ------------------------------------------------------

    override fun thumbnailRequest(uri: String, sourceTimeUs: Double, widthPx: Double): Double =
        ThumbnailDecoder.request(
            uri,
            sourceTimeUs.toLong(),
            widthPx.toInt(),
            reactApplicationContext,
        ).toDouble()

    override fun thumbnailCancel(token: Double) { ThumbnailDecoder.cancel(token.toLong()) }

    /** Base64 JPEG, or null while it is still decoding. Consumes the result. */
    override fun thumbnailTake(token: Double): String? = ThumbnailDecoder.take(token.toLong())

    override fun thumbnailError(token: Double): String? =
        ThumbnailDecoder.takeError(token.toLong())

    override fun thumbnailRunning(token: Double): Boolean =
        ThumbnailDecoder.isRunning(token.toLong())

    override fun thumbnailReleaseSource(uri: String) { ThumbnailDecoder.releaseSource(uri) }

    override fun thumbnailReleaseAll() { ThumbnailDecoder.releaseAll() }

    override fun thumbnailCounters(): WritableMap {
        val counters = ThumbnailDecoder.counters()
        return Arguments.createMap().apply {
            putDouble("decoded", counters[0].toDouble())
            putDouble("cancelled", counters[1].toDouble())
            putDouble("failed", counters[2].toDouble())
            putDouble("running", counters[3].toDouble())
            putDouble("retrievers", counters[4].toDouble())
        }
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
                // Double had no branch, so every one of them fell to the
                // `else` and arrived in JS as a *string*. `"1.00"` reads as
                // present, spreads over a numeric default, and kills the app on
                // the first `.toFixed` — a silent stringification is worse than
                // a dropped field, because the value looks fine in a log.
                is Double -> out.putDouble(key, value)
                is Number -> out.putDouble(key, value.toDouble())
                is String -> out.putString(key, value)
                // Anything else is a type this boundary does not know how to
                // carry. Stringifying it silently is what hid the Doubles, so
                // it is named instead: a consumer sees the type it got rather
                // than a plausible-looking string.
                else -> out.putString(key, "<unconvertible ${value.javaClass.simpleName}>")
            }
        }
        out.putString("error", lastMedia3Error)
        return out
    }

    private var lastMedia3Error: String = ""


    /**
     * Release everything when the React context goes away.
     *
     * A reload or a host teardown does not give JS a chance to release, and a
     * player outliving its context holds a codec and a surface the next one
     * needs.
     */
    override fun invalidate() {
        ThumbnailDecoder.releaseAll()
        media3?.release()
        media3 = null
        super.invalidate()
    }

    companion object {
        const val NAME = "PictorVideo"

        init { System.loadLibrary("pictor_video") }

        /** Implemented in `cpp/pictor_videosurface.cpp`. */
        @JvmStatic external fun nativeInstallVideoSurface(runtimePtr: Long): Boolean
    }
}
