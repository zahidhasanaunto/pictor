package dev.pictor.video

import android.content.Context
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaFormat
import android.media.metrics.LogSessionId
import android.os.Build
import androidx.annotation.RequiresApi
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.transformer.Codec
import androidx.media3.transformer.DefaultCodec
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.ExportException

/**
 * An encoder told to repeat its last frame if nothing new arrives.
 *
 * `KEY_REPEAT_PREVIOUS_FRAME_AFTER` is the only frame-*repetition* mechanism
 * Media3 can reach without a custom shader program, and slow motion needs
 * repetition: `FrameDropEffect` can thin a stream toward a target rate but
 * cannot thicken one. This exists to find out whether that mechanism is a
 * production answer or only a plausible-looking one.
 *
 * **It is expected to fail a specific test, and the test was chosen first.** The
 * encoder sits *downstream* of the GL pipeline, so a frame it repeats was never
 * drawn by the scene interpreter. If the repeated frames do not pass through the
 * interpreter then overlays, transforms and opacity cannot be applied to them,
 * and the mechanism is rejected however correct the timestamps look. Measuring
 * scene executions against output frames is what tells those apart.
 *
 * Gate-only. Nothing here is reachable from a public exporter.
 */
@UnstableApi
@RequiresApi(Build.VERSION_CODES.S)
internal class RepeatingEncoderFactory(
    private val context: Context,
    /** Repeat the previous frame after this long with no new one. */
    private val repeatAfterUs: Long,
    private val targetFps: Int,
) : Codec.EncoderFactory {

    private val fallback = DefaultEncoderFactory.Builder(context).build()

    override fun createForAudioEncoding(format: Format, logSessionId: LogSessionId?): Codec =
        fallback.createForAudioEncoding(format, logSessionId)

    override fun createForVideoEncoding(format: Format, logSessionId: LogSessionId?): Codec {
        val mime = MimeTypes.VIDEO_H264
        val name = encoderFor(mime)
            ?: throw ExportException.createForCodec(
                IllegalStateException("no encoder for $mime"),
                ExportException.ERROR_CODE_ENCODING_FAILED,
                ExportException.CodecInfo(
                    /* configurationFormat= */ format.toString(),
                    /* isVideo= */ true,
                    /* isDecoder= */ false,
                    /* name= */ null,
                ),
            )

        val mediaFormat = MediaFormat.createVideoFormat(mime, format.width, format.height)
        mediaFormat.setInteger(
            MediaFormat.KEY_COLOR_FORMAT,
            MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface,
        )
        // A bitrate the encoder will accept for this size; the gate compares
        // cadence, not quality, and a missing bitrate is a configure failure.
        val bitrate = if (format.averageBitrate != Format.NO_VALUE) format.averageBitrate else 4_000_000
        mediaFormat.setInteger(MediaFormat.KEY_BIT_RATE, bitrate)
        mediaFormat.setInteger(MediaFormat.KEY_FRAME_RATE, targetFps)
        mediaFormat.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
        if (repeatAfterUs > 0) {
            mediaFormat.setLong(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, repeatAfterUs)
        }

        return DefaultCodec(
            context,
            format,
            mediaFormat,
            name,
            /* isDecoder= */ false,
            /* outputSurface= */ null,
        )
    }

    private fun encoderFor(mime: String): String? {
        val list = MediaCodecList(MediaCodecList.REGULAR_CODECS)
        for (info in list.codecInfos) {
            if (!info.isEncoder) continue
            if (info.supportedTypes.any { it.equals(mime, ignoreCase = true) }) return info.name
        }
        return null
    }
}
