package dev.pictor.video

import android.content.Context
import android.os.Handler
import android.os.Looper
import androidx.media3.common.Effect
import androidx.media3.common.MediaItem
import androidx.media3.common.util.UnstableApi
import androidx.media3.transformer.Composition
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.EditedMediaItemSequence
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.Effects
import androidx.media3.transformer.Transformer
import com.google.common.collect.ImmutableList
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

/**
 * The V3.3 Transformer–Skia GL interoperability **gate**.
 *
 * Not an exporter. It encodes one media item to an adapter-private temporary
 * file and reports what came out, so the question "can Skia draw inside
 * Transformer's frame processor without changing the picture" can be answered
 * with measurements instead of an opinion. Nothing here maps a `VideoProject`,
 * and nothing here is reachable from `VideoExporter`.
 *
 * ## Two runs, in this order, always
 *
 * **Vanilla first.** A Transformer run with no effect establishes what the codec
 * alone does to the picture — decode, re-encode and mux are lossy, and a
 * comparison threshold chosen after seeing the Skia output would be a threshold
 * chosen to pass. The floor is measured, frozen, and only then is the effect
 * run evaluated against it.
 *
 * That run must be forced to **re-encode**. Left alone, Transformer transmuxes a
 * source it does not need to touch — it finished in 400 ms, produced a 630 KB
 * file against the effect run's 2.4 MB, and reported no colour information at
 * all, because nothing was decoded. A transmux is a byte copy: its codec noise
 * is zero, and a threshold frozen from it would declare every real difference a
 * failure. `setTransmuxVideo(false)` is what makes the baseline a baseline.
 *
 * ## Audio
 *
 * **Audio is copied through unmodified**, by not asking Transformer to do
 * anything with it. This gate is about video frames; speed, mixing and pitch are
 * V3.5 and are deliberately absent. A run whose input has no audio track simply
 * has none in its output, which the metadata check reports rather than assumes.
 *
 * ## Destination
 *
 * Adapter-private and temporary: `context.cacheDir`, deleted by
 * [releaseTemporary]. `VideoExportSpec.destination` is a V3.6 decision and is
 * not being pre-empted by a gate.
 */
@UnstableApi
internal class ExportGate(private val context: Context) {

    /** What one run produced. Numbers and strings only — Media3 stops here. */
    data class Outcome(
        val ok: Boolean,
        val uri: String,
        val error: String,
        /** Wall time from `start` to the callback, in milliseconds. */
        val elapsedMs: Long,
        val fileBytes: Long,
        val durationMs: Long,
        val width: Int,
        val height: Int,
        /** Frames the encoder reported writing. */
        val videoFrameCount: Int,
        val hasAudio: Boolean,
        val videoMimeType: String,
        val audioMimeType: String,
        val colorInfo: String,
        /** `glGetError` values seen inside the effect, joined. Empty is the pass. */
        val glErrors: String,
        /** Frames the effect saw. Zero on a vanilla run. */
        val effectFrames: Long,
        /** Presentation timestamps in, joined — to compare against what came out. */
        val effectTimestampsUs: String,
        /** Where Transformer ran the effect: context, thread, and any changes. */
        val boundary: String,
        /** Native heap allocated after the run, in bytes. */
        val nativeHeapBytes: Long,
        /** Java heap in use after the run, in bytes. */
        val javaHeapBytes: Long,
        /** The thread `run` was called on, so single-thread access is checkable. */
        val callerThread: String,
    )

    private val main = Handler(Looper.getMainLooper())

    /**
     * Files this gate created, so a caller can prove it left none behind.
     *
     * A failed run must leave no partial file. Transformer writes to the path it
     * was given as it goes, so the path is remembered before the run starts and
     * deleted when the run fails.
     */
    private val created = mutableListOf<File>()

    /** Runs so far. With [releaseCount], shows resources plateau across repeats. */
    private val runs = AtomicLong(0)
    private val releases = AtomicLong(0)

    fun runCount(): Long = runs.get()
    fun releaseCount(): Long = releases.get()

    /**
     * Encode `uri` once.
     *
     * `withSkia` selects the effect chain: empty for the vanilla baseline, and
     * the pass-through Skia effect for the gate itself. Blocking, with a
     * timeout, because a gate that hangs is a gate that reports nothing.
     */
    /**
     * Run a **validated scene** through the same Transformer path.
     *
     * Everything is checked before Transformer starts, so a rejected scene costs
     * no encoder, no GL thread and no partial file.
     */
    fun runScene(uri: String, sceneJson: String, timeoutSeconds: Long = 120): Outcome {
        val (program, invalid) = SceneProgram.parse(sceneJson)
        if (program == null) {
            // Counted as a run so runs and releases stay equal: a caller proving
            // resources balance must see refusals in the tally too.
            runs.incrementAndGet()
            releases.incrementAndGet()
            return failed("scene rejected: ${invalid?.reason ?: "unknown"}", 0, Thread.currentThread().name)
        }
        return run(uri, true, timeoutSeconds, program)
    }

