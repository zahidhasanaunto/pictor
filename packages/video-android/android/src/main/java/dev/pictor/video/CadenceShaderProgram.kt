package dev.pictor.video

import android.opengl.GLES20
import androidx.media3.common.GlObjectsProvider
import androidx.media3.common.GlTextureInfo
import androidx.media3.common.VideoFrameProcessingException
import androidx.media3.common.util.GlProgram
import androidx.media3.common.util.GlUtil
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.GlEffect
import androidx.media3.effect.GlShaderProgram
import java.util.ArrayDeque
import java.util.concurrent.Executor
import java.util.concurrent.atomic.AtomicLong

/**
 * Puts frames on the target grid, **upstream of the scene interpreter**.
 *
 * `setSpeed` re-times without resampling: the source frame count survives every
 * rate and only the interval moves. `FrameDropEffect` closes the rates above 1×,
 * where the fix is to remove frames. Below 1× the fix is to add them, and
 * Media3 has no public mechanism that does — the encoder's repeat interval is
 * wall-clock driven, never fires in a non-real-time transcode, and sits
 * downstream of the GL pipeline where a repeated frame would never be drawn by
 * the interpreter at all.
 *
 * So repetition happens here, before the interpreter, and every emitted frame
 * carries its own output presentation timestamp into scene selection. A repeat
 * is a real frame with a real time: overlays, transforms and opacity apply to it
 * exactly as they do to any other.
 *
 * ## It computes nothing
 *
 * The emission plan is compiled by `resampleClip` in TypeScript and arrives as a
 * count per input frame plus the timestamps to stamp them with. This class walks
 * that list. It holds no rate, no duration and no grid arithmetic — the whole of
 * its cleverness is the ownership protocol below.
 *
 * ## Ownership
 *
 * Media3 lends an input texture and takes it back when told. An output frame
 * handed downstream may be read long after, so an input must not be released
 * while any output still refers to it — but outputs here are **copies**, made
 * while the input is still owned, which is what makes repetition safe at all.
 *
 * The input is released only after its last copy has been made. Copies are
 * emitted one at a time, bounded by the texture pool, and the next is made when
 * the downstream returns one. That bound is the backpressure: a slow consumer
 * stalls this program instead of growing its buffer.
 */
