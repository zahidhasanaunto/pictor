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
        /** Encoder priming to remove, in output frames. Measured, never assumed. */
        audioPrimingFrames: Int = 0,
        /**
         * Checked between samples, so a cancel does not wait out the copy.
         *
         * Measured: cancelling during the mux settled in 3316 ms against a 2 s
         * target, because the only thing that could observe the request was the
         * checkpoint *after* the whole copy had finished.
         */
        keepGoing: () -> Boolean = { true },
    ): String {
        val out = JSONObject()
        val beatEpoch = ExportHeartbeat.currentEpoch()
        val video = MediaExtractor()
        val audio = MediaExtractor()
        var muxer: MediaMuxer? = null
        try {
            /*
              Beats through the silent stretch.

              Measured: the longest legitimate heartbeat gap in a whole export
              was 5.7 s, and every instance of it was here — between the last
              encoded frame and the first muxed batch, while extractors open,
              tracks are added and the muxer starts. Nothing was beating, so the
              watchdog would have had to tolerate six seconds of real silence
              and would then have been slower than the platform it exists to
              beat. Instrumenting the gap is the fix; widening the threshold
              would have been the symptom's.
            */
            ExportHeartbeat.beat("muxBatch", beatEpoch)
            open(context, video, videoUri)
            ExportHeartbeat.beat("muxBatch", beatEpoch)
            open(context, audio, audioUri)
            ExportHeartbeat.beat("muxBatch", beatEpoch)

            val videoTrack = findTrack(video, "video/")
            if (videoTrack < 0) return out.put("ok", false).put("error", "no video track").toString()
            val audioTrack = findTrack(audio, "audio/")
            if (audioTrack < 0) return out.put("ok", false).put("error", "no audio track").toString()

            video.selectTrack(videoTrack)
            audio.selectTrack(audioTrack)
            val videoFormat = video.getTrackFormat(videoTrack)
            val audioFormat = audio.getTrackFormat(audioTrack)

            muxer = MediaMuxer(output.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
            /*
              Carry the rotation across, or the video comes out sideways.

              Transformer rotates a portrait composition into a landscape coded
              frame when the encoder prefers one, and records the correction as
              an orientation hint on *its* container. Re-muxing into a fresh
              `MediaMuxer` starts from nothing, so the hint is lost and the file
              is coded landscape with no instruction to turn it back.

              Measured on a 1080x1920 project: the output was coded 1920x1080
              with no rotation metadata and no side data, and its pixels matched
              the source rotated 90 degrees counter-clockwise — mean absolute
              difference 2.30, against 12.49 for the unrotated source. Nothing
              downstream could have known: the frame is landscape and says so.

              `KEY_ROTATION` is what the extractor reports for the intermediate;
              it is absent when there is nothing to correct, and a hint of zero
              is the same as no hint.
            */
            val rotation =
                if (videoFormat.containsKey(MediaFormat.KEY_ROTATION)) {
                    videoFormat.getInteger(MediaFormat.KEY_ROTATION)
                } else {
                    0
                }
            if (rotation != 0) muxer.setOrientationHint(rotation)
            out.put("orientationHint", rotation)
            val outVideo = muxer.addTrack(videoFormat)
            val outAudio = muxer.addTrack(audioFormat)
            muxer.start()
            ExportHeartbeat.beat("muxBatch", beatEpoch)

            /*
              Priming is removed in whole access units, because that is the only
              granularity available without decoding.

              AAC carries 1024 frames per unit and its priming is a whole number
              of them, so the measured delay is quantised to that grid and the
              residual reported rather than absorbed. Rounding to the nearest
              unit is not the same as assuming a value: 2045 measured frames
              become two units and a residual of -3 frames (-0.06 ms), while a
              measurement that genuinely disagreed with the grid would show up as
              a residual worth looking at instead of a silent 21 ms error.
            */
            val frameSize = 1024
            val dropUnits =
                if (audioPrimingFrames > 0) Math.round(audioPrimingFrames.toDouble() / frameSize).toInt()
                else 0
            val audioRate =
                if (audioFormat.containsKey(MediaFormat.KEY_SAMPLE_RATE))
                    audioFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                else 48_000
            val shiftUs = dropUnits.toLong() * frameSize * 1_000_000L / audioRate
            out.put("primingFrames", audioPrimingFrames)
                .put("primingUnitsDropped", dropUnits)
                .put("primingResidualFrames", audioPrimingFrames - dropUnits * frameSize)
                .put("primingShiftUs", shiftUs)

            val videoSamples = copy(video, muxer, outVideo, 0, 0, 0, beatEpoch, keepGoing)
            /*
              The AAC tail is dropped rather than carried.

              An encoder emits whole frames, so the last one runs past the end of
              the timeline -- measured, 74 ms past a compiled 4.5 s, which makes
              the container longer than the project and every duration a caller
              reads slightly wrong. Samples starting at or after the compiled end
              are entirely after the last visible frame, so dropping them removes
              the overhang without removing anything audible.
            */
            // Skipped entirely if the video copy stopped: there is nothing to
            // finish, and copying an audio track into a file nobody will keep is
            // the wait a cancel exists to avoid.
            val audioSamples =
                if (videoSamples < 0) -1
                else copy(audio, muxer, outAudio, audioLimitUs, dropUnits, shiftUs, beatEpoch, keepGoing)

            if (videoSamples < 0 || audioSamples < 0) {
                out.put("ok", false).put("cancelled", true).put("error", "cancelled during mux")
            } else {
                out.put("ok", true)
                    .put("videoSamples", videoSamples)
                    .put("audioSamples", audioSamples)
                    .put("uri", output.absolutePath)
            }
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

    private fun copy(
        extractor: MediaExtractor,
        muxer: MediaMuxer,
        track: Int,
        limitUs: Long,
        dropUnits: Int,
        shiftUs: Long,
        beatEpoch: Long,
        keepGoing: () -> Boolean,
    ): Int {
        val buffer = ByteBuffer.allocate(4 * 1024 * 1024)
        val info = MediaCodec.BufferInfo()
        var count = 0
        var skipped = 0
        while (true) {
            // Negative is not a count: it tells the caller the copy stopped
            // because it was asked to, not because it ran out of samples.
            if (!keepGoing()) return -1
            buffer.clear()
            val size = extractor.readSampleData(buffer, 0)
            if (size < 0) break
            /*
              Timestamps are carried across unchanged.

              Clamping a negative one to zero would move AAC's priming samples
              into the audible timeline and shift everything after them; the
              muxer is given exactly what the source said.
            */
            var pts = extractor.sampleTime
            if (skipped < dropUnits) {
                // Priming units are discarded whole; nothing decodable is lost
                // because nothing in them is content.
                skipped += 1
                if (!extractor.advance()) break
                continue
            }
            /*
              Rebased, then limited.

              The tail limit is a statement about the finished timeline, so it
              has to be applied to the timestamps the file will actually carry --
              comparing against the pre-shift value would trim a different
              amount of audio than the caller asked for.
            */
            pts -= shiftUs
            if (limitUs > 0 && pts >= limitUs) break
            info.offset = 0
            info.size = size
            info.presentationTimeUs = pts
            info.flags = extractor.sampleFlags
            muxer.writeSampleData(track, buffer, info)
            count += 1
            // A batch rather than every sample: enough to prove the copy is
            // alive without making the beat itself the work.
            if (count % 8 == 0) ExportHeartbeat.beat("muxBatch", beatEpoch)
            if (!extractor.advance()) break
        }
        return count
    }
}
