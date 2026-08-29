package dev.pictor.video

import android.graphics.ImageFormat
import android.hardware.HardwareBuffer
import android.media.Image
import android.media.ImageReader
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.os.Handler
import android.os.HandlerThread
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

/**
 * Video decode: MediaCodec into an ImageReader, frames handed out as
 * AHardwareBuffer addresses.
 *
 * Two things this deliberately does NOT do, both learned from the Skia
 * binding's crash:
 *
 *  - Nothing here runs from a finalizer, a destructor or a GC callback.
 *    Everything is explicit and happens on [thread], a plain Java thread that
 *    is inherently JNI-attached. `~RNSkAndroidVideo` calling JNI from Hermes'
 *    GC thread is precisely the abort this design avoids by never owning
 *    native resources behind a garbage-collected wrapper.
 *  - Nothing decodes on the caller's thread. [seekTo] is asynchronous;
 *    the UI thread never waits on a decode loop.
 *
 * **Buffer ownership.** An [Image] acquired from the reader owns a
 * HardwareBuffer. We keep the Image alive in [held] keyed by a slot id, and
 * hand JS the buffer address. The Image is closed — and the buffer released —
 * only in [releaseFrame], [flush] or [release]. Every path that removes a slot
 * closes it exactly once; nothing else may.
 */
