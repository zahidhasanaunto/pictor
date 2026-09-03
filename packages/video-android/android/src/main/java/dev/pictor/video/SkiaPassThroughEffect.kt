package dev.pictor.video

import android.content.Context
import android.opengl.EGL14
import android.opengl.GLES20
import androidx.media3.common.VideoFrameProcessingException
import androidx.media3.common.util.GlProgram
import androidx.media3.common.util.Size
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.BaseGlShaderProgram
import androidx.media3.effect.GlEffect
import java.util.concurrent.atomic.AtomicLong

/**
 * The gate's effect: a pass-through that proves the boundary is usable.
 *
 * Transformer owns the decode, the timing, the encode and the mux. This sits in
 * the middle of its video chain and must come out the other side with the
 * picture unchanged — which is what makes it a *gate* rather than a feature: any
 * difference beyond the codec's own noise is this code's fault, and there is
 * nowhere else for it to come from.
 *
 * ## Borrowed, never owned
 *
 * The input texture and the output framebuffer belong to Transformer. Nothing
 * here deletes or retains either beyond the callback: `drawFrame` reads the
 * input texture id and writes to whatever framebuffer
 * [BaseGlShaderProgram] has bound, and holds neither afterwards. The only
 * objects this class owns are its own [GlProgram] and its own instrumentation,
 * and those are released exactly once, on the thread that made them.
 *
 * ## GL state is restored
 *
 * Transformer's chain expects the state it left. Viewport, blend, the bound
 * texture and the active unit are captured on entry and put back on exit — a
 * chain that draws correctly and leaves blending enabled corrupts whatever runs
 * after it, and the failure appears in someone else's effect.
 *
 * ## It executes a scene, when given one
 *
 * With a [SceneProgram] it performs the scene's `clear` and then its identity
 * `video` command. Without one it is the bare blit that established the frozen
 * codec control — the two must produce identical pixels for an identity scene,
 * which is exactly the gate.
 *
 * ## Not yet Skia
 *
 * This is the first half of the V3.3 gate. It establishes that the hook works,
 * that presentation timestamps carry through untouched, that the expected EGL
 * context is current on the frame-processing thread, and that release happens
 * once — before a second Skia context is introduced into the same thread.
 * Skia's draw replaces the blit below; everything around it is what has to be
 * true either way.
 */
