package dev.pictor.video

import android.content.Context
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.net.Uri
import java.io.File
import java.nio.ByteBuffer
import org.json.JSONObject

/**
 * One finished video file plus one finished audio file, into one MP4.
 *
 * **Encoded samples are copied, never decoded.** Transformer re-encodes audio
 * when it combines inputs — measured: 180 shard samples became 175, of which
 * only 120 were byte-identical, even with `setTransmuxAudio(true)` and a uniform
 * channel layout. A second generation of lossy audio on every export is not
 * something to accept because the API that caused it is the convenient one.
 *
 * `MediaMuxer` has no encoder. It writes the sample bytes it is given, so both
 * payloads survive by construction rather than by a flag being honoured.
 */
internal object GateMux {

    /** Copy every sample of `videoUri`'s video track and `audioUri`'s audio track. */
    fun mux(
        context: Context,
        videoUri: String,
        audioUri: String,
        output: File,
        /** Drop audio samples starting at or after this, or 0 to keep them all. */
        audioLimitUs: Long = 0,
    ): String {
        val out = JSONObject()
        val video = MediaExtractor()
        val audio = MediaExtractor()
        var muxer: MediaMuxer? = null
        try {
            open(context, video, videoUri)
            open(context, audio, audioUri)

            val videoTrack = findTrack(video, "video/")
            if (videoTrack < 0) return out.put("ok", false).put("error", "no video track").toString()
            val audioTrack = findTrack(audio, "audio/")
            if (audioTrack < 0) return out.put("ok", false).put("error", "no audio track").toString()

            video.selectTrack(videoTrack)
            audio.selectTrack(audioTrack)
            val videoFormat = video.getTrackFormat(videoTrack)
            val audioFormat = audio.getTrackFormat(audioTrack)

            muxer = MediaMuxer(output.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
            val outVideo = muxer.addTrack(videoFormat)
            val outAudio = muxer.addTrack(audioFormat)
            muxer.start()

            val videoSamples = copy(video, muxer, outVideo, 0)
            /*
              The AAC tail is dropped rather than carried.

              An encoder emits whole frames, so the last one runs past the end of
              the timeline -- measured, 74 ms past a compiled 4.5 s, which makes
              the container longer than the project and every duration a caller
              reads slightly wrong. Samples starting at or after the compiled end
              are entirely after the last visible frame, so dropping them removes
              the overhang without removing anything audible.
            */
            val audioSamples = copy(audio, muxer, outAudio, audioLimitUs)

            out.put("ok", true)
                .put("videoSamples", videoSamples)
                .put("audioSamples", audioSamples)
                .put("uri", output.absolutePath)
        } catch (e: Exception) {
            out.put("ok", false).put("error", e.javaClass.simpleName + ": " + e.message)
        } finally {
            runCatching { muxer?.stop() }
            runCatching { muxer?.release() }
            runCatching { video.release() }
            runCatching { audio.release() }
        }
        return out.toString()
    }

    private fun open(context: Context, extractor: MediaExtractor, uri: String) {
        if (uri.startsWith("/")) extractor.setDataSource(uri)
        else extractor.setDataSource(context, Uri.parse(uri), null)
    }

    private fun findTrack(extractor: MediaExtractor, prefix: String): Int {
        for (i in 0 until extractor.trackCount) {
            val mime = extractor.getTrackFormat(i).getString(MediaFormat.KEY_MIME) ?: ""
            if (mime.startsWith(prefix)) return i
        }
        return -1
    }

    private fun copy(extractor: MediaExtractor, muxer: MediaMuxer, track: Int, limitUs: Long): Int {
        val buffer = ByteBuffer.allocate(4 * 1024 * 1024)
        val info = MediaCodec.BufferInfo()
        var count = 0
        while (true) {
            buffer.clear()
            val size = extractor.readSampleData(buffer, 0)
            if (size < 0) break
            /*
              Timestamps are carried across unchanged.

              Clamping a negative one to zero would move AAC's priming samples
              into the audible timeline and shift everything after them; the
              muxer is given exactly what the source said.
            */
            val pts = extractor.sampleTime
            if (limitUs > 0 && pts >= limitUs) break
            info.offset = 0
            info.size = size
            info.presentationTimeUs = pts
            info.flags = extractor.sampleFlags
            muxer.writeSampleData(track, buffer, info)
            count += 1
            if (!extractor.advance()) break
        }
        return count
    }
}
