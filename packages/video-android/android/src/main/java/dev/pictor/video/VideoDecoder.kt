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
 * **Asynchronous callback mode.** MediaCodec delivers input and output
 * availability on [thread]; nothing polls. That separation is the whole point
 * of this design:
 *
 * - `onInputBufferAvailable` feeds only while inside the bounded decode lead.
 *   When the lead is reached the buffer index is **retained**, not dropped, and
 *   fed the moment the clock moves on.
 * - `onOutputBufferAvailable` releases the decoded frame to the ImageReader
 *   **immediately and unconditionally**, whether or not input is paced.
 *
 * The previous polling loop gated both together, so being far enough ahead on
 * input also stopped delivering frames that were already decoded. The per-tick
 * trace showed the consequence precisely: decoder lateness of exactly one
 * frame, never more, on ~12% of ticks. That was a property of the loop, not of
 * the platform.
 *
 * Two further rules, both learned the hard way:
 *
 * - Nothing here runs from a finalizer, destructor or GC callback. Everything
 *   is explicit and happens on [thread], a plain Java thread that is inherently
 *   JNI-attached.
 * - **One thread touches the codec.** Seek, flush and release are posted to
 *   [thread] rather than run by the caller, so no second thread manipulates the
 *   codec while callbacks are in flight.
 *
 * **Buffer ownership.** An [Image] acquired from the reader owns a
 * `HardwareBuffer`, and `Image.getHardwareBuffer()` returns a *separate* owned
 * reference. Both are kept in [held] and both are closed in exactly one place.
 */
/**
 * The decode half of a presentation lane. **Lives as long as its lane.**
 *
 * Sessions bind to it and unbind from it; it is not rebuilt per source. That is
 * not tidiness, it is the whole point: an `ImageReader`'s buffers belong to the
 * `Surface`'s `BufferQueue`, and the queue frees its slots when the *producer*
 * disconnects. Keeping the reader alive while replacing the `MediaCodec` was
 * measured and reuses nothing — five sessions produced forty-five distinct
 * buffer addresses out of one never-closed reader. Holding the codec's
 * connection open is what keeps the addresses, and therefore what lets the
 * imported `SkImage`s be reused instead of re-imported into a `dispose()` that
 * does nothing.
 */
