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
                val pcm = decodeToOutputFormat(context, span.uri!!, span.sourceInUs, span.sourceOutUs, span.speed)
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
                                "(source window " + span.sourceInUs + ".." + span.sourceOutUs +
                                " at speed " + span.speed + ")",
                        )
                        .toString()
                }
                contributed.put(span.id, written)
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

    /**
     * Decode one source window into the fixed output format.
     *
     * Speed is applied by Sonic on the decoded samples, which stretches time and
     * leaves pitch alone — unlike Media3's item-level speed, which resamples.
     * Rate conversion is linear interpolation and channel mapping duplicates a
     * mono source into both channels.
     */
    private fun decodeToOutputFormat(
        context: Context,
        uri: String,
        fromUs: Long,
        toUs: Long,
        speed: Float,
    ): FloatArray {
        val extractor = MediaExtractor()
        var codec: MediaCodec? = null
        try {
            if (uri.startsWith("/")) extractor.setDataSource(uri)
            else extractor.setDataSource(context, Uri.parse(uri), null)
            var track = -1
            var format: MediaFormat? = null
            for (i in 0 until extractor.trackCount) {
                val f = extractor.getTrackFormat(i)
                if ((f.getString(MediaFormat.KEY_MIME) ?: "").startsWith("audio/")) {
                    track = i; format = f; break
                }
            }
            if (track < 0 || format == null) return FloatArray(0)
            extractor.selectTrack(track)
            extractor.seekTo(fromUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)

            val sourceRate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
            val sourceChannels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
            codec = MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME)!!)
            codec.configure(format, null, null, 0)
            codec.start()

            val raw = ArrayList<Short>()
            val info = MediaCodec.BufferInfo()
            var inputDone = false
            var outputDone = false
            var guard = 0
            while (!outputDone && guard < 200_000) {
                guard += 1
                if (!inputDone) {
                    val index = codec.dequeueInputBuffer(10_000)
                    if (index >= 0) {
                        val buffer = codec.getInputBuffer(index)!!
                        val size = extractor.readSampleData(buffer, 0)
                        val time = extractor.sampleTime
                        if (size < 0 || time > toUs) {
                            codec.queueInputBuffer(index, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                            inputDone = true
                        } else {
                            codec.queueInputBuffer(index, 0, size, time, 0)
                            extractor.advance()
                        }
                    }
                }
                val index = codec.dequeueOutputBuffer(info, 10_000)
                if (index >= 0) {
                    if (info.size > 0 && info.presentationTimeUs + 100_000 >= fromUs) {
                        val buffer = codec.getOutputBuffer(index)!!
                        buffer.position(info.offset)
                        buffer.limit(info.offset + info.size)
                        val shorts = buffer.order(ByteOrder.nativeOrder()).asShortBuffer()
                        // The decoder emits whole frames, so the window starts
                        // mid-buffer; the sample offset is computed from the
                        // buffer's own timestamp rather than assumed to be zero.
                        val bufferStart = info.presentationTimeUs
                        val skipFrames = if (bufferStart < fromUs) {
                            (((fromUs - bufferStart) * sourceRate) / 1_000_000L).toInt()
                        } else {
                            0
                        }
                        var f = skipFrames
                        while (f * sourceChannels + sourceChannels <= shorts.limit()) {
                            for (c in 0 until sourceChannels) raw.add(shorts.get(f * sourceChannels + c))
                            f += 1
                        }
                    }
                    codec.releaseOutputBuffer(index, false)
                    if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) outputDone = true
                }
            }

            var pcm = ShortArray(raw.size) { raw[it] }
            if (speed != 1f) pcm = stretch(pcm, sourceRate, sourceChannels, speed)
            return toOutputFormat(pcm, sourceRate, sourceChannels)
        } catch (e: Exception) {
            return FloatArray(0)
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
        sonic.flush()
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