    private fun failed(error: String, elapsedMs: Long, callerThread: String) = Outcome(
        ok = false,
        uri = "",
        error = error,
        elapsedMs = elapsedMs,
        fileBytes = 0,
        durationMs = 0,
        width = 0,
        height = 0,
        videoFrameCount = 0,
        hasAudio = false,
        videoMimeType = "",
        audioMimeType = "",
        colorInfo = "",
        glErrors = "",
        effectFrames = 0,
        effectTimestampsUs = "",
        boundary = "",
        nativeHeapBytes = android.os.Debug.getNativeHeapAllocatedSize(),
        javaHeapBytes = Runtime.getRuntime().let { it.totalMemory() - it.freeMemory() },
        callerThread = callerThread,
    )

    fun run(
        uri: String,
        withSkia: Boolean,
        timeoutSeconds: Long = 120,
        program: SceneProgram? = null,
    ): Outcome {
        runs.incrementAndGet()
        val callerThread = Thread.currentThread().name
        val output = File.createTempFile("pictor-gate-", ".mp4", context.cacheDir)
        synchronized(created) { created.add(output) }

        val startedNs = System.nanoTime()
        val latch = CountDownLatch(1)
        var result: ExportResult? = null
        var failure: ExportException? = null
        val probe = if (withSkia) SkiaPassThroughEffect(program) else null

        main.post {
            val effects: ImmutableList<Effect> =
                if (probe == null) ImmutableList.of() else ImmutableList.of(probe as Effect)
            val item = EditedMediaItem.Builder(MediaItem.fromUri(uri))
                // Audio untouched: this gate is about video frames.
                .setEffects(Effects(ImmutableList.of(), effects))
                .build()
            val composition = Composition.Builder(EditedMediaItemSequence.Builder(item).build())
                // Force the decode/encode round trip even with no effect, so the
                // vanilla run measures the codec rather than a byte copy.
                .setTransmuxVideo(false)
                .build()
            val transformer = Transformer.Builder(context)
                .addListener(object : Transformer.Listener {
                    override fun onCompleted(composition: Composition, exportResult: ExportResult) {
                        result = exportResult
                        latch.countDown()
                    }

                    override fun onError(
                        composition: Composition,
                        exportResult: ExportResult,
                        exportException: ExportException,
                    ) {
                        failure = exportException
                        latch.countDown()
                    }
                })
                .build()
            runCatching { transformer.start(composition, output.absolutePath) }
                .onFailure {
                    failure = ExportException.createForUnexpected(RuntimeException(it))
                    latch.countDown()
                }
        }

        val finished = latch.await(timeoutSeconds, TimeUnit.SECONDS)
        val elapsedMs = (System.nanoTime() - startedNs) / 1_000_000
        val ok = finished && failure == null && result != null

        if (!ok) {
            // A failed gate leaves no partial file. Transformer writes as it
            // goes, so there usually *is* one by now.
            runCatching { output.delete() }
            synchronized(created) { created.remove(output) }
            probe?.release()
            releases.incrementAndGet()
            return Outcome(
                ok = false,
                uri = "",
                error = when {
                    !finished -> "timeout after ${timeoutSeconds}s"
                    failure != null -> "${failure!!.errorCode}: ${failure!!.message}"
                    else -> "no result"
                },
                elapsedMs = elapsedMs,
                fileBytes = 0,
                durationMs = 0,
                width = 0,
                height = 0,
                videoFrameCount = 0,
                hasAudio = false,
                videoMimeType = "",
                audioMimeType = "",
                colorInfo = "",
                glErrors = probe?.glErrors() ?: "",
                effectFrames = probe?.frameCount() ?: 0,
                effectTimestampsUs = probe?.timestamps() ?: "",
                boundary = probe?.boundary() ?: "",
                nativeHeapBytes = android.os.Debug.getNativeHeapAllocatedSize(),
                javaHeapBytes = Runtime.getRuntime().let { it.totalMemory() - it.freeMemory() },
                callerThread = callerThread,
            )
        }

        val r = result!!
        val outcome = Outcome(
            ok = true,
            // Scheme and nothing else at this boundary; the caller gets a path
            // it already owns.
            uri = output.absolutePath,
            error = "",
            elapsedMs = elapsedMs,
            fileBytes = output.length(),
            durationMs = r.durationMs,
            width = r.width,
            height = r.height,
            videoFrameCount = r.videoFrameCount,
            hasAudio = r.audioMimeType != null,
            videoMimeType = r.videoMimeType ?: "",
            audioMimeType = r.audioMimeType ?: "",
            colorInfo = r.colorInfo?.toString() ?: "",
            glErrors = probe?.glErrors() ?: "",
            effectFrames = probe?.frameCount() ?: 0,
            effectTimestampsUs = probe?.timestamps() ?: "",
            boundary = probe?.boundary() ?: "",
            nativeHeapBytes = android.os.Debug.getNativeHeapAllocatedSize(),
            javaHeapBytes = Runtime.getRuntime().let { it.totalMemory() - it.freeMemory() },
            callerThread = callerThread,
        )
        // The effect's own resources go exactly once, whether or not it ran.
        probe?.release()
        releases.incrementAndGet()
        return outcome
    }

    /** Delete every temporary this gate still owns. Idempotent. */
    fun releaseTemporary(): Int {
        val gone: Int
        synchronized(created) {
            gone = created.count { runCatching { it.delete() }.getOrDefault(false) }
            created.clear()
        }
        return gone
    }
}
