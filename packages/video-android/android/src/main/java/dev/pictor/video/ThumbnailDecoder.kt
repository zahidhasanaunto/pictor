package dev.pictor.video

import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.net.Uri
import java.io.ByteArrayOutputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.atomic.AtomicLong

/**
 * Still frames for the timeline strip.
 *
 * `MediaMetadataRetriever`, not a second `ExoPlayer`: a retriever opens a source
 * once and seeks around it cheaply, while a player instance per strip would
 * hold a codec, a surface and a buffer pool for something that draws a 64-pixel
 * square. The playback path is untouched by any of this — one retriever per
 * source, on a background pool, and the presentation surface never hears about
 * it.
 *
 * **Cancellation is real, not advisory.** A strip that scrolls fast abandons
 * far more requests than it uses. Each request is a `Future` that the JS side
 * can cancel by token, and a cancelled one stops before it decodes rather than
 * decoding and discarding.
 *
 * Retrievers are pooled per source and closed explicitly. Nothing here is
 * reachable from a finalizer.
 */
internal object ThumbnailDecoder {

    /**
     * Two threads.
     *
     * Enough to keep decoding while one request waits on I/O, few enough that a
     * scroll cannot start twenty concurrent seeks and starve the player's own
     * threads — which share the same cores as the thing the user is watching.
     */
    private val pool = Executors.newFixedThreadPool(2) { runnable ->
        Thread(runnable, "pictor-thumbs").apply { isDaemon = true }
    }

    private val retrievers = ConcurrentHashMap<String, MediaMetadataRetriever>()
    private val running = ConcurrentHashMap<Long, Future<*>>()
    private val results = ConcurrentHashMap<Long, String>()
    private val failures = ConcurrentHashMap<Long, String>()
    private val nextToken = AtomicLong(1)

    @Volatile var decoded: Long = 0; private set
    @Volatile var cancelled: Long = 0; private set
    @Volatile var failed: Long = 0; private set

    /**
     * Start a decode. Returns a token to poll or cancel with.
     *
     * Deliberately not a Promise across the bridge. A strip issues and abandons
     * requests in bursts, and a rejected Promise per abandoned request is both
     * noisy and hard to cancel; a token the caller owns makes "stop this one"
     * expressible.
     */
    @JvmStatic
    fun request(uri: String, sourceTimeUs: Long, widthPx: Int, context: android.content.Context): Long {
        val token = nextToken.getAndIncrement()
        val future = pool.submit {
            if (Thread.currentThread().isInterrupted) return@submit
            val bitmap = runCatching { decode(uri, sourceTimeUs, widthPx, context) }
                .getOrElse { error ->
                    failures[token] = error.message ?: error.toString()
                    failed += 1
                    null
                }
            if (bitmap == null) {
                running.remove(token)
                return@submit
            }
            if (Thread.currentThread().isInterrupted) {
                bitmap.recycle()
                running.remove(token)
                return@submit
            }
            // A data URI, because the renderer builds its own image from bytes
            // and this way the adapter never holds a decoded frame the JS side
            // might also be holding. The strip's images are small by
            // construction — a 64px thumbnail is a few kilobytes.
            results[token] = encode(bitmap)
            bitmap.recycle()
            decoded += 1
            running.remove(token)
        }
        running[token] = future
        return token
    }

    /** Stop a request. Interrupts it if it has started. */
    @JvmStatic
    fun cancel(token: Long) {
        val future = running.remove(token) ?: return
        if (future.cancel(true)) cancelled += 1
        results.remove(token)
        failures.remove(token)
    }

    /** The result, or null while it is still running. Consumes it. */
    @JvmStatic
    fun take(token: Long): String? = results.remove(token)

    /** Why a request failed, or null. Consumes it. */
    @JvmStatic
    fun takeError(token: Long): String? = failures.remove(token)

    /** Whether a token is still being worked on. */
    @JvmStatic
    fun isRunning(token: Long): Boolean = running.containsKey(token)

    private fun decode(
        uri: String,
        sourceTimeUs: Long,
        widthPx: Int,
        context: android.content.Context,
    ): Bitmap? {
        val retriever = retrievers.getOrPut(uri) {
            MediaMetadataRetriever().apply {
                val parsed = Uri.parse(uri)
                if (parsed.scheme == "http" || parsed.scheme == "https") {
                    setDataSource(uri, HashMap())
                } else {
                    setDataSource(context, parsed)
                }
            }
        }
        // OPTION_CLOSEST_SYNC, not OPTION_CLOSEST: a strip wants speed and
        // approximate times, and exact-frame extraction decodes every frame
        // from the previous keyframe forward — seconds of work for one 64px
        // square.
        val full = retriever.getFrameAtTime(sourceTimeUs, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
            ?: return null
        if (full.width <= widthPx) return full
        val height = (full.height.toLong() * widthPx / full.width).toInt().coerceAtLeast(1)
        val scaled = Bitmap.createScaledBitmap(full, widthPx, height, true)
        if (scaled !== full) full.recycle()
        return scaled
    }

    private fun encode(bitmap: Bitmap): String {
        val bytes = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.JPEG, 70, bytes)
        return android.util.Base64.encodeToString(bytes.toByteArray(), android.util.Base64.NO_WRAP)
    }

    /** Close the retriever for one source. Explicit; never from a finalizer. */
    @JvmStatic
    fun releaseSource(uri: String) {
        retrievers.remove(uri)?.let { runCatching { it.release() } }
    }

    /** Close everything. Called when the editor goes away. */
    @JvmStatic
    fun releaseAll() {
        for (future in running.values) future.cancel(true)
        running.clear()
        results.clear()
        failures.clear()
        for (retriever in retrievers.values) runCatching { retriever.release() }
        retrievers.clear()
    }

    /** decoded, cancelled, failed, running, open retrievers. */
    @JvmStatic
    fun counters(): LongArray =
        longArrayOf(decoded, cancelled, failed, running.size.toLong(), retrievers.size.toLong())
}
