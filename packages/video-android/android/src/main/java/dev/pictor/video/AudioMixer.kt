package dev.pictor.video

import android.content.Context
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.net.Uri
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.SonicAudioProcessor
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.max
import kotlin.math.min
import org.json.JSONObject

/**
 * The whole timeline's audio, mixed once and encoded once.
 *
 * Driven **exclusively by `AudioMixProgram`**. There is no `AudioItem` here, no
 * `kind`, no duration policy and no notion of what a muted clip is: the plan
 * carries source windows, sample-accurate placements and gain envelopes, and
 * this executes them. Anything else would be a second interpreter of the
 * project.
 *
 * ## One output format, chosen rather than inherited
 *
 * **48 000 Hz, 2 channels, 32-bit float** while mixing. Sources arrive at
 * whatever rate and channel count they were recorded at; every one is brought
 * to this before it is summed, so the mix never has to ask what format it is
 * working in. Float because summation must be able to exceed full scale before
 * it is clipped — see below.
 *
 * ## Time is integer arithmetic, converted once
 *
 * [sampleAt] is the only conversion between timeline microseconds and sample
 * indices, and it divides rather than accumulates. Advancing a running position
 * by a rounded microsecond count per buffer loses a fraction of a sample each
 * time, and over a few minutes that is audible drift — which is exactly the bug
 * that never reproduces on a short test.
 *
 * Every plan boundary becomes a half-open sample range **once**, before mixing,
 * and gain is evaluated from the absolute sample position. A buffer boundary
 * therefore cannot change the envelope: the same mix computed with any buffer
 * size is the same PCM.
 *
 * ## Sum, then saturate, once
 *
 * Contributions are added at full float precision and clipped to `[-1, 1]`
 * **after all of them**. Saturating each contribution as it arrives would clip
 * sounds that the sum never made loud, and would make the result depend on the
 * order they were mixed in.
 */
internal object AudioMixer {

    const val SAMPLE_RATE = 48_000
    const val CHANNELS = 2

    /**
     * Timeline microseconds to an output sample index.
     *
     * Integer division from the absolute time, never an accumulated step.
     */
    fun sampleAt(timeUs: Long): Long = Math.floorDiv(timeUs * SAMPLE_RATE.toLong(), 1_000_000L)

    /** The inverse, for evaluating an envelope at a known sample. */
    fun timeAt(sample: Long): Long = Math.floorDiv(sample * 1_000_000L, SAMPLE_RATE.toLong())

    private class Ramp(val fromUs: Long, val toUs: Long, val fromGain: Double, val toGain: Double)

    private class Span(
        val id: String,
        val uri: String?,
        val startSample: Long,
        val endSample: Long,
        val sourceInUs: Long,
        val sourceOutUs: Long,
        val speed: Float,
        val gain: Double,
        val ramps: List<Ramp>,
        val silent: Boolean,
    )