internal class VideoDecoder(
    /** The lane this belongs to. Its reader and buffers outlive every session. */
    private val lane: PresentationLane,
) {
    val poolSize get() = lane.poolSize
    private lateinit var extractor: MediaExtractor
    private var trackIndex: Int = -1
    var width: Int = 0; private set
    var height: Int = 0; private set
    var rotation: Int = 0; private set
    var frameRate: Int = 0; private set
    /** The format the codec is configured for, or null before the first bind. */
    private var configuredFor: String? = null
    @Volatile private var bound = false

    /** The lane's reader. Borrowed for this session, never closed here. */
    private val reader: ImageReader get() = lane.reader()

    /** Which lane and which incarnation of it, so the renderer can key on it. */
    val laneId: Int get() = lane.id
    val laneGeneration: Int get() = lane.generation

    private lateinit var codec: MediaCodec

    private val thread = HandlerThread("pictor-video-decode").apply { start() }
    private val handler = Handler(thread.looper)

    /**
     * Presentation times in render order, as a fallback.
     *
     * `Image.timestamp` is authoritative once the source has been seen to
     * provide one; until then this pairs frames with times, and it is exact at
     * stream start where the queue was just flushed.
     */
    private val pendingPts = ArrayDeque<Long>()

    /** Slot id → the Image and the HardwareBuffer taken from it. Both owned. */
    private val held = HashMap<Int, HeldFrame>()

    /**
     * A borrowed frame.
     *
     * [laneOwnsBuffer] when the lane pinned this buffer: the session closes the
     * `Image` but must leave the `HardwareBuffer` alone, because the whole
     * point of pinning is that the allocation outlives every session.
     */
    private data class HeldFrame(
        val image: Image,
        val buffer: HardwareBuffer,
        val laneOwnsBuffer: Boolean,
    )
    private val nextSlot = AtomicInteger(1)

    /**
     * Input buffer indices held back by pacing.
     *
     * Retained rather than dropped: an index handed to us is ours until it is
     * queued, and discarding it would starve the codec. Drained as soon as the
     * clock advances past the gate. Touched only on [thread].
     */
    private val retainedInput = ArrayDeque<Long>()

    /**
     * Bumped whenever the codec is flushed.
     *
     * An input index belongs to the codec generation that issued it; after a
     * flush the codec has taken it back, and queueing it is fatal.
     */
    @Volatile private var codecEpoch = 0

    /** Bumped by seek and release; frames from an older one are discarded. */
    @Volatile var generation: Int = 1; private set

    @Volatile private var inputDone = false
    @Volatile private var released = false
    @Volatile private var started = false

    @Volatile var lastQueuedPtsUs: Long = 0; private set
    @Volatile var ptsSource: String = "none"; private set
    @Volatile private var timestampsUsable = false
    @Volatile var lastError: String = ""; private set

    /** Frames before this are discarded after a seek rather than rendered. */
    @Volatile private var discardBeforeUs: Long = Long.MIN_VALUE

    /**
     * The authoritative playhead, written by the audio clock through JS.
     *
     * Input pacing is measured against this. **Output delivery is not.**
     */
    @Volatile var positionUs: Long = 0
        set(value) {
            field = value
            // The input gate may just have opened. Drain on the codec's thread.
            // Redundant with the gate re-check, and kept because a host that
            // does drive the position should not wait for the next tick.
            if (!released && started) handler.post(housekeeping)
        }

    /** Most images held simultaneously, over the decoder's life. */
    val peakHeld = java.util.concurrent.atomic.AtomicInteger(0)

    val decodedCount = AtomicLong(0)
    val droppedCount = AtomicLong(0)
    val pacedCount = AtomicLong(0)
    val imagesAcquired = AtomicLong(0)
    val imagesClosed = AtomicLong(0)
    val buffersAcquired = AtomicLong(0)
    val buffersReleased = AtomicLong(0)
    val outputBuffersReleased = AtomicLong(0)

    /**
     * Output released while the input gate was shut.
     *
     * The proof that the two halves are decoupled. Under the old polling loop
     * this would be zero by construction; a healthy async pipeline shows a
     * large share of output delivered while input is paced.
     */
    val outputWhilePaced = AtomicLong(0)
    val inputCallbacks = AtomicLong(0)
    val outputCallbacks = AtomicLong(0)

    /** Codec output released → image acquired, summed for a mean. */
    val acquireLatencySumNs = AtomicLong(0)
    val acquireLatencyCount = AtomicLong(0)
    @Volatile private var lastRenderNanos: Long = 0

    /** Decode durations in microseconds, for the percentile report. */
    private val decodeSamples = ArrayList<Long>(4096)

    /** Seek stages, so a seek that shows nothing says where it stopped. */
    @Volatile var seekTargetUs: Long = -1; private set
    @Volatile var seekApplied = false; private set
    @Volatile var seekInputFed = 0; private set
    @Volatile var seekFirstOutputPtsUs: Long = -1; private set

    /** Isolation stage. Debug-only; production always runs the full path. */
    @Volatile var stage: Int = 5

    /**
     * The native ready queue.
     *
     * Descriptors only — this side keeps the Image and HardwareBuffer. The
     * queue is what the UI runtime reads, so acquisition no longer waits for a
     * JS tick to ask for it.
     */
    var session: Long = 0L; private set

    /**
     * Housekeeping on the decode thread: reopen the input gate, and give the
     * renderer's finished buffers back to the reader.
     *
     * **This must be self-rearming, and that is not an optimisation.** Both
     * jobs were previously triggered only from the codec's output callback and
     * the reader's image callback — that is, only when a frame flows. Each is
     * therefore downstream of the very thing it unblocks, and the pipeline has
     * two ways to latch shut for good:
     *
     * - Pacing retains an input buffer, so no input is fed, so no output
     *   arrives, so nothing notices the playhead moving past the gate.
     * - The renderer retires slots on the UI runtime, but only this thread may
     *   close an `Image`. With no output callback there is no drain, the
     *   producer runs out of free buffers, and there is no output again.
     *
     * Before this, a clip decoded fifteen frames and stopped while audio ran
     * on to nine seconds.
     *
     * DECISION: a timer rather than an upcall from the UI runtime. Signalling
     * from the worklet would mean JNI from a thread we do not own, against the
     * rule that native cleanup stays on an attached thread we control. The tick
     * runs only while work is outstanding and stops on its own.
     */
    private val housekeeping = object : Runnable {
        override fun run() {
            if (released || !started) return
            drainRetainedInput()
            drainRetired()
            if (retainedInput.isNotEmpty() || heldCount() > 0) {
                handler.postDelayed(this, GATE_RECHECK_MS)
            }
        }
    }

    /** Arm housekeeping, coalescing so many events queue one timer. */
    private fun armHousekeeping() {
        if (released || !started) return
        handler.removeCallbacks(housekeeping)
        handler.postDelayed(housekeeping, GATE_RECHECK_MS)
    }

    private val callback = object : MediaCodec.Callback() {
        override fun onInputBufferAvailable(codec: MediaCodec, index: Int) {
            if (released) return
            inputCallbacks.incrementAndGet()
            if (stage <= 1 || inputDone) return
            if (isPaced()) {
                pacedCount.incrementAndGet()
                // Tagged with the epoch, so a flush in between discards it
                // rather than queueing an index the codec has taken back.
                retainedInput.addLast(pack(codecEpoch, index))
                armHousekeeping()
                return
            }
            feed(index)
        }

        override fun onOutputBufferAvailable(
            codec: MediaCodec,
            index: Int,
            info: MediaCodec.BufferInfo,
        ) {
            if (released) return
            outputCallbacks.incrementAndGet()
            // **Unconditional.** Never gated on input pacing: a frame that is
            // already decoded belongs in the reader now, whatever the input
            // side is doing.
            if (isPaced()) outputWhilePaced.incrementAndGet()

            val eos = info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0
            val render = stage >= 3 && info.size > 0 && info.presentationTimeUs >= discardBeforeUs
            val startedAt = System.nanoTime()
            if (render) {
                synchronized(pendingPts) { pendingPts.addLast(info.presentationTimeUs) }
                if (seekFirstOutputPtsUs < 0) seekFirstOutputPtsUs = info.presentationTimeUs
                decodedCount.incrementAndGet()
            }
            runCatching { codec.releaseOutputBuffer(index, render) }
            if (render) lastRenderNanos = System.nanoTime()
            outputBuffersReleased.incrementAndGet()
            if (render) {
                synchronized(decodeSamples) {
                    if (decodeSamples.size < MAX_SAMPLES) {
                        decodeSamples.add((System.nanoTime() - startedAt) / 1_000)
                    }
                }
            }
            if (eos) inputDone = true
            drainRetired()
        }

        override fun onOutputFormatChanged(codec: MediaCodec, format: MediaFormat) {
            // Output size is fixed by the ImageReader, so a mid-stream change
            // is recorded rather than acted on — silently ignoring it would
            // hide a source whose resolution actually changed.
            val w = if (format.containsKey(MediaFormat.KEY_WIDTH)) format.getInteger(MediaFormat.KEY_WIDTH) else width
            val h = if (format.containsKey(MediaFormat.KEY_HEIGHT)) format.getInteger(MediaFormat.KEY_HEIGHT) else height
            if (w != width || h != height) {
                lastError = "format changed to ${w}x$h; reader is fixed at ${width}x$height"
            }
        }

        override fun onError(codec: MediaCodec, error: MediaCodec.CodecException) {
            lastError = "codec: ${error.diagnosticInfo}"
        }
    }

    /**
     * Attach a source. Reconfigures the codec only when it has to.
     *
     * A matching format is flushed rather than reconfigured, so the codec never
     * disconnects from the lane's `Surface` and the buffer queue keeps its
     * slots. A different format forces `reset()` + `configure()`, which
     * reallocates — bounded by distinct formats, not by sessions — and bumps
     * the lane's generation so the renderer drops images describing the old
     * buffers.
     */
    fun bind(source: MediaExtractor, track: Int, format: MediaFormat) {
        extractor = source
        trackIndex = track
        width = format.getInteger(MediaFormat.KEY_WIDTH)
        height = format.getInteger(MediaFormat.KEY_HEIGHT)
        rotation =
            if (format.containsKey(MediaFormat.KEY_ROTATION)) format.getInteger(MediaFormat.KEY_ROTATION) else 0
        frameRate =
            if (format.containsKey(MediaFormat.KEY_FRAME_RATE)) format.getInteger(MediaFormat.KEY_FRAME_RATE) else 0

        session = nativeCreateSession(READY_CAPACITY)
        generation += 1
        nativeSetGeneration(session, generation)

        // **Correctness over memory, deliberately.**
        //
        // Reusing an imported image across sessions is what this whole lane
        // exists for, and on Skia 2.2.12 it cannot be done safely: the texture
        // is bound to its EGLImage once, at import, and the update proc that
        // would rebind it (`glEGLImageTargetTexture2DOES`) is obtained by
        // `OpenGLContext::MakeImageFromBuffer` and then discarded — it is never
        // handed to `SkImages::BorrowTextureFrom`. After the codec reconnects,
        // the binding is stale and the image samples nothing: solid green
        // frames, with perfectly healthy timing metrics.
        //
        // Moving the lane's generation on every bind makes the renderer drop
        // its images and re-import. That restores correct pictures and brings
        // back the 27 MB-per-session leak, which is the trade until the
        // external-OES path lands. Delete this line when it does.
        lane.noteReallocation()

        // **Always reconfigure.** Keeping the codec attached to the lane's
        // Surface across sources and merely flushing it bounds memory
        // beautifully and renders garbage: first flat green, then noise, with
        // timing metrics that stay perfect throughout. It is wrong whether the
        // imported images are reused or re-imported, so it is not the image
        // cache — the codec's output on a reattached surface is simply not
        // usable here. Correct pictures win; the 27 MB per session comes back
        // until the external-OES path replaces this.
        if (configuredFor != null) {
            runCatching { codec.stop() }
            runCatching { codec.release() }
            lane.noteReallocation()
        }
        codec = MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME)!!)
        // Callbacks are delivered on the decode thread, so the codec is only
        // ever touched from there.
        codec.setCallback(callback, handler)
        codec.configure(format, reader.surface, null, 0)
        configuredFor = "${format.getString(MediaFormat.KEY_MIME)}|$width|$height"
        codec.start()

        resetForSource()
        released = false
        started = false
        bound = true
    }

    /**
     * Forget everything that described the previous source.
     *
     * A lane-lived decoder keeps its fields across sources, and every one of
     * them is about the clip that just ended. `lastQueuedPtsUs` is the one that
     * bites: pacing compares it against the new clock, so a ten-second clip
     * followed by a fresh start computes a ten-second lead and holds the input
     * gate shut until the *new* clip reaches that position. The symptom is
     * audio playing over a black canvas, with the decoder idle and no error
     * anywhere.
     *
     * The counters are reset too, so a session's ledger and its liveness
     * numbers describe that session rather than the lane's whole history —
     * which is what made the failure above invisible the first time.
     */
    private fun resetForSource() {
        inputDone = false
        timestampsUsable = false
        lastQueuedPtsUs = 0L
        positionUs = 0L
        discardBeforeUs = Long.MIN_VALUE
        lastRenderNanos = 0L
        ptsSource = "fifo"
        seekTargetUs = 0L
        seekApplied = false
        seekInputFed = 0
        seekFirstOutputPtsUs = -1
        synchronized(pendingPts) { pendingPts.clear() }
        synchronized(decodeSamples) { decodeSamples.clear() }
        decodedCount.set(0)
        droppedCount.set(0)
        pacedCount.set(0)
        imagesAcquired.set(0)
        imagesClosed.set(0)
        buffersAcquired.set(0)
        buffersReleased.set(0)
        inputCallbacks.set(0)
        outputCallbacks.set(0)
        outputWhilePaced.set(0)
        outputBuffersReleased.set(0)
        acquireLatencySumNs.set(0)
        acquireLatencyCount.set(0)
        peakHeld.set(0)
        lastError = ""
    }

    /**
     * Detach the source, keeping the lane intact.
     *
     * Returns every borrowed `Image` so the queue has free slots again, and
     * destroys this session's native ring. The codec stays configured and
     * connected, the reader stays open, and the buffers stay allocated.
     */
    fun unbind() {
        if (!bound) return
        bound = false // guards re-entry: teardown can be requested twice
        val done = java.util.concurrent.CountDownLatch(1)
        handler.post {
            try {
                retainedInput.clear()
                runCatching { reader.setOnImageAvailableListener(null, null) }
                drainRetired()
                flush()
                codecEpoch += 1
                runCatching { codec.flush() }
                runCatching { nativeDestroySession(session) }
                session = 0L
                android.util.Log.i(
                    "PictorVideo",
                    "[LEDGER] imgA=${imagesAcquired.get()} imgC=${imagesClosed.get()}" +
                        " bufA=${buffersAcquired.get()} bufC=${buffersReleased.get()}" +
                        " held=${heldCount()} retained=${retainedInputCount()}" +
                        " peakHeld=${peakHeld.get()} pool=$poolSize pinned=${lane.pinnedCount()}" +
                        " lane=${lane.id}:${lane.generation}",
                )
            } finally {
                done.countDown()
            }
        }
        done.await(RELEASE_TIMEOUT_MS, java.util.concurrent.TimeUnit.MILLISECONDS)
        runCatching { extractor.release() }
        started = false
        released = true
    }

    /**
     * Acquire the instant the reader signals, on the decode thread.
     *
     * The old design waited for JS to call `acquireFrame()`, so a decoded frame
     * sat in the reader until the next JS tick — up to one tick of latency that
     * the sync decomposition could not distinguish from decoder lateness.
     */
    private val onImageAvailable = ImageReader.OnImageAvailableListener {
        if (released || stage <= 2) return@OnImageAvailableListener
        while (true) {
            val frame = acquireIntoQueue() ?: break
            void(frame)
        }
        drainRetired()
        // Images are now held; keep ticking until they come back.
        armHousekeeping()
    }

    private fun void(unused: Int) = Unit

    /** Begin decoding. Explicit, and called after construction. */
    /** Begin consuming. The codec was already started by [bind]. */
    fun start() {
        if (released || started) return
        started = true
        reader.setOnImageAvailableListener(onImageAvailable, handler)
        armHousekeeping()
    }

    /**
     * Release the slots the renderer has finished with.
     *
     * Called from the reader and output callbacks — threads that are already
     * awake — rather than from a poll. Material release always happens here, on
     * the thread that owns the Image, never from the UI runtime or a finalizer.
     */
    fun drainRetired() {
        if (released) return
        val slots = nativeDrainRetired(session)
        for (slot in slots) releaseFrame(slot)
    }

    /** The playhead, read from native state — the audio thread publishes it. */
    private fun clockUs(): Long = if (session == 0L) positionUs else nativeMediaTime(session)

    private fun isPaced(): Boolean = lastQueuedPtsUs - clockUs() > maxLeadUs

    /**
     * Queue one input buffer from the extractor. Runs on [thread].
     *
     * The index is treated as a claim, not a fact. `MediaCodec.flush()`
     * invalidates every index the client holds, and in asynchronous mode a
     * callback carrying a pre-flush index can still be dispatched afterwards —
     * `getInputBuffer` then throws `IllegalStateException: index N is not owned
     * by client` on the decode thread, which is fatal. Five seeks in a row was
     * enough to hit it. A stale index is simply dropped.
     */
    private fun feed(index: Int) {
        val buffer = runCatching { codec.getInputBuffer(index) }.getOrNull() ?: return
        val size = extractor.readSampleData(buffer, 0)
        if (size < 0) {
            runCatching {
                codec.queueInputBuffer(index, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
            }
            inputDone = true
            return
        }
        val sampleTime = extractor.sampleTime
        if (runCatching { codec.queueInputBuffer(index, 0, size, sampleTime, 0) }.isFailure) return
        lastQueuedPtsUs = sampleTime
        seekInputFed += 1
        extractor.advance()
    }

    /** Feed whatever pacing held back, now that the gate may have opened. */
    private fun drainRetainedInput() {
        if (released || !started) return
        while (retainedInput.isNotEmpty() && !isPaced() && !inputDone) {
            val packed = retainedInput.removeFirst()
            if (epochOf(packed) != codecEpoch) continue // flushed since; not ours
            feed(indexOf(packed))
        }
    }

    /** Input indices carry the codec generation that issued them. */
    private fun pack(epoch: Int, index: Int): Long =
        (epoch.toLong() shl 32) or (index.toLong() and 0xffffffffL)

    private fun epochOf(packed: Long): Int = (packed ushr 32).toInt()

    private fun indexOf(packed: Long): Int = packed.toInt()

    /** How many input buffers are being held back right now. */
    fun retainedInputCount(): Int = retainedInput.size

    /**
     * How far ahead of the playhead to feed input.
     *
     * **Must not exceed what the ring can hold.** At 400 ms against a ring of
     * eight the ring evicted frames that had not been shown yet: half of
     * everything decoded was dropped. Ten frames at 30fps against a ring of
     * twelve leaves room for the frames in flight.
     */
    private val maxLeadUs = 320_000L

    /** The lead, so a host can check it against the ring's capacity. */
    fun leadBudgetUs(): Long = maxLeadUs

    /**
     * Acquire one image and publish its descriptor to the native queue.
     *
     * Returns the slot, or null when nothing was available. Ownership of the
     * Image and its HardwareBuffer stays here; only a descriptor is published.
     */
    private fun acquireIntoQueue(): Int? {
        val frame = acquireFrame() ?: return null
        val visible = System.nanoTime()
        val evicted = nativePushFrame(
            session,
            frame.slot,
            frame.address,
            frame.ptsUs,
            frame.generation,
            frame.width,
            frame.height,
            frame.acquiredNanos,
            visible,
        )
        // The queue never drops ownership silently: anything it evicted comes
        // back here to be closed.
        if (evicted >= 0) releaseFrame(evicted)
        return frame.slot
    }

    fun acquireFrame(): Frame? {
        if (released || stage <= 2) return null
        val acquiredAt = System.nanoTime()
        val sinceRender = lastRenderNanos
        if (sinceRender > 0) {
            acquireLatencySumNs.addAndGet(acquiredAt - sinceRender)
            acquireLatencyCount.incrementAndGet()
        }
        val image: Image = try {
            reader.acquireNextImage() ?: return null
        } catch (_: IllegalStateException) {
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
            image.close()
            runCatching { buffer.close() }
            droppedCount.incrementAndGet()
            return null
        }

        // Zero is a media timestamp, not "missing". Availability is decided
        // once: until a non-zero stamp is seen the FIFO is used, which is exact
        // at stream start; from then on stamps are authoritative, including
        // when they are legitimately zero.
        val stamped = image.timestamp
        if (stamped != 0L) timestampsUsable = true
        val fifoPts = synchronized(pendingPts) {
            while (pendingPts.size > poolSize) pendingPts.removeFirst()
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

        // Pin on first sight, so this address keeps naming this allocation for
        // as long as any imported image refers to it.
        val laneOwns = lane.pin(address, buffer)
        imagesAcquired.incrementAndGet()
        if (!laneOwns) buffersAcquired.incrementAndGet()
        if (stage == 3) {
            runCatching { image.close() }
            imagesClosed.incrementAndGet()
            if (!laneOwns) {
                runCatching { buffer.close() }
                buffersReleased.incrementAndGet()
            }
            return null
        }

        val slot = nextSlot.getAndIncrement()
        val live = synchronized(held) {
            held[slot] = HeldFrame(image, buffer, laneOwns)
            held.size
        }
        // The number the pool has to cover. Reported so sizing is measured
        // rather than assumed.
        while (true) {
            val seen = peakHeld.get()
            if (live <= seen || peakHeld.compareAndSet(seen, live)) break
        }
        return Frame(slot, address, ptsUs, generation, width, height, acquiredAt)
    }

    /** Hand one frame back. Idempotent: an unknown slot is not an error. */
    fun releaseFrame(slot: Int) {
        val entry = synchronized(held) { held.remove(slot) } ?: return
        closeEntry(entry)
    }

    /** The one place a lease is torn down. Image first, then its buffer. */
    private fun closeEntry(entry: HeldFrame) {
        runCatching { entry.image.close() }
        imagesClosed.incrementAndGet()
        // A pinned buffer belongs to the lane and outlives this session.
        if (!entry.laneOwnsBuffer) {
            runCatching { entry.buffer.close() }
            buffersReleased.incrementAndGet()
        }
    }

    /**
     * Seek.
     *
     * The generation is bumped **synchronously**, so every frame already
     * decoded or in flight is stale the instant this returns. The codec work is
     * posted to [thread], because nothing but that thread may touch the codec
     * while callbacks are live.
     */
    fun seekTo(positionTargetUs: Long) {
        seekTargetUs = positionTargetUs
        seekApplied = false
        seekInputFed = 0
        seekFirstOutputPtsUs = -1
        generation += 1
        nativeSetGeneration(session, generation)
        flush()
        if (released) return
        handler.post {
            if (released) return@post
            runCatching {
                codecEpoch += 1
                retainedInput.clear()
                // Frames between the preceding sync sample and the target are
                // decoded but not rendered, so the first frame shown is the one
                // that was asked for.
                discardBeforeUs = positionTargetUs
                extractor.seekTo(positionTargetUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
                codec.flush()
                // Async mode requires start() after flush to resume callbacks.
                codec.start()
                inputDone = false
                lastQueuedPtsUs = positionTargetUs
                positionUs = positionTargetUs
                seekApplied = true
            }.onFailure { lastError = "seek: ${it.message}" }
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
     * Ordered so nothing outlives what it points into: stop taking callbacks,
     * release every borrowed buffer, then the codec, reader and extractor.
     */
    /** Full teardown of the lane's decode half. Not used per session. */
    fun closeLane() {
        if (released) return
        released = true
        generation += 1
        val done = java.util.concurrent.CountDownLatch(1)
        handler.post {
            try {
                retainedInput.clear()
                runCatching { reader.setOnImageAvailableListener(null, null) }
                drainRetired()
                // Returns every borrowed Image to the reader. It does **not**
                // close the reader: its buffers, and the SkImages imported from
                // them, outlive this session on purpose.
                flush()
                runCatching { nativeDestroySession(session) }
                runCatching { codec.stop() }
                runCatching { codec.release() }
                runCatching { extractor.release() }
                // The ledger, at the one moment it must balance to nothing:
                // every Image and HardwareBuffer this decoder ever took has
                // been given back, and none is held.
                android.util.Log.i(
                    "PictorVideo",
                    "[LEDGER] imgA=${imagesAcquired.get()} imgC=${imagesClosed.get()}" +
                        " bufA=${buffersAcquired.get()} bufC=${buffersReleased.get()}" +
                        " held=${heldCount()} retained=${retainedInputCount()} peakHeld=${peakHeld.get()} pool=$poolSize",
                )
            } finally {
                done.countDown()
            }
        }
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
        /** `System.nanoTime()` at acquisition, for the boundary measurements. */
        val acquiredNanos: Long = 0,
    )

    companion object {
        init { System.loadLibrary("pictor_video") }

        /** Implemented in `cpp/pictor_video.cpp`; Java cannot get this address. */
        @JvmStatic external fun nativeBufferAddress(buffer: HardwareBuffer): Long

        @JvmStatic external fun nativeCreateSession(capacity: Int): Long
        @JvmStatic external fun nativeDestroySession(id: Long)
        @JvmStatic external fun nativePushFrame(
            id: Long, slot: Int, address: Long, ptsUs: Long, generation: Int,
            width: Int, height: Int, acquiredNanos: Long, visibleNanos: Long,
        ): Int
        @JvmStatic external fun nativeMediaTime(id: Long): Long
        @JvmStatic external fun nativeSetGeneration(id: Long, generation: Int)
        @JvmStatic external fun nativeDrainRetired(id: Long): IntArray

        /** Ready-queue depth. Bounded, and matched to the presentation ring. */
        const val READY_CAPACITY = 12

        /**
         * Reader depth = what JS can hold + what the codec needs to render into.
         *
         * Sixteen against a ring of twelve left the codec four slots, and the
         * counters showed the cost directly: 2 775 frames decoded, 2 436
         * acquired — 339 rendered into a queue with nowhere to go. The ring was
         * not dropping them (its counter was zero); they never arrived.
         *
         * Twenty-four leaves twelve free while JS holds its full twelve.
         */
        /**
         * How often to re-check a closed input gate.
         *
         * Only runs while input is deliberately held back, and about half a
         * frame is small against the 320 ms lead budget it is guarding.
         */
        const val GATE_RECHECK_MS = 8L
/**
         * Pool size, chosen against a measurement rather than a guess.
         *
         * The most images ever held at once is **ten** — the presentation ring
         * plus what is in flight — measured identically at pool sizes 12, 14,
         * 16 and 24, with no evictions at any of them. Sixteen leaves six of
         * headroom over that, and four over the ring's twelve.
         *
         * It is a ceiling, not an allocation: `ImageReader` allocates buffers
         * as they are needed, so peak EGL memory came out the same at every
         * setting. Twenty-four was not costing memory — it was simply a number
         * nobody had checked.
         */
        const val DEFAULT_MAX_IMAGES = 16
        const val MAX_SAMPLES = 20_000
        const val RELEASE_TIMEOUT_MS = 1_500L
    }
}
