package dev.pictor.video

import android.content.Context
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs

/**
 * Decoded **display-space** frames, for the gate's pixel floor.
 *
 * `MediaMetadataRetriever` returns frames with the container's rotation already
 * applied, which is the only space in which "does this look the same" is a
 * meaningful question. Comparing stored dimensions instead is how a 1080×1920
 * file carrying a rotation flag and a 1920×1080 file with the orientation baked
 * in look like a difference when they display identically — the exact ambiguity
 * that stalled the first run of this gate.
 *
 * Nothing here encodes or exports. It reads files back and reports numbers.
 */
internal object GateFrames {

    /** What one file looks like, in display space. */
    private class Reader(context: Context, uri: String) : AutoCloseable {
        val mmr = MediaMetadataRetriever()

        init {
            if (uri.startsWith("/")) {
                mmr.setDataSource(uri)
            } else {
                mmr.setDataSource(context, Uri.parse(uri))
            }
        }

        fun meta(key: Int): String = mmr.extractMetadata(key) ?: ""

        fun frameAt(us: Long): Bitmap? =
            mmr.getFrameAtTime(us, MediaMetadataRetriever.OPTION_CLOSEST)

        override fun close() {
            runCatching { mmr.release() }
        }
    }

    /**
     * Compare two files at `timestampsUs`, in display space.
     *
     * Returns per-timestamp statistics rather than a verdict: the threshold is
     * the caller's to freeze, and freezing it here would be choosing it after
     * seeing the numbers.
     */
    fun compare(
        context: Context,
        leftUri: String,
        rightUri: String,
        timestampsUs: LongArray,
    ): String {
        val out = JSONObject()
        try {
            Reader(context, leftUri).use { left ->
                Reader(context, rightUri).use { right ->
                    out.put("leftDisplay", describe(left))
                    out.put("rightDisplay", describe(right))
                    val samples = JSONArray()
                    var worstMax = 0
                    var worstMeanTimesThousand = 0L
                    for (us in timestampsUs) {
                        val a = left.frameAt(us)
                        val b = right.frameAt(us)
                        val sample = JSONObject().put("timeUs", us)
                        if (a == null || b == null) {
                            sample.put("error", "no frame")
                        } else if (a.width != b.width || a.height != b.height) {
                            // A real difference, and not one a tolerance can
                            // absorb: the two do not display at the same size.
                            sample.put("error", "display size ${a.width}x${a.height} vs ${b.width}x${b.height}")
                        } else {
                            val stats = diff(a, b)
                            sample.put("width", a.width).put("height", a.height)
                            sample.put("maxDelta", stats.maxDelta)
                            sample.put("meanDelta", stats.meanDelta)
                            sample.put("differingPermille", stats.differingPermille)
                            if (stats.maxDelta > worstMax) worstMax = stats.maxDelta
                            val meanK = (stats.meanDelta * 1000).toLong()
                            if (meanK > worstMeanTimesThousand) worstMeanTimesThousand = meanK
                        }
                        a?.recycle()
                        b?.recycle()
                        samples.put(sample)
                    }
                    out.put("samples", samples)
                    out.put("worstMaxDelta", worstMax)
                    out.put("worstMeanDelta", worstMeanTimesThousand / 1000.0)
                    out.put("ok", true)
                }
            }
        } catch (e: Exception) {
            out.put("ok", false).put("error", "${e.javaClass.simpleName}: ${e.message}")
        }
        return out.toString()
    }