internal class VideoDecoder(
    private val extractor: MediaExtractor,
    private val trackIndex: Int,
    format: MediaFormat,
) {
    val width: Int = format.getInteger(MediaFormat.KEY_WIDTH)
    val height: Int = format.getInteger(MediaFormat.KEY_HEIGHT)
    val rotation: Int =
        if (format.containsKey(MediaFormat.KEY_ROTATION)) format.getInteger(MediaFormat.KEY_ROTATION) else 0
    val frameRate: Int =
        if (format.containsKey(MediaFormat.KEY_FRAME_RATE)) format.getInteger(MediaFormat.KEY_FRAME_RATE) else 0

    /**
     * Decoded frames waiting to be handed out. Bounded by the reader itself.
     *
     * The usage flag is not optional. Without `USAGE_GPU_SAMPLED_IMAGE` the
     * buffer is allocated for the codec's own consumption, and Skia's
     * `MakeImageFromNativeBuffer` throws "Failed to convert NativeBuffer to
     * SkImage" — the buffer exists and its address is valid, but nothing can
     * sample it. That overload is API 29, which is what sets this package's
     * floor.
     */
    private val reader: ImageReader = ImageReader.newInstance(
        width,
        height,
        ImageFormat.PRIVATE,
        MAX_IMAGES,
        HardwareBuffer.USAGE_GPU_SAMPLED_IMAGE,
    )

    private val codec: MediaCodec =
        MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME)!!)

    private val thread = HandlerThread("pictor-video-decode").apply { start() }
    private val handler = Handler(thread.looper)

    /**
     * Presentation times, in render order.
     *
     * `Image.timestamp` came back as 0 on this path, so every frame claimed to
     * belong at the start of the clip and none was ever chosen. The codec knows
     * the right answer at render time; ImageReader delivers in the same order,
     * so a FIFO pairs them without trusting a field whose units and origin are
     * not guaranteed.
     */
    private val pendingPts = ArrayDeque<Long>()

    /**
     * Slot id → the Image and the HardwareBuffer taken from it.
     *
     * **Both are owned.** `Image.getHardwareBuffer()` does not return a view; it
     * returns a new `HardwareBuffer` holding its own native reference, and the
     * caller must close it. Only the Image was being closed, so every frame
     * leaked one AHardwareBuffer reference — reclaimed eventually by the
     * finalizer, which is why the heap climbed steadily instead of exploding.
     *
     * The buffer is closed **after** the image, and only once JS has released
     * the lease, because Skia's imported SkImage references it until then.
     */
    private val held = HashMap<Int, Pair<Image, HardwareBuffer>>()
    private val nextSlot = AtomicInteger(1)

    /** Bumped by seek and release; frames from an older one are discarded. */
    @Volatile var generation: Int = 1; private set

    /**
     * The authoritative playhead, written by the audio clock through JS.
     *
     * Decoding is paced against this. Without it MediaCodec decodes the whole
     * file in a fraction of a second; the ImageReader holds [MAX_IMAGES]
     * buffers, so every frame but the last few is overwritten in the queue
     * before it can be taken, and playback shows the end of the clip while
     * audio is still near the start.
     */
    @Volatile var positionUs: Long = 0

    @Volatile private var inputDone = false
    @Volatile private var released = false
    @Volatile private var pendingSeekUs: Long = -1

    val decodedCount = AtomicLong(0)
    val droppedCount = AtomicLong(0)
    /** Times the pacing gate held the decoder, for diagnosing a stall. */
    val pacedCount = AtomicLong(0)

    /** Ownership ledgers. Each pair must be equal once a session is released. */
    val imagesAcquired = AtomicLong(0)
    val imagesClosed = AtomicLong(0)
    val buffersAcquired = AtomicLong(0)
    val buffersReleased = AtomicLong(0)
    val outputBuffersReleased = AtomicLong(0)

    /**
     * Isolation stage, for attributing memory growth to one layer at a time.
     *
     * 1 audio only — no video decode
     * 2 decode, release output without rendering — no ImageReader traffic
     * 3 acquire the Image and its buffer, close both immediately in native
     * 4+ hand frames to JS as normal; what JS does with them is its own stage
     */
    @Volatile var stage: Int = 5

    /**
     * Stages of the last seek, so a seek that shows nothing says where it
     * stopped instead of only that it failed.
     */
    @Volatile var seekTargetUs: Long = -1; private set
    @Volatile var seekApplied = false; private set
    @Volatile var seekInputFed = 0; private set
    @Volatile var seekFirstOutputPtsUs: Long = -1; private set
    /** Decode durations in microseconds, for the percentile report. */
    private val decodeSamples = ArrayList<Long>(4096)

    init {
        codec.configure(format, reader.surface, null, 0)
        codec.start()
    }

    /**
     * Keep the decoder fed. One Runnable, re-posted; never blocks a caller.
     *
     * Deliberately not the recursive `handler.post { … }` form, which allocates
     * a fresh closure and Message on every pass — hundreds of times a second
     * when the decoder is paced and doing nothing else.
     */
    private val loop = object : Runnable {
        override fun run() {
            if (released) return
            var delay = 0L
            try {
                delay = step()
            } catch (_: IllegalStateException) {
                // Codec flushed underneath us by a concurrent seek. The seek
                // re-primes the pipeline, so dropping this step is correct.
            }
            // Scheduled rather than spun. With nothing to do this loop ran flat
            // out and the Message traffic alone was measurable native growth.
            if (delay > 0) handler.postDelayed(this, delay) else handler.post(this)
        }
    }

    /**
     * Begin the loop. **Explicit, and called after construction.**
     *
     * Not from `init`. Kotlin initialises properties in declaration order, and
     * an `init` block that ran before `loop` was assigned posted a null
     * Runnable — the whole pipeline silently did nothing while every control
     * still reported success. Making the start a call the factory has to make
     * puts the ordering where it can be seen.
     */
    fun start() {
        if (!released) handler.post(loop)
    }

    /**
     * How far ahead of the playhead to decode.
     *
     * Measured against what the ring actually holds, not against what is fed.
     * Input is queued ahead of the playhead, but a frame then has to decode,
     * render into the reader, and be acquired — so the newest frame *available
     * to schedule* trails the fed position substantially. A 200 ms lead left
     * the ring with nothing newer than ~45 ms ahead of the clock, and no amount
     * of ring capacity helped because the frames did not exist yet.
     *
     * **The lead must not exceed what the ring can hold.** At 400 ms against a
     * ring of eight the ring evicted frames that had not been shown yet: half
     * of everything decoded was dropped and only ~12 distinct frames a second
     * reached the screen. Ten frames at 30fps against a ring of twelve leaves
     * room for the frames in flight, and was raised from six only after the
     * trace attributed lateness to the decoder rather than the scheduler.
     *
     * Since presentation times now come from the image itself, a reader
     * overflow no longer desynchronises the pairing — it only wastes work.
     */
    private val maxLeadUs = 320_000L

    /** Returns how long to wait before the next pass. Zero means immediately. */
    private fun step(): Long {
        // Stage 1: audio only. Nothing is fed, decoded or rendered.
        if (stage <= 1) return IDLE_SLEEP_MS
        val seek = pendingSeekUs
        if (seek >= 0) {
            pendingSeekUs = -1
            positionUs = seek
            lastQueuedPtsUs = seek
            applySeek(seek)
            return 0
        }

        // Pace against the clock. `lastQueuedPtsUs` is what has been fed in,
        // which leads what has been rendered, so this bounds the whole pipeline.
        //
        // Draining output while paced was tried and measured worse: p95 offset
        // 46 ms → 56 ms and max 125 ms → 306 ms, because the loop then spins at
        // full rate competing with the render thread. Gating both together is
        // the better of the two, and the remaining one frame of delivery
        // latency is accepted rather than traded for jitter.
        if (lastQueuedPtsUs - positionUs > maxLeadUs) {
            pacedCount.incrementAndGet()
            return PACING_SLEEP_MS
        }

        if (!inputDone) {
            val inputId = codec.dequeueInputBuffer(0)
            if (inputId >= 0) {
                val buffer = codec.getInputBuffer(inputId)!!
                val size = extractor.readSampleData(buffer, 0)
                if (size < 0) {
                    codec.queueInputBuffer(inputId, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                    inputDone = true
                } else {
                    val sampleTime = extractor.sampleTime
                    codec.queueInputBuffer(inputId, 0, size, sampleTime, 0)
                    lastQueuedPtsUs = sampleTime
                    extractor.advance()
                }
            }
        }

        val info = MediaCodec.BufferInfo()
        val startedAt = System.nanoTime()
        val outputId = codec.dequeueOutputBuffer(info, DEQUEUE_TIMEOUT_US)
        if (outputId >= 0) {
            // `render = true` pushes the frame into the ImageReader surface.
            // Its presentation time is carried on the BufferInfo, not the Image,
            // so it is recorded before the buffer is released to the surface.
            synchronized(pendingPts) { pendingPts.addLast(info.presentationTimeUs) }
            if (seekFirstOutputPtsUs < 0) seekFirstOutputPtsUs = info.presentationTimeUs
            // Stage 2 renders nothing, so the ImageReader never sees traffic.
            codec.releaseOutputBuffer(outputId, stage >= 3)
            outputBuffersReleased.incrementAndGet()
            decodedCount.incrementAndGet()
            synchronized(decodeSamples) {
                if (decodeSamples.size < MAX_SAMPLES) {
                    decodeSamples.add((System.nanoTime() - startedAt) / 1_000)
                }
            }
        }
        return 0
    }

    /**
     * A decoded frame, or null.
     *
     * The Image is retained until [releaseFrame]; the caller borrows only the
     * address. Returning the buffer address rather than the Image keeps the
     * ownership question answerable in one place — this class.
     */
    fun acquireFrame(): Frame? {
        if (released || stage <= 2) return null
        val image: Image = try {
            reader.acquireNextImage() ?: return null
        } catch (_: IllegalStateException) {
            // More images acquired than the reader allows: JS is not releasing.
            // Dropping is better than throwing into the render loop.
            return null
        }
        val buffer: HardwareBuffer? = image.hardwareBuffer
        if (buffer == null) {
            image.close()
            droppedCount.incrementAndGet()
            return null
        }
        val address = nativeBufferAddress(buffer)
        if (address == 0L) {
            // Nothing usable to hand across; keeping the Image would leak a
            // reader slot for a frame that can never be drawn.
            image.close()
            droppedCount.incrementAndGet()
            return null
        }
        // Presentation time, with **zero treated as a value and not as
        // "missing"**. `Image.timestamp` is 0 for a frame at media time zero,
        // which is exactly the frame a seek-to-start must show — an earlier
        // `if (stamped > 0)` sent that one frame down the fallback path and a
        // seek to 0 kept the previous picture on screen while every readout
        // claimed success.
        //
        // Availability is therefore decided once, explicitly: until this
        // decoder has seen a non-zero stamp it cannot know whether the source
        // provides them, so it uses the FIFO — which is exact at stream start,
        // where the queue was just flushed and nothing has been discarded. From
        // the first non-zero stamp onwards the stamps are authoritative,
        // including when they are legitimately zero.
        val stamped = image.timestamp
        if (stamped != 0L) timestampsUsable = true

        val fifoPts = synchronized(pendingPts) {
            // Re-align before pairing. The FIFO gains an entry per *rendered*
            // frame, but the reader silently discards frames when its queue is
            // full, so the two drift apart and old timestamps get paired with
            // new images.
            while (pendingPts.size > MAX_IMAGES) pendingPts.removeFirst()
            pendingPts.removeFirstOrNull()
        }

        val ptsUs: Long
        if (timestampsUsable) {
            ptsSource = "image"
            ptsUs = stamped / 1_000
        } else {
            ptsSource = "fifo"
            ptsUs = fifoPts ?: 0L
        }

        // One slot, one insert, one release point. A previous revision took a
        // second slot on the fast path and inserted the same image under both,
        // returning only one — leaking a full-resolution buffer per frame and
        // starving the reader.
        imagesAcquired.incrementAndGet()
        buffersAcquired.incrementAndGet()
        if (stage == 3) {
            // Stage 3: prove the acquire/close pair alone is balanced, without
            // Skia ever seeing the buffer.
            runCatching { image.close() }
            imagesClosed.incrementAndGet()
            runCatching { buffer.close() }
            buffersReleased.incrementAndGet()
            return null
        }
        val slot = nextSlot.getAndIncrement()
        synchronized(held) { held[slot] = image to buffer }
        return Frame(slot, address, ptsUs, generation, width, height)
    }

    @Volatile var lastQueuedPtsUs: Long = 0; private set
    /** Which timestamp source the last frame used, for the diagnostics row. */
    @Volatile var ptsSource: String = "none"; private set
    /** Whether this source provides image timestamps at all. Zero is a value. */
    @Volatile private var timestampsUsable = false

    /** Hand one frame back. Idempotent: an unknown slot is not an error. */
    fun releaseFrame(slot: Int) {
        val entry = synchronized(held) { held.remove(slot) } ?: return
        closeEntry(entry)
    }

    /** The one place a lease is torn down. Image first, then its buffer. */
    private fun closeEntry(entry: Pair<Image, HardwareBuffer>) {
        runCatching { entry.first.close() }
        imagesClosed.incrementAndGet()
        runCatching { entry.second.close() }
        buffersReleased.incrementAndGet()
    }

    /**
     * Seek, asynchronously.
     *
     * The generation is bumped **here, synchronously**, so that every frame
     * already decoded or in flight is stale the instant the caller returns —
     * before any of them can be drawn. The decode work happens on [thread].
     */
    fun seekTo(positionUs: Long) {
        seekTargetUs = positionUs
        seekApplied = false
        seekInputFed = 0
        seekFirstOutputPtsUs = -1
        generation += 1
        flush()
        pendingSeekUs = positionUs
    }

    private fun applySeek(positionUs: Long) {
        extractor.seekTo(positionUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
        codec.flush()
        codec.start()
        inputDone = false
        seekApplied = true
        // Decode forward to the target without rendering, so the first frame
        // shown after a seek is the requested one rather than the keyframe
        // before it. Bounded so a corrupt file cannot spin here forever.
        var guard = 0
        val info = MediaCodec.BufferInfo()
        while (guard++ < MAX_SEEK_FRAMES) {
            val inputId = codec.dequeueInputBuffer(DEQUEUE_TIMEOUT_US)
            if (inputId >= 0) {
                val buffer = codec.getInputBuffer(inputId)!!
                val size = extractor.readSampleData(buffer, 0)
                if (size < 0) {
                    codec.queueInputBuffer(inputId, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                    inputDone = true
                    break
                }
                val sampleTime = extractor.sampleTime
                codec.queueInputBuffer(inputId, 0, size, sampleTime, 0)
                lastQueuedPtsUs = sampleTime
                seekInputFed += 1
                extractor.advance()
                if (sampleTime >= positionUs) break
            }
            val outputId = codec.dequeueOutputBuffer(info, DEQUEUE_TIMEOUT_US)
            if (outputId >= 0) {
                // Discard: these precede the seek target.
                codec.releaseOutputBuffer(outputId, false)
            }
        }
    }

    /** Drop everything currently held. Callers must have bumped the generation. */
    fun flush() {
        synchronized(pendingPts) { pendingPts.clear() }
        val entries = synchronized(held) {
            val all = held.values.toList()
            held.clear()
            all
        }
        for (entry in entries) closeEntry(entry)
        droppedCount.addAndGet(entries.size.toLong())
        // Drain whatever the reader still holds. These were never handed out,
        // so they own no separate buffer reference.
        while (true) {
            val image = try { reader.acquireNextImage() } catch (_: IllegalStateException) { null } ?: break
            image.close()
            imagesAcquired.incrementAndGet()
            imagesClosed.incrementAndGet()
        }
    }

    /** Live size of the handle map — a leak here is a lease never returned. */
    fun heldCount(): Int = synchronized(held) { held.size }

    fun decodePercentiles(): LongArray {
        val copy = synchronized(decodeSamples) { decodeSamples.toLongArray() }
        if (copy.isEmpty()) return longArrayOf(0, 0, 0, 0)
        copy.sort()
        fun at(q: Double) = copy[minOf(copy.size - 1, (q * copy.size).toInt())]
        return longArrayOf(at(0.50), at(0.90), at(0.95), at(0.99))
    }

    /**
     * Explicit teardown, on the decode thread.
     *
     * Ordered so nothing outlives what it points into: stop feeding, release
     * every borrowed buffer, then the codec, reader and extractor. The thread
     * is quit last, and only after the work posted to it has run.
     */
    fun release() {
        if (released) return
        released = true
        generation += 1
        val done = java.util.concurrent.CountDownLatch(1)
        handler.post {
            try {
                flush()
                runCatching { codec.stop() }
                runCatching { codec.release() }
                runCatching { reader.close() }
                runCatching { extractor.release() }
            } finally {
                done.countDown()
            }
        }
        // Bounded: a wedged codec must not hang the caller for ever.
        done.await(RELEASE_TIMEOUT_MS, java.util.concurrent.TimeUnit.MILLISECONDS)
        thread.quitSafely()
    }

    /**
     * A borrowed buffer.
     *
     * [address] is an `AHardwareBuffer*`, valid only while this decoder still
     * holds the owning Image — that is, until [releaseFrame] is called with
     * [slot]. It crosses to JS as a decimal string and becomes a BigInt there.
     */
    internal data class Frame(
        val slot: Int,
        val address: Long,
        val ptsUs: Long,
        val generation: Int,
        val width: Int,
        val height: Int,
    )

    private companion object {
        init { System.loadLibrary("pictor_video") }

        /** Implemented in `cpp/pictor_video.cpp`; Java cannot get this address. */
        @JvmStatic external fun nativeBufferAddress(buffer: HardwareBuffer): Long

        /**
         * Deeper than everything JS can hold at once.
         *
         * Must stay comfortably above the JS ring's capacity plus what a single
         * tick can drain, or `acquireNextImage` fails with "tried to acquire
         * more than maxImages buffers", decoding stalls and nothing draws.
         * Twelve against a ring of eight.
         */
        const val MAX_IMAGES = 16
        const val DEQUEUE_TIMEOUT_US = 2_000L
        const val MAX_SEEK_FRAMES = 600
        const val MAX_SAMPLES = 20_000
        const val RELEASE_TIMEOUT_MS = 1_500L
        /**
         * Wait when the decoder is far enough ahead.
         *
         * Short on purpose. A 16 ms wait made frames arrive in clumps — the
         * decoder woke, burst several frames, and waited again — so the ring
         * saw two or three at once and the offset oscillated by a frame either
         * way. Waking more often delivers frames evenly.
         */
        const val PACING_SLEEP_MS = 4L

        /** Wait when there is nothing to do at all, as in stage 1. */
        const val IDLE_SLEEP_MS = 16L
    }
}
