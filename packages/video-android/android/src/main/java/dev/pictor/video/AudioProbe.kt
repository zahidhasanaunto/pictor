package dev.pictor.video

import android.content.Context
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.net.Uri
import org.json.JSONObject

/**
 * What a file actually contains, asked before it is allowed into a project.
 *
 * ## Why the host probes and the mixer does not
 *
 * `compileAudioMixProgram` runs in plain Node with no decoder, so it can only
 * believe what the document tells it: `metadata.hasAudio === false` means
 * silence and anything else means audio. A project that claimed audio a file
 * did not have already cost one whole export, which failed at the encoding
 * stage with nothing on screen to explain it — the encoder had been asked to
 * decode a track that was not there.
 *
 * So this is the only thing that gets to answer the question, and it answers it
 * by opening the file rather than by reading its name. A `.m4a` carrying only
 * cover art is a real thing, and it is indistinguishable from music until
 * someone looks at the tracks.
 *
 * ## Everything is an outcome
 *
 * A probe of an unreadable file is a normal result, not an exception: the user
 * picked something, and "it could not be read" is the answer. Every failure
 * comes back as `ok: false` with a reason, and nothing here throws into JS.
 *
 * Nothing in the returned JSON identifies the file. The display name is the
 * host's to carry — a `content://` URI embeds an id and sometimes a user's own
 * folder names, and none of that belongs in a log.
 */
object AudioProbe {

    /**
     * Open [uri], report its audio.
     *
     * Returns JSON: `{ok, durationUs, hasAudioTrack, seekable, mimeType}` or
     * `{ok: false, reason}`.
     */
    fun probe(context: Context, uri: String): JSONObject {
        val out = JSONObject()
        val parsed =
            try {
                Uri.parse(uri)
            } catch (e: Exception) {
                return out.put("ok", false).put("reason", "unparseable uri")
            }

        val extractor = MediaExtractor()
        try {
            extractor.setDataSource(context, parsed, null)
        } catch (e: Exception) {
            // The common real case: a picker URI whose permission has lapsed,
            // or a container no extractor on this device can open.
            extractor.release()
            return out.put("ok", false).put("reason", reasonOf(e))
        }

        try {
            var audioTrack = -1
            var mimeType = ""
            for (i in 0 until extractor.trackCount) {
                val format = extractor.getTrackFormat(i)
                val mime = format.getString(MediaFormat.KEY_MIME) ?: continue
                if (mime.startsWith("audio/")) {
                    audioTrack = i
                    mimeType = mime
                    break
                }
            }

            val durationUs = durationOf(context, parsed, extractor, audioTrack)

            /*
                Seekability, tested rather than assumed.

                Trimming, fades and preview scrubbing are all seeks, so a source
                that cannot seek would accept every edit Music offers and honour
                none of them. There is no flag for this on `MediaExtractor`, so
                the question is put to the file: seek to the middle and see
                whether the next sample actually moved. A container that ignores
                the request answers 0 and is refused.
            */
            var seekable = false
            if (audioTrack >= 0 && durationUs > 0) {
                seekable =
                    try {
                        extractor.selectTrack(audioTrack)
                        val target = durationUs / 2
                        extractor.seekTo(target, MediaExtractor.SEEK_TO_CLOSEST_SYNC)
                        val landed = extractor.sampleTime
                        // A quarter of the file is a wide margin on purpose: a
                        // sparse sync table can land well short of the target
                        // and still be perfectly seekable.
                        landed > 0 && landed > durationUs / 4
                    } catch (e: Exception) {
                        false
                    }
            }

            return out
                .put("ok", true)
                .put("durationUs", durationUs)
                .put("hasAudioTrack", audioTrack >= 0)
                .put("seekable", seekable)
                .put("mimeType", mimeType)
        } catch (e: Exception) {
            return out.put("ok", false).put("reason", reasonOf(e))
        } finally {
            extractor.release()
        }
    }

    /**
     * The track's own duration, falling back to the container's.
     *
     * A track format usually carries `KEY_DURATION`, and when it does it is the
     * more precise answer. Some containers leave it off the track and put it
     * only in the metadata, so both are asked before the file is called
     * unreadable.
     */
    private fun durationOf(
        context: Context,
        uri: Uri,
        extractor: MediaExtractor,
        audioTrack: Int,
    ): Long {
        if (audioTrack >= 0) {
            val format = extractor.getTrackFormat(audioTrack)
            if (format.containsKey(MediaFormat.KEY_DURATION)) {
                val fromTrack = format.getLong(MediaFormat.KEY_DURATION)
                if (fromTrack > 0) return fromTrack
            }
        }
        val retriever = MediaMetadataRetriever()
        return try {
            retriever.setDataSource(context, uri)
            val ms =
                retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
            // Milliseconds there, microseconds everywhere in Pictor. The wrong
            // one makes every song a thousand times too short.
            if (ms != null && ms > 0) ms * 1000 else 0
        } catch (e: Exception) {
            0
        } finally {
            try {
                retriever.release()
            } catch (e: Exception) {
                // Releasing a retriever that never opened is not a failure
                // worth reporting over the one that brought us here.
            }
        }
    }

    private fun reasonOf(e: Exception): String =
        e.javaClass.simpleName + (e.message?.let { ": $it" } ?: "")
}