    /**
     * Mix and encode.
     *
     * `urisJson` maps span id to a host-resolved URI; a span whose id is absent
     * and which is not silent fails the mix rather than being skipped.
     */
    fun mix(
        context: Context,
        programJson: String,
        urisJson: String,
        output: File,
        /**
         * Encoder input buffer size, for proving it does not matter.
         *
         * The mix itself cannot depend on it — contributions are accumulated by
         * absolute sample position, not by walking buffers — so varying it and
         * getting the same PCM is a check on that claim rather than a knob
         * anyone should turn.
         */
        maxInputSize: Int = 64 * 1024,
    ): String {
        val out = JSONObject()
        try {
            val program = JSONObject(programJson)
            if (program.optInt("version", -1) != 1) {
                return out.put("ok", false).put("error", "unsupported mix version").toString()
            }
            if (program.optString("rule", "") != "sum-then-saturate") {
                return out.put("ok", false)
                    .put("error", "unknown mix rule '" + program.optString("rule") + "'").toString()
            }
            val durationUs = program.optLong("durationUs", -1)
            if (durationUs <= 0) return out.put("ok", false).put("error", "no duration").toString()
            val uris = JSONObject(urisJson)

            val spans = ArrayList<Span>()
            val array = program.optJSONArray("spans")
                ?: return out.put("ok", false).put("error", "no spans").toString()
            for (i in 0 until array.length()) {
                val s = array.getJSONObject(i)
                val id = s.getString("id")
                val silent = s.optBoolean("silent", false)
                val uri = if (uris.has(id)) uris.getString(id) else null
                if (!silent && uri == null) {
                    return out.put("ok", false)
                        .put("error", "span '" + id + "' has no resolved source").toString()
                }
                val ramps = ArrayList<Ramp>()
                s.optJSONArray("ramps")?.let { r ->
                    for (k in 0 until r.length()) {
                        val ramp = r.getJSONObject(k)
                        ramps.add(
                            Ramp(
                                ramp.getLong("fromUs"), ramp.getLong("toUs"),
                                ramp.getDouble("fromGain"), ramp.getDouble("toGain"),
                            ),
                        )
                    }
                }
                // Half-open, converted once. Nothing downstream re-derives it.
                spans.add(
                    Span(
                        id, uri,
                        sampleAt(s.getLong("startUs")), sampleAt(s.getLong("endUs")),
                        s.getLong("sourceInUs"), s.getLong("sourceOutUs"),
                        s.optDouble("speed", 1.0).toFloat(), s.optDouble("gain", 1.0),
                        ramps, silent,
                    ),
                )
            }

            val totalSamples = sampleAt(durationUs)
            if (totalSamples <= 0) return out.put("ok", false).put("error", "empty timeline").toString()
            val mixed = FloatArray((totalSamples * CHANNELS).toInt())

            val contributed = JSONObject()
            for (span in spans) {
                if (span.silent) {
                    // An empty contribution. Nothing is generated and nothing is
                    // decoded: the accumulator is already zero here.
                    contributed.put(span.id, 0)
                    continue
                }
                val decoded = decodeToOutputFormat(
                    context, span.uri!!, span.sourceInUs, span.sourceOutUs, span.speed,
                )
                val pcm = decoded.pcm
                var written = 0L
                val wanted = span.endSample - span.startSample
                var i = 0L
                while (i < wanted) {
                    val outSample = span.startSample + i
                    if (outSample >= totalSamples) break
                    val srcIndex = (i * CHANNELS).toInt()
                    if (srcIndex + CHANNELS > pcm.size) break
                    // Absolute position, so a buffer boundary cannot move the
                    // envelope.
                    val g = gainAt(span, timeAt(outSample))
                    val dst = (outSample * CHANNELS).toInt()
                    for (c in 0 until CHANNELS) {
                        mixed[dst + c] += (pcm[srcIndex + c] * g).toFloat()
                    }
                    written += 1
                    i += 1
                }
                /*
                  A span that should sound and contributes nothing is an error.

                  Returning a mix that is quietly missing a clip produces a file
                  nothing downstream can tell from one that never had it — the
                  same failure mode this pipeline refuses everywhere else. It is
                  raised here rather than left to a listener to notice.
                */
                if (written == 0L) {
                    return out.put("ok", false)
                        .put(
                            "error",
                            "span '" + span.id + "' contributed no samples " +
                                "(window " + span.sourceInUs + ".." + span.sourceOutUs +
                                " at speed " + span.speed + "; decoded " + decoded.decodedFrames +
                                ", cropped " + decoded.croppedFrames +
                                ", stretched " + decoded.stretchedFrames +
                                ", output " + decoded.outputFrames +
                                ", source " + decoded.sourceRate + "Hz x" + decoded.sourceChannels +
                                " " + decoded.encoding + ")",
                        )
                        .toString()
                }
                // Recorded against what was asked for: a decoder can only start
                // on a frame boundary, so a window may be short by part of one.
                contributed.put(span.id, written.toString() + "/" + wanted.toString())
            }

            // Saturated once, after every contribution.
            for (i in mixed.indices) {
                mixed[i] = max(-1f, min(1f, mixed[i]))
            }

            val encoded = encode(mixed, output, maxInputSize)
            if (!encoded.optBoolean("ok", false)) return encoded.toString()

            out.put("ok", true)
                .put("uri", output.absolutePath)
                .put("sampleRate", SAMPLE_RATE)
                .put("channels", CHANNELS)
                .put("totalSamples", totalSamples)
                .put("contributed", contributed)
                .put("encodedSamples", encoded.optInt("samples"))
        } catch (e: Exception) {
            out.put("ok", false).put("error", e.javaClass.simpleName + ": " + e.message)
        }
        return out.toString()
    }