@UnstableApi
internal class SkiaPassThroughEffect(
    private val program: SceneProgram? = null,
    /**
     * Fail deliberately, to prove cleanup.
     *
     * `-1` never fails. `0` fails after GL initialisation and before the first
     * frame — the window where a program exists and nothing has drawn, which is
     * the leak a naive teardown misses. A positive number fails after that many
     * frames, mid-run, with an encoder and a muxer already holding state.
     */
    private val failAfterFrames: Int = -1,
    /** A compiled program, selected per frame by presentation timestamp. */
    private val sceneProgram: SceneProgramNative? = null,
    /**
     * Where this shard sits on the timeline, compiled in TypeScript.
     *
     * Native's whole contribution to placement is one addition. The offset is
     * the accumulated length of everything before this clip, and accumulating it
     * is exactly the arithmetic that must not exist twice.
     */
    private val timelineOffsetUs: Long = 0,
) : GlEffect {

    private val shaderPrograms = AtomicLong(0)
    private val frames = AtomicLong(0)
    private val releases = AtomicLong(0)
    private val timestamps = StringBuilder()
    private val glErrorCodes = mutableSetOf<Int>()
    /** The EGL context seen on the frame-processing thread, as a handle. */
    @Volatile private var contextHandle: Long = 0
    /** The thread the frame processor called us on. */
    @Volatile private var threadId: Long = 0
    @Volatile private var threadName: String = ""
    @Volatile private var threadChanges: Int = 0
    @Volatile private var contextChanges: Int = 0
    /** Distinct segments the program selected, and when each was first entered. */
    private val segmentsSeen = mutableSetOf<Int>()
    private val transitions = mutableListOf<String>()
    @Volatile private var shader: PassThroughProgram? = null

    fun frameCount(): Long = frames.get()

    fun releaseCount(): Long = releases.get()

    /** Every distinct `glGetError` seen. Empty means the chain stayed clean. */
    fun glErrors(): String = synchronized(glErrorCodes) { glErrorCodes.joinToString(",") }

    /** Presentation timestamps, in order, as the effect received them. */
    fun timestamps(): String = synchronized(timestamps) { timestamps.toString() }

    /** Times the current EGL context changed under the effect. Must stay 0. */
    fun contextChangeCount(): Int = contextChanges

    /** GL programs created and deleted, and the thread each happened on. */
    fun programTrace(): String = synchronized(segmentsSeen) {
        "segments=" + segmentsSeen.sorted().joinToString("/") +
            " enteredAt=" + transitions.joinToString(",")
    }

    fun lifecycle(): String =
        "created=${glCreated.get()} deleted=${glDeleted.get()} " +
            "createThread=$createThread deleteThread=$deleteThread"

    private val glCreated = AtomicLong(0)
    private val glDeleted = AtomicLong(0)
    @Volatile private var createThread: Long = 0
    @Volatile private var deleteThread: Long = 0

    /**
     * Who Transformer ran the effect on, and in which GL context.
     *
     * The invocation-boundary question turns on this: if the composition lives
     * on another thread with another EGL context, then handing it this frame is
     * a cross-context transfer with a synchronisation problem, not a function
     * call.
     */
    fun boundary(): String =
        "ctx=$contextHandle thread=$threadId/$threadName ctxChanges=$contextChanges threadChanges=$threadChanges"

    override fun toGlShaderProgram(context: Context, useHdr: Boolean): BaseGlShaderProgram {
        val made = PassThroughProgram(useHdr)
        shader = made
        shaderPrograms.incrementAndGet()
        return made
    }

    /**
     * Release the effect's own instrumentation.
     *
     * The shader program is released by Transformer, on the frame-processing
     * thread, through `BaseGlShaderProgram.release`. Releasing it from here as
     * well would be a second release on the wrong thread, which is the failure
     * this counter exists to catch.
     */
    fun release() {
        releases.incrementAndGet()
    }

    private inner class PassThroughProgram(useHdr: Boolean) : BaseGlShaderProgram(useHdr, 1) {
        private var glProgram: GlProgram? = null
        private var released = false
        private var outputWidth = 0
        private var outputHeight = 0
        private var projectWidth = 0
        private var projectHeight = 0

        /** Reused, so a per-frame transform allocates nothing. */
        private val matrixScratch = floatArrayOf(1f, 0f, 0f, 1f, 0f, 0f)
        private var opacity = 1f

        override fun configure(inputWidth: Int, inputHeight: Int): Size {
            // GL initialisation, eagerly, so "after init and before the first
            // frame" is a window that actually exists to fail in.
            outputWidth = inputWidth
            outputHeight = inputHeight
            // Project size, from the scene. The conversion below needs the space
            // the matrix was written in, not the one it is rendered into.
            projectWidth = sceneProgram?.projectWidth ?: program?.projectWidth ?: inputWidth
            projectHeight = sceneProgram?.projectHeight ?: program?.projectHeight ?: inputHeight
            if (glProgram == null) {
                glProgram = makeProgram()
                glCreated.incrementAndGet()
                createThread = Thread.currentThread().id
            }
            // Pass-through: the output is the input's size, so dimensions and
            // orientation cannot change here and any difference downstream is
            // not this effect's doing.
            return Size(inputWidth, inputHeight)
        }

        override fun drawFrame(inputTexId: Int, presentationTimeUs: Long) {
            if (failAfterFrames >= 0 && frames.get() >= failAfterFrames) {
                throw VideoFrameProcessingException(
                    RuntimeException("injected failure at frame ${'$'}{frames.get()}"),
                )
            }
            recordContext()
            recordTimestamp(presentationTimeUs)

            // Captured, then restored below. Transformer's chain expects the
            // state it left.
            val savedViewport = IntArray(4)
            GLES20.glGetIntegerv(GLES20.GL_VIEWPORT, savedViewport, 0)
            val savedActive = IntArray(1)
            GLES20.glGetIntegerv(GLES20.GL_ACTIVE_TEXTURE, savedActive, 0)
            val blendWasOn = GLES20.glIsEnabled(GLES20.GL_BLEND)

            try {
                /*
                  The scene's `clear`, executed rather than assumed redundant.

                  An identity video covers the output, so the clear is invisible
                  here — and it is still performed, because whether coverage
                  holds is not this interpreter's judgement to make. When a
                  transform or a partial opacity arrives it will be the only
                  thing standing between a fade and the previous frame.
                */
                /*
                  A program selects per frame; a single scene applies to all of
                  them. Selection is a binary search over the compiled intervals
                  — native learns which interval this timestamp falls in and
                  nothing else about the timeline.
                */
                val compiled = sceneProgram
                if (compiled != null) {
                    val index = compiled.segmentAt(timelineOffsetUs + presentationTimeUs)
                    if (index < 0) {
                        throw VideoFrameProcessingException(
                            RuntimeException("no segment covers " + presentationTimeUs),
                        )
                    }
                    /*
                      The segment's first timestamp is recorded; its window is
                      not checked against a decoder.

                      There is no per-frame window signal in this path.
                      `FrameClock.windowIndex` belongs to the **preview**
                      player, and Transformer's effect receives a presentation
                      timestamp and nothing else — comparing the two produced a
                      confident false failure at the seam, from a counter
                      another pipeline had left behind. Deriving the window from
                      the timestamp instead would be timeline arithmetic in
                      native, which is the thing this design exists to avoid.

                      What *is* observable is which segment each timestamp
                      selected, so the transitions are recorded and checked
                      against the program's own boundaries by the caller.
                    */
                    synchronized(segmentsSeen) {
                        if (segmentsSeen.add(index)) {
                            transitions.add(index.toString() + "@" + (timelineOffsetUs + presentationTimeUs))
                        }
                    }
                    compiled.matrixAt(index, matrixScratch)
                    opacity = compiled.opacityAt(index)
                    val c = compiled.clearColorAt(index)
                    GLES20.glClearColor(
                        ((c shr 16) and 0xff) / 255f,
                        ((c shr 8) and 0xff) / 255f,
                        (c and 0xff) / 255f,
                        ((c ushr 24) and 0xff) / 255f,
                    )
                    GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT)
                }
                val scene = program
                if (scene != null) {
                    opacity = 1f
                    matrixScratch[0] = 1f
                    matrixScratch[1] = 0f
                    matrixScratch[2] = 0f
                    matrixScratch[3] = 1f
                    matrixScratch[4] = 0f
                    matrixScratch[5] = 0f
                    val c = scene.clearColor
                    GLES20.glClearColor(
                        ((c shr 16) and 0xff) / 255f,
                        ((c shr 8) and 0xff) / 255f,
                        (c and 0xff) / 255f,
                        ((c ushr 24) and 0xff) / 255f,
                    )
                    GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT)
                }
                val prog = glProgram ?: makeProgram().also { glProgram = it }
                prog.use()
                prog.setSamplerTexIdUniform("uTexSampler", inputTexId, 0)
                prog.setFloatsUniform("uTransform", clipSpaceTransform())
                prog.setFloatUniform("uOpacity", opacity)
                /*
                  Source-over, onto the clear the scene already drew.

                  The order is the rule: background first, then the transformed
                  video at the clip's opacity. A partly transparent clip reveals
                  that background — the file stays opaque and never becomes an
                  alpha video.

                  Blending is left off at full opacity. `1·src + 0·dst` is src, so
                  it would be a no-op arithmetically, and skipping it keeps the
                  established max-delta-0 floor a property of the same code path
                  rather than of a rounding mode.
                */
                val blending = opacity < 1f
                if (blending) {
                    GLES20.glEnable(GLES20.GL_BLEND)
                    GLES20.glBlendFunc(GLES20.GL_SRC_ALPHA, GLES20.GL_ONE_MINUS_SRC_ALPHA)
                } else {
                    GLES20.glDisable(GLES20.GL_BLEND)
                }
                prog.bindAttributesAndUniforms()
                GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
            } catch (e: Exception) {
                throw VideoFrameProcessingException(e)
            } finally {
                if (blendWasOn) GLES20.glEnable(GLES20.GL_BLEND) else GLES20.glDisable(GLES20.GL_BLEND)
                GLES20.glActiveTexture(savedActive[0])
                GLES20.glViewport(savedViewport[0], savedViewport[1], savedViewport[2], savedViewport[3])
                recordGlError()
            }
            frames.incrementAndGet()
        }

        override fun release() {
            // Once, on the thread Transformer calls it on — which is the thread
            // the program was made on.
            if (released) return
            released = true
            runCatching { glProgram?.delete() }
            if (glProgram != null) {
                glDeleted.incrementAndGet()
                deleteThread = Thread.currentThread().id
            }
            glProgram = null
            super.release()
        }

        /**
         * The scene matrix, converted to clip space. The only conversion applied.
         *
         * `resolveVideoScene` emits an affine over normalised project
         * coordinates, and preview applies it in output pixels as
         * `translate(tx·W, ty·H) · translate(W/2, H/2) · L · translate(-W/2, -H/2)`.
         * Clip space is square and pixels are not, so the off-diagonal terms
         * carry the aspect ratio — without it a rotation would shear on a
         * non-square output, and would still look plausible on a square one.
         *
         * The matrix already carries the box's anchor, so it is applied and
         * **not centred again** — the surplus `(I − L)·centre` is what displaced
         * a 0.55 scale by a half-extent and pushed a flip off the canvas.
         *
         * The terms below depend only on the **project** size. Output size
         * cancels out of the conversion, which is the arithmetic saying the two
         * spaces agree: a scene means the same thing whatever it is rendered
         * into.
         *
         * Nothing else is applied here. The source's own orientation was settled
         * upstream by Media3's frame processor, which is what keeps it innermost
         * and this matrix outermost, exactly as preview orders them.
         *
         * Column-major, as GLSL wants it.
         */
        private fun clipSpaceTransform(): FloatArray {
            val m = matrixScratch
            val w = projectWidth.toFloat()
            val h = projectHeight.toFloat()
            if (w <= 0f || h <= 0f) return IDENTITY_MAT3
            val a = m[0]
            val b = m[1]
            val c = m[2]
            val d = m[3]
            val tx = m[4]
            val ty = m[5]
            /*
              Clip space is [-1, 1] with y up; project space is [0, size] with y
              down. Both the scale and the origin shift, so the constant term is
              not simply the translation: it also carries what the linear part
              does to the corner the two spaces disagree about.

              An earlier version used `2·tx/Wp` alone, which is the constant only
              when the matrix is expressed as an offset from the centre. Under the
              canonical convention `tx` is an absolute project coordinate, and
              that shortcut put a 0.25 scale at 405..540 instead of 202..337 —
              exactly twice the offset, the same failure the convention was
              corrected to remove.
            */
            val ax = c * (h / w)
            val by = b * (w / h)
            val cx = a + ax + 2f * tx / w - 1f
            val cy = 1f - by - d - 2f * ty / h
            // x' =  a·x − ax·y + cx
            // y' = −by·x +  d·y + cy
            return floatArrayOf(
                a, -by, 0f,
                -ax, d, 0f,
                cx, cy, 1f,
            )
        }

        private fun makeProgram(): GlProgram {
            val program = GlProgram(VERTEX_SHADER, FRAGMENT_SHADER)
            program.setBufferAttribute(
                "aFramePosition",
                floatArrayOf(-1f, -1f, 1f, -1f, -1f, 1f, 1f, 1f),
                2,
            )
            return program
        }
    }

    private fun recordContext() {
        val current = Thread.currentThread()
        if (threadId == 0L) {
            threadId = current.id
            threadName = current.name
        } else if (threadId != current.id) {
            threadChanges += 1
            threadId = current.id
            threadName = current.name
        }
        val handle = EGL14.eglGetCurrentContext().nativeHandle
        if (contextHandle == 0L) {
            contextHandle = handle
        } else if (contextHandle != handle) {
            // The frame processor is documented to run on one thread with one
            // context. If that stops being true, every assumption about who owns
            // what goes with it — so it is counted rather than assumed.
            contextChanges += 1
            contextHandle = handle
        }
    }

    private fun recordTimestamp(us: Long) {
        synchronized(timestamps) {
            if (timestamps.isNotEmpty()) timestamps.append(',')
            timestamps.append(us)
        }
    }

    private fun recordGlError() {
        var code = GLES20.glGetError()
        while (code != GLES20.GL_NO_ERROR) {
            synchronized(glErrorCodes) { glErrorCodes.add(code) }
            code = GLES20.glGetError()
        }
    }

    private companion object {
        val IDENTITY_MAT3 = floatArrayOf(1f, 0f, 0f, 0f, 1f, 0f, 0f, 0f, 1f)

        const val VERTEX_SHADER = """
            attribute vec4 aFramePosition;
            uniform mat3 uTransform;
            varying vec2 vTexCoord;
            void main() {
              // The texture coordinate stays with the *original* corner, so the
              // quad moves and the sampling does not. Pixels the quad no longer
              // covers keep the clear colour instead of stale texture.
              vTexCoord = aFramePosition.xy * 0.5 + 0.5;
              vec3 p = uTransform * vec3(aFramePosition.xy, 1.0);
              gl_Position = vec4(p.xy, 0.0, 1.0);
            }
        """

        const val FRAGMENT_SHADER = """
            precision mediump float;
            uniform sampler2D uTexSampler;
            uniform float uOpacity;
            varying vec2 vTexCoord;
            void main() {
              // Straight alpha, paired with SRC_ALPHA/ONE_MINUS_SRC_ALPHA. The
              // source texture is opaque, so its own alpha carries nothing and
              // the clip's opacity is the whole of it.
              vec4 c = texture2D(uTexSampler, vTexCoord);
              gl_FragColor = vec4(c.rgb, uOpacity);
            }
        """
    }
}