    private fun describe(reader: Reader): JSONObject {
        // Stored dimensions *and* the rotation, so display space can be derived
        // rather than guessed — and a first frame, which is display space by
        // construction.
        val storedW = reader.meta(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)
        val storedH = reader.meta(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)
        val rotation = reader.meta(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)
        val first = reader.frameAt(0)
        val json = JSONObject()
            .put("storedWidth", storedW)
            .put("storedHeight", storedH)
            .put("rotationDegrees", rotation)
            .put("durationMs", reader.meta(MediaMetadataRetriever.METADATA_KEY_DURATION))
            .put("frameCount", reader.meta(MediaMetadataRetriever.METADATA_KEY_VIDEO_FRAME_COUNT))
            .put("colorStandard", reader.meta(MediaMetadataRetriever.METADATA_KEY_COLOR_STANDARD))
            .put("colorRange", reader.meta(MediaMetadataRetriever.METADATA_KEY_COLOR_RANGE))
            .put("colorTransfer", reader.meta(MediaMetadataRetriever.METADATA_KEY_COLOR_TRANSFER))
            .put("hasAudio", reader.meta(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO))
            .put("displayWidth", first?.width ?: 0)
            .put("displayHeight", first?.height ?: 0)
        first?.recycle()
        return json
    }

    /**
     * Mean colour of a central region, per timestamp, in display space.
     *
     * Deliberately dumb: it reports numbers and draws no conclusion. Which
     * source a colour implies, and which frame of it, is arithmetic the
     * TypeScript oracle owns — native computing that would be exactly the
     * timeline knowledge this architecture keeps out of it.
     *
     * The region avoids the burned-in label, so text pixels cannot pull the
     * mean around.
     */
    fun sample(context: Context, uri: String, timestampsUs: LongArray): String {
        val out = JSONObject()
        try {
            Reader(context, uri).use { reader ->
                out.put("display", describe(reader))
                val samples = JSONArray()
                for (us in timestampsUs) {
                    val bitmap = reader.frameAt(us)
                    val sample = JSONObject().put("timeUs", us)
                    if (bitmap == null) {
                        sample.put("error", "no frame")
                    } else {
                        val w = bitmap.width
                        val h = bitmap.height
                        // Lower-middle: below the label, inside the field.
                        val x0 = w / 4
                        val y0 = h / 2
                        val cw = w / 2
                        val ch = h / 3
                        val row = IntArray(cw)
                        var r = 0L
                        var g = 0L
                        var b = 0L
                        for (y in y0 until y0 + ch) {
                            bitmap.getPixels(row, 0, cw, x0, y, cw, 1)
                            for (p in row) {
                                r += (p shr 16) and 0xff
                                g += (p shr 8) and 0xff
                                b += p and 0xff
                            }
                        }
                        val n = cw.toLong() * ch.toLong()
                        sample.put("r", r.toDouble() / n)
                        sample.put("g", g.toDouble() / n)
                        sample.put("b", b.toDouble() / n)
                        bitmap.recycle()
                    }
                    samples.put(sample)
                }
                out.put("samples", samples).put("ok", true)
            }
        } catch (e: Exception) {
            out.put("ok", false).put("error", e.javaClass.simpleName + ": " + e.message)
        }
        return out.toString()
    }

    private class Stats(val maxDelta: Int, val meanDelta: Double, val differingPermille: Int)

    private fun diff(a: Bitmap, b: Bitmap): Stats {
        val w = a.width
        val h = a.height
        val rowA = IntArray(w)
        val rowB = IntArray(w)
        var max = 0
        var sum = 0L
        var differing = 0L
        var total = 0L
        for (y in 0 until h) {
            a.getPixels(rowA, 0, w, 0, y, w, 1)
            b.getPixels(rowB, 0, w, 0, y, w, 1)
            for (x in 0 until w) {
                val p = rowA[x]
                val q = rowB[x]
                val dr = abs(((p shr 16) and 0xff) - ((q shr 16) and 0xff))
                val dg = abs(((p shr 8) and 0xff) - ((q shr 8) and 0xff))
                val db = abs((p and 0xff) - (q and 0xff))
                if (dr > max) max = dr
                if (dg > max) max = dg
                if (db > max) max = db
                sum += dr + dg + db
                if (dr != 0 || dg != 0 || db != 0) differing += 1
                total += 3
            }
        }
        val pixels = w.toLong() * h.toLong()
        return Stats(
            maxDelta = max,
            meanDelta = if (total == 0L) 0.0 else sum.toDouble() / total.toDouble(),
            differingPermille = if (pixels == 0L) 0 else ((differing * 1000) / pixels).toInt(),
        )
    }
}