    /**
     * Decode one window and report every stage, without mixing.
     *
     * The point is to run the identical window at 1x and at another rate: if
     * the cropped frame counts match and only the stretched count differs, the
     * stretch is responsible; if the cropped counts differ, the decode is.
     */
    fun probeDecode(context: Context, uri: String, fromUs: Long, toUs: Long, speed: Float): String {
        val out = JSONObject()
        return try {
            val d = decodeToOutputFormat(context, uri, fromUs, toUs, speed)
            out.put("ok", true).put("stage", "complete")
                .put("decodedFrames", d.decodedFrames)
                .put("croppedFrames", d.croppedFrames)
                .put("stretchedFrames", d.stretchedFrames)
                .put("outputFrames", d.outputFrames)
                .put("sourceRate", d.sourceRate)
                .put("sourceChannels", d.sourceChannels)
                .put("encoding", d.encoding)
                .toString()
        } catch (e: DecodeFailure) {
            out.put("ok", false).put("stage", e.stage).put("error", e.message).toString()
        } catch (e: Exception) {
            out.put("ok", false).put("stage", "unexpected")
                .put("error", e.javaClass.simpleName + ": " + e.message).toString()
        }
    }

    /**
     * Run [stretch] alone on synthetic PCM.
     *
     * No decoder, no file: a tone generated in memory, so a wrong answer here
     * cannot be blamed on a source.
     */
    fun probeStretch(rate: Int, channels: Int, frames: Int, speed: Float): String {
        val out = JSONObject()
        return try {
            val pcm = ShortArray(frames * channels)
            for (f in 0 until frames) {
                val v = (Math.sin(2.0 * Math.PI * 440.0 * f / rate) * 16000).toInt().toShort()
                for (c in 0 until channels) pcm[f * channels + c] = v
            }
            val stretched = stretch(pcm, rate, channels, speed)
            out.put("ok", true)
                .put("inFrames", frames)
                .put("outFrames", if (channels > 0) stretched.size / channels else 0)
                .put("expected", (frames / speed).toInt())
                .toString()
        } catch (e: Exception) {
            out.put("ok", false).put("error", e.javaClass.simpleName + ": " + e.message).toString()
        }
    }

    /** The plan's envelope, evaluated at an absolute instant. */
    private fun gainAt(span: Span, timeUs: Long): Double {
        var factor = span.gain
        for (ramp in span.ramps) {
            factor *= when {
                timeUs <= ramp.fromUs -> ramp.fromGain
                timeUs >= ramp.toUs -> ramp.toGain
                else -> {
                    val t = (timeUs - ramp.fromUs).toDouble() / (ramp.toUs - ramp.fromUs).toDouble()
                    ramp.fromGain + (ramp.toGain - ramp.fromGain) * t
                }
            }
        }
        return factor
    }

    /** What each stage produced, so a failure names the stage that caused it. */
    class Decoded(
        val pcm: FloatArray,
        val decodedFrames: Int,
        val croppedFrames: Int,
        val stretchedFrames: Int,
        val outputFrames: Int,
        val sourceRate: Int,
        val sourceChannels: Int,
        val encoding: String,
    )

    /** A stage failed. Never converted to silence. */
    class DecodeFailure(val stage: String, message: String) : Exception(message)

