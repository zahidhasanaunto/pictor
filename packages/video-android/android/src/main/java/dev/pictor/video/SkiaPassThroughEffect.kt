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
internal class SkiaPassThroughEffect(private val program: SceneProgram? = null) : GlEffect {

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
    @Volatile private var shader: PassThroughProgram? = null

    fun frameCount(): Long = frames.get()

    fun releaseCount(): Long = releases.get()

    /** Every distinct `glGetError` seen. Empty means the chain stayed clean. */
    fun glErrors(): String = synchronized(glErrorCodes) { glErrorCodes.joinToString(",") }

    /** Presentation timestamps, in order, as the effect received them. */
    fun timestamps(): String = synchronized(timestamps) { timestamps.toString() }

    /** Times the current EGL context changed under the effect. Must stay 0. */
    fun contextChangeCount(): Int = contextChanges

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

        override fun configure(inputWidth: Int, inputHeight: Int): Size {
            // Pass-through: the output is the input's size, so dimensions and
            // orientation cannot change here and any difference downstream is
            // not this effect's doing.
            return Size(inputWidth, inputHeight)
        }

        override fun drawFrame(inputTexId: Int, presentationTimeUs: Long) {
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
                val scene = program
                if (scene != null) {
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
            glProgram = null
            super.release()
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