@UnstableApi
internal class CadenceEffect(
    /** Copies each input frame owes, in arrival order. Compiled in TypeScript. */
    private val emitsPerInput: IntArray,
    /** Output timestamps, flattened in emission order. Compiled in TypeScript. */
    private val outputPtsUs: LongArray,
    /** Outstanding output frames allowed at once. */
    private val maxPending: Int = 2,
    private val failAfterEmits: Int = -1,
    /** Gate-only: go quiet after N frames — no emit, no beat, no error. */
    private val stallAfterEmits: Int = -1,
) : GlEffect {

    val emitted = AtomicLong(0)
    val inputsSeen = AtomicLong(0)
    val glCreated = AtomicLong(0)
    val glDeleted = AtomicLong(0)
    val peakPending = AtomicLong(0)
    val stalls = AtomicLong(0)
    /**
     * End-of-stream, in and out.
     *
     * A frame counter that reaches its expected total says the *effect* did its
     * work. It says nothing about whether the stream was ever declared over,
     * which is the signal the encoder and the muxer are actually waiting on —
     * and mistaking one for the other is how a shard that "finished" was
     * reported as complete while nothing downstream had finished at all.
     */
    val endIn = AtomicLong(0)
    val endOut = AtomicLong(0)
    /** Outstanding copies the moment the stream was declared over. */
    val pendingAtEnd = AtomicLong(-1)
    private val problems = mutableListOf<String>()

    fun trace(): String = synchronized(problems) {
        "inputs=" + inputsSeen.get() + " emitted=" + emitted.get() +
            " endIn=" + endIn.get() + " endOut=" + endOut.get() +
            " pendingAtEnd=" + pendingAtEnd.get() +
            " glCreated=" + glCreated.get() + " glDeleted=" + glDeleted.get() +
            " peakPending=" + peakPending.get() + " stalls=" + stalls.get() +
            (if (problems.isEmpty()) "" else " problems=" + problems.joinToString("|"))
    }

    private fun problem(message: String) {
        synchronized(problems) { if (problems.size < 8) problems.add(message) }
    }

    override fun toGlShaderProgram(context: android.content.Context, useHdr: Boolean): GlShaderProgram =
        Program()

    private inner class Program : GlShaderProgram {
        private var inputListener: GlShaderProgram.InputListener? = null
        private var outputListener: GlShaderProgram.OutputListener? = null
        private var errorExecutor: Executor? = null
        private var errorListener: GlShaderProgram.ErrorListener? = null

        private var glProgram: GlProgram? = null
        private var width = 0
        private var height = 0

        /** Textures this program owns. Created once, reused, freed in [release]. */
        private val all = mutableListOf<GlTextureInfo>()
        private val free = ArrayDeque<GlTextureInfo>()
        private var pending = 0

        /** The borrowed input, held only while copies of it are still owed. */
        private var heldInput: GlTextureInfo? = null
        private var owed = 0
        private var emitCursor = 0
        private var inputOrdinal = 0
        private var endOfStreamSignalled = false
        private var released = false
        /** Captured once: a beat is only evidence for the job that made this. */
        private val beatEpoch = ExportHeartbeat.currentEpoch()

        override fun setInputListener(listener: GlShaderProgram.InputListener) {
            inputListener = listener
            // Only invite a frame when there is somewhere to put its first copy.
            if (heldInput == null && !released) listener.onReadyToAcceptInputFrame()
        }

        override fun setOutputListener(listener: GlShaderProgram.OutputListener) {
            outputListener = listener
        }

        override fun setErrorListener(executor: Executor, listener: GlShaderProgram.ErrorListener) {
            errorExecutor = executor
            errorListener = listener
        }

        override fun queueInputFrame(
            provider: GlObjectsProvider,
            input: GlTextureInfo,
            presentationTimeUs: Long,
        ) {
            if (released) return
            inputsSeen.incrementAndGet()
            try {
                ensureGl(provider, input.width, input.height)

                val ordinal = inputOrdinal
                inputOrdinal += 1
                owed = if (ordinal < emitsPerInput.size) emitsPerInput[ordinal] else 0
                if (owed == 0) {
                    /*
                      A frame the plan does not use.

                      Released immediately and never copied — this is how the
                      program drops above 1× without a second mechanism. The
                      interpreter downstream never sees it, so scene executions
                      stay equal to output frames.
                    */
                    inputListener?.onInputFrameProcessed(input)
                    inputListener?.onReadyToAcceptInputFrame()
                    /*
                      Ask, even though nothing was emitted.

                      Every other path that finishes with an input ends by
                      asking whether the stream is over; this one returned
                      early. Above 1× most frames take this path, so if the
                      end-of-stream signal arrives while one is in flight, the
                      condition it was waiting for becomes true here and
                      nowhere else — and the guard that would have noticed is
                      the one being skipped.
                    */
                    maybeSignalEnd()
                    return
                }
                heldInput = input
                pump()
            } catch (e: Exception) {
                fail(e)
            }
        }

        /**
         * Emit as many copies as the pool allows, then release the input if done.
         *
         * The input is released *after* the last copy, never before: a copy is
         * made from the borrowed texture, so returning it early would leave a
         * draw reading memory Media3 has taken back.
         */
        private fun pump() {
            val input = heldInput ?: return
            while (owed > 0 && pending < maxPending) {
                val target = free.poll() ?: break
                val pts = if (emitCursor < outputPtsUs.size) outputPtsUs[emitCursor] else 0L
                emitCursor += 1

                if (stallAfterEmits >= 0 && emitted.get() >= stallAfterEmits) {
                    // Return holding the input: nothing is emitted, nothing
                    // beats, and no exception is raised. Silence is the point.
                    return
                }
                if (failAfterEmits >= 0 && emitted.get() >= failAfterEmits) {
                    throw VideoFrameProcessingException(
                        RuntimeException("injected cadence failure at emit " + emitted.get()),
                    )
                }

                copy(input, target)
                owed -= 1
                pending += 1
                if (pending.toLong() > peakPending.get()) peakPending.set(pending.toLong())
                emitted.incrementAndGet()
                // An output frame is the unit the bar is weighted in, so it is
                // counted here rather than inferred from anything downstream.
                ExportProgress.frame(beatEpoch)
                // Liveness, not progress: one repeated copy moves the bar
                // barely at all and still proves the pipeline is running.
                ExportHeartbeat.beat("cadence", beatEpoch)
                outputListener?.onOutputFrameAvailable(target, pts)
            }
            if (owed > 0) {
                // Bounded, so a slow consumer stalls this program rather than
                // growing an unbounded queue of copies.
                stalls.incrementAndGet()
                return
            }
            heldInput = null
            inputListener?.onInputFrameProcessed(input)
            inputListener?.onReadyToAcceptInputFrame()
            maybeSignalEnd()
        }

        private fun copy(input: GlTextureInfo, target: GlTextureInfo) {
            val program = glProgram ?: throw IllegalStateException("no GL program")
            GlUtil.focusFramebufferUsingCurrentContext(target.fboId, target.width, target.height)
            GlUtil.clearFocusedBuffers()
            program.use()
            program.setSamplerTexIdUniform("uTexSampler", input.texId, 0)
            program.bindAttributesAndUniforms()
            GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
            GlUtil.checkGlError()
        }

        private fun ensureGl(provider: GlObjectsProvider, w: Int, h: Int) {
            if (glProgram != null && w == width && h == height) return
            releaseGl()
            width = w
            height = h
            val program = GlProgram(VERTEX_SHADER, FRAGMENT_SHADER)
            program.setBufferAttribute(
                "aFramePosition",
                floatArrayOf(-1f, -1f, 1f, -1f, -1f, 1f, 1f, 1f),
                2,
            )
            glProgram = program
            // The pool is the buffering bound, allocated once and reused. One
            // spare beyond `maxPending` so a copy can be prepared while the
            // downstream still holds the previous one.
            for (i in 0 until maxPending + 1) {
                val texId = GlUtil.createTexture(w, h, /* useHighPrecisionColorComponents= */ false)
                val info = provider.createBuffersForTexture(texId, w, h)
                all.add(info)
                free.add(info)
            }
            glCreated.incrementAndGet()
        }

        override fun releaseOutputFrame(outputTexture: GlTextureInfo) {
            if (released) return
            pending -= 1
            free.add(outputTexture)
            try {
                pump()
            } catch (e: Exception) {
                fail(e)
            }
        }

        override fun signalEndOfCurrentInputStream() {
            endIn.incrementAndGet()
            endOfStreamSignalled = true
            maybeSignalEnd()
        }

        /**
         * End only when nothing is owed.
         *
         * Signalling while copies are outstanding would truncate the clip;
         * emitting anything after the plan is exhausted would extend it past its
         * duration. The plan's length is the clip's length, so neither happens by
         * construction — and the guard is here because "by construction" is worth
         * one comparison.
         */
        private fun maybeSignalEnd() {
            if (endOfStreamSignalled && heldInput == null && owed == 0) {
                if (endOut.getAndIncrement() == 0L) pendingAtEnd.set(pending.toLong())
                outputListener?.onCurrentOutputStreamEnded()
            }
        }

        override fun flush() {
            // Everything borrowed is dropped and the plan restarts. Media3 owns
            // the input across a flush, so it is not released here.
            heldInput = null
            owed = 0
            pending = 0
            emitCursor = 0
            inputOrdinal = 0
            endOfStreamSignalled = false
            free.clear()
            free.addAll(all)
            inputListener?.onFlush()
            inputListener?.onReadyToAcceptInputFrame()
        }

        override fun release() {
            released = true
            if (heldInput != null) problem("released while holding an input")
            if (pending != 0) problem("released with " + pending + " outputs outstanding")
            releaseGl()
        }

        private fun releaseGl() {
            runCatching { glProgram?.delete() }
            if (glProgram != null) glDeleted.incrementAndGet()
            glProgram = null
            for (info in all) runCatching { info.release() }
            all.clear()
            free.clear()
        }

        private fun fail(e: Exception) {
            problem(e.javaClass.simpleName + ": " + e.message)
            val listener = errorListener
            val executor = errorExecutor
            val wrapped =
                if (e is VideoFrameProcessingException) e else VideoFrameProcessingException(e)
            if (listener != null && executor != null) {
                executor.execute { listener.onError(wrapped) }
            }
        }
    }

    private companion object {
        const val VERTEX_SHADER = """
            attribute vec4 aFramePosition;
            varying vec2 vTexCoord;
            void main() {
              gl_Position = aFramePosition;
              vTexCoord = aFramePosition.xy * 0.5 + 0.5;
            }
        """

        const val FRAGMENT_SHADER = """
            precision mediump float;
            uniform sampler2D uTexSampler;
            varying vec2 vTexCoord;
            void main() {
              gl_FragColor = texture2D(uTexSampler, vTexCoord);
            }
        """
    }
}