    /**
     * Decode one source window into the fixed output format.
     *
     * **Nothing here turns an exception into empty PCM.** The previous version
     * caught everything and returned a zero-length array, so a decode that never
     * ran and a window that was genuinely silent looked identical — and a clip
     * whose audio vanished reported success. Each stage now records what it
     * produced and a failure names the stage.
     *
     * The window is intersected with `[sourceIn, sourceOut)` in **source frame
     * indices**, computed rationally from each buffer's own timestamp. Both ends
     * are cropped: the earlier code trimmed only the front, so the final buffer
     * ran past `sourceOut` by up to one decoder frame.
     *
     * The decoder's **actual output format** is used, not the compressed input
     * format. A decoder may resample, downmix, or emit float; assuming the
     * compressed header describes the decoded buffers is how a correct decode
     * gets read at the wrong stride.
     */
    private fun decodeToOutputFormat(
        context: Context,
        uri: String,
        fromUs: Long,
        toUs: Long,
        speed: Float,
    ): Decoded {
        val extractor = MediaExtractor()
        var codec: MediaCodec? = null
        try {
            if (uri.startsWith("/")) extractor.setDataSource(uri)
            else extractor.setDataSource(context, Uri.parse(uri), null)
            var track = -1
            var inputFormat: MediaFormat? = null
            for (i in 0 until extractor.trackCount) {
                val f = extractor.getTrackFormat(i)
                if ((f.getString(MediaFormat.KEY_MIME) ?: "").startsWith("audio/")) {
                    track = i; inputFormat = f; break
                }
            }
            if (track < 0 || inputFormat == null) {
                throw DecodeFailure("find-track", "no audio track in $uri")
            }
            extractor.selectTrack(track)
            /*
              Seek a run-up before the window, not to its edge.

              An AAC decoder discards its first output frames after a seek as
              priming, so seeking to `fromUs` loses the head of the very window
              being asked for -- measured at 683 of 88 200 frames, which showed
              up as each clip's audio ending ~15 ms early rather than as an
              obvious failure. Starting earlier gives the decoder that priming
              room; the exact half-open crop below discards the surplus, so the
              run-up costs decode time and changes no sample.
            */
            val PRIMING_US = 250_000L
            extractor.seekTo(maxOf(0L, fromUs - PRIMING_US), MediaExtractor.SEEK_TO_PREVIOUS_SYNC)

            codec = MediaCodec.createDecoderByType(inputFormat.getString(MediaFormat.KEY_MIME)!!)
            codec.configure(inputFormat, null, null, 0)
            codec.start()

            // Replaced the moment the decoder announces its real output format.
            var rate = inputFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)
            var channels = inputFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
            var encoding = android.media.AudioFormat.ENCODING_PCM_16BIT

            val raw = ArrayList<Short>()
            var decodedFrames = 0
            val info = MediaCodec.BufferInfo()
            var inputDone = false
            var outputDone = false
            var iterations = 0
            while (!outputDone) {
                iterations += 1
                if (iterations > 1_000_000) {
                    // A guard that is hit is a failure, not a result.
                    throw DecodeFailure("decode-loop", "decoder did not finish within 1e6 iterations")
                }
                if (!inputDone) {
                    val index = codec.dequeueInputBuffer(10_000)
                    if (index >= 0) {
                        val buffer = codec.getInputBuffer(index)!!
                        val size = extractor.readSampleData(buffer, 0)
                        val time = extractor.sampleTime
                        // A sample *at* sourceOut is outside a half-open window.
                        if (size < 0 || time >= toUs) {
                            codec.queueInputBuffer(index, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                            inputDone = true
                        } else {
                            codec.queueInputBuffer(index, 0, size, time, 0)
                            extractor.advance()
                        }
                    }
                }
                val index = codec.dequeueOutputBuffer(info, 10_000)
                if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    val actual = codec.outputFormat
                    rate = actual.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                    channels = actual.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                    if (actual.containsKey(MediaFormat.KEY_PCM_ENCODING)) {
                        encoding = actual.getInteger(MediaFormat.KEY_PCM_ENCODING)
                    }
                    if (encoding != android.media.AudioFormat.ENCODING_PCM_16BIT &&
                        encoding != android.media.AudioFormat.ENCODING_PCM_FLOAT
                    ) {
                        throw DecodeFailure("pcm-encoding", "unsupported PCM encoding $encoding")
                    }
                } else if (index >= 0) {
                    if (info.size > 0) {
                        val buffer = codec.getOutputBuffer(index)!!
                        buffer.position(info.offset)
                        buffer.limit(info.offset + info.size)
                        val bytesPerSample = if (encoding == android.media.AudioFormat.ENCODING_PCM_FLOAT) 4 else 2
                        val frames = info.size / (bytesPerSample * channels)
                        decodedFrames += frames
                        /*
                          Intersected in source frame indices, from this buffer's
                          own timestamp. Rational, not accumulated, so a long
                          window cannot drift away from the plan.
                        */
                        val bufferStart = Math.floorDiv(info.presentationTimeUs * rate, 1_000_000L)
                        val windowStart = Math.floorDiv(fromUs * rate, 1_000_000L)
                        val windowEnd = Math.floorDiv(toUs * rate, 1_000_000L)
                        val take0 = max(bufferStart, windowStart)
                        val take1 = min(bufferStart + frames, windowEnd)
                        if (take1 > take0) {
                            val ordered = buffer.order(ByteOrder.nativeOrder())
                            if (encoding == android.media.AudioFormat.ENCODING_PCM_FLOAT) {
                                val floats = ordered.asFloatBuffer()
                                for (f in take0 until take1) {
                                    val local = (f - bufferStart).toInt()
                                    for (c in 0 until channels) {
                                        val v = floats.get(local * channels + c)
                                        raw.add((max(-1f, min(1f, v)) * 32767f).toInt().toShort())
                                    }
                                }
                            } else {
                                val shorts = ordered.asShortBuffer()
                                for (f in take0 until take1) {
                                    val local = (f - bufferStart).toInt()
                                    for (c in 0 until channels) raw.add(shorts.get(local * channels + c))
                                }
                            }
                        }
                    }
                    codec.releaseOutputBuffer(index, false)
                    if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) outputDone = true
                }
            }

            val cropped = ShortArray(raw.size) { raw[it] }
            val croppedFrames = if (channels > 0) cropped.size / channels else 0
            val stretched = if (speed != 1f) stretch(cropped, rate, channels, speed) else cropped
            val stretchedFrames = if (channels > 0) stretched.size / channels else 0
            val out = toOutputFormat(stretched, rate, channels)
            return Decoded(
                out, decodedFrames, croppedFrames, stretchedFrames, out.size / CHANNELS,
                rate, channels,
                if (encoding == android.media.AudioFormat.ENCODING_PCM_FLOAT) "float" else "pcm16",
            )
        } finally {
            runCatching { codec?.stop() }
            runCatching { codec?.release() }
            runCatching { extractor.release() }
        }
    }

    /**
     * Time-stretch without moving pitch, via Sonic on raw PCM.
     *
     * Sonic buffers: `queueInput` may consume only part of a buffer, and output
     * keeps arriving after end-of-stream. Reading it once and stopping at the
     * first empty buffer returns almost nothing — which showed up as a
     * speed-changed clip contributing an rms of 0.042 while every clip at rate 1
     * was fine.
     */
    private fun stretch(pcm: ShortArray, rate: Int, channels: Int, speed: Float): ShortArray {
        val sonic = SonicAudioProcessor()
        sonic.setSpeed(speed)
        val format = AudioProcessor.AudioFormat(rate, channels, android.media.AudioFormat.ENCODING_PCM_16BIT)
        sonic.configure(format)
        /*
          The overload that exists, not the one that reads better.

          `AudioProcessor.flush()` is a `default` method that throws
          "AudioProcessor must implement at least one #flush() overload" — so
          every rate change failed here, at every sample rate, channel count and
          input size. The old code caught that and returned empty PCM, which is
          how a clip's audio disappeared while the export reported success.
        */
        sonic.flush(AudioProcessor.StreamMetadata.DEFAULT)
        val input = ByteBuffer.allocateDirect(pcm.size * 2).order(ByteOrder.nativeOrder())
        input.asShortBuffer().put(pcm)
        input.limit(pcm.size * 2)
        val collected = ArrayList<Short>(pcm.size)

        fun drain() {
            while (true) {
                val output = sonic.getOutput()
                if (!output.hasRemaining()) return
                val shorts = output.order(ByteOrder.nativeOrder()).asShortBuffer()
                while (shorts.hasRemaining()) collected.add(shorts.get())
            }
        }

        var guard = 0
        while (input.hasRemaining() && guard < 100_000) {
            guard += 1
            sonic.queueInput(input)
            drain()
        }
        sonic.queueEndOfStream()
        guard = 0
        while (!sonic.isEnded && guard < 100_000) {
            guard += 1
            drain()
        }
        drain()
        runCatching { sonic.reset() }
        return ShortArray(collected.size) { collected[it] }
    }

    /** Linear resample and channel map into 48 kHz stereo float. */
    private fun toOutputFormat(pcm: ShortArray, rate: Int, channels: Int): FloatArray {
        if (pcm.isEmpty() || channels <= 0) return FloatArray(0)
        val frames = pcm.size / channels
        val outFrames = ((frames.toLong() * SAMPLE_RATE) / rate).toInt()
        val out = FloatArray(outFrames * CHANNELS)
        for (i in 0 until outFrames) {
            // Position in source frames, as a rational rather than an
            // accumulated step, so a long span cannot drift.
            val pos = (i.toDouble() * rate) / SAMPLE_RATE
            val i0 = pos.toInt()
            val i1 = min(frames - 1, i0 + 1)
            val t = pos - i0
            for (c in 0 until CHANNELS) {
                // Mono duplicates into both channels; anything wider takes the
                // matching channel.
                val sc = if (channels == 1) 0 else min(channels - 1, c)
                val a = pcm[i0 * channels + sc] / 32768f
                val b = pcm[i1 * channels + sc] / 32768f
                out[i * CHANNELS + c] = (a + (b - a) * t).toFloat()
            }
        }
        return out
    }

    /** Encode the finished timeline to AAC, once. */
    private fun encode(mixed: FloatArray, output: File, maxInputSize: Int): JSONObject {
        val result = JSONObject()
        var codec: MediaCodec? = null
        var muxer: MediaMuxer? = null
        try {
            val format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, SAMPLE_RATE, CHANNELS)
            format.setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
            format.setInteger(MediaFormat.KEY_BIT_RATE, 128_000)
            format.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, maxInputSize)
            codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
            codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            codec.start()
            muxer = MediaMuxer(output.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)

            var track = -1
            var started = false
            val info = MediaCodec.BufferInfo()
            var written = 0
            var offset = 0
            var inputDone = false
            var guard = 0
            while (guard < 500_000) {
                guard += 1
                if (!inputDone) {
                    val index = codec.dequeueInputBuffer(10_000)
                    if (index >= 0) {
                        val buffer = codec.getInputBuffer(index)!!
                        buffer.clear()
                        val capacity = buffer.remaining() / 2
                        val count = min(capacity, mixed.size - offset)
                        if (count <= 0) {
                            codec.queueInputBuffer(index, 0, 0, presentationOf(offset), MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                            inputDone = true
                        } else {
                            val shorts = buffer.order(ByteOrder.nativeOrder()).asShortBuffer()
                            for (i in 0 until count) {
                                shorts.put((mixed[offset + i] * 32767f).toInt().toShort())
                            }
                            codec.queueInputBuffer(index, 0, count * 2, presentationOf(offset), 0)
                            offset += count
                        }
                    }
                }
                val index = codec.dequeueOutputBuffer(info, 10_000)
                if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    track = muxer.addTrack(codec.outputFormat)
                    muxer.start()
                    started = true
                } else if (index >= 0) {
                    if (info.size > 0 && started &&
                        (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0
                    ) {
                        val buffer = codec.getOutputBuffer(index)!!
                        muxer.writeSampleData(track, buffer, info)
                        written += 1
                    }
                    codec.releaseOutputBuffer(index, false)
                    if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) break
                }
            }
            result.put("ok", true).put("samples", written)
        } catch (e: Exception) {
            result.put("ok", false).put("error", "encode: " + e.javaClass.simpleName + ": " + e.message)
        } finally {
            runCatching { codec?.stop() }
            runCatching { codec?.release() }
            runCatching { muxer?.stop() }
            runCatching { muxer?.release() }
        }
        return result
    }

    private fun presentationOf(interleavedOffset: Int): Long =
        timeAt((interleavedOffset / CHANNELS).toLong())
}
