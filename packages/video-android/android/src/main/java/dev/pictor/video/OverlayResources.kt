package dev.pictor.video

import android.content.Context
import java.io.File
import java.util.zip.CRC32
import org.json.JSONArray

/**
 * Overlay rasters, loaded and checked **before Transformer starts**.
 *
 * The backend has no Skia and no fonts. It receives tightly cropped RGBA
 * bitmaps that a renderer already produced, and its whole contribution is to put
 * them where the scene says. Nothing here lays anything out.
 *
 * ## Everything is verified up front
 *
 * A resource that is missing, truncated, altered, duplicated, oversized or the
 * wrong shape fails the run before an encoder exists. Discovering it mid-export
 * means a partial file and an encoder to unwind, and — worse — a frame that
 * quietly lacks something the timeline said was on screen. Nothing downstream
 * can tell that from a video that never had it.
 */
internal class OverlayResources private constructor(
    val entries: Map<String, Entry>,
) {
    class Entry(
        val resourceId: String,
        val overlayId: String,
        val projectWidth: Float,
        val projectHeight: Float,
        val rasterWidth: Int,
        val rasterHeight: Int,
        val premultiplied: Boolean,
        val pixels: ByteArray,
    )

    class Invalid(val reason: String)

    companion object {
        /**
         * Refuse anything larger than this per raster.
         *
         * A texture bigger than any GL implementation guarantees, or a sidecar
         * large enough to be an allocation problem on its own, is a refusal
         * rather than an out-of-memory somewhere later with no context.
         */
        const val MAX_DIMENSION = 4096
        const val MAX_BYTES = 4096L * 4096L * 4L

        fun parse(context: Context, json: String): Pair<OverlayResources?, Invalid?> {
            val array = try {
                JSONArray(json)
            } catch (e: Exception) {
                return null to Invalid("malformed overlay manifest: ${e.message}")
            }
            val entries = LinkedHashMap<String, Entry>()
            for (i in 0 until array.length()) {
                val o = array.optJSONObject(i)
                    ?: return null to Invalid("overlay resource $i is not an object")
                val resourceId = o.optString("resourceId", "")
                if (resourceId.isEmpty()) return null to Invalid("overlay resource $i has no resourceId")
                if (entries.containsKey(resourceId)) {
                    return null to Invalid("duplicate overlay resourceId '$resourceId'")
                }
                val overlayId = o.optString("overlayId", "")
                if (overlayId.isEmpty()) return null to Invalid("resource '$resourceId' has no overlayId")

                if (o.optString("format", "") != "rgba8888") {
                    return null to Invalid("resource '$resourceId' is not rgba8888")
                }
                if (o.optString("colorSpace", "") != "srgb") {
                    return null to Invalid("resource '$resourceId' is not srgb")
                }
                val rw = o.optInt("rasterWidth", 0)
                val rh = o.optInt("rasterHeight", 0)
                if (rw <= 0 || rh <= 0) return null to Invalid("resource '$resourceId' has no raster size")
                if (rw > MAX_DIMENSION || rh > MAX_DIMENSION) {
                    return null to Invalid("resource '$resourceId' is ${rw}x$rh, over the $MAX_DIMENSION limit")
                }
                val size = o.optJSONObject("size")
                    ?: return null to Invalid("resource '$resourceId' has no project size")
                val pw = size.optDouble("width", Double.NaN)
                val ph = size.optDouble("height", Double.NaN)
                if (pw.isNaN() || ph.isNaN() || pw <= 0 || ph <= 0) {
                    return null to Invalid("resource '$resourceId' project size is not positive")
                }

                val path = o.optString("file", "")
                if (path.isEmpty()) return null to Invalid("resource '$resourceId' has no file")
                val file = File(path)
                if (!file.exists()) return null to Invalid("resource '$resourceId' file is missing")
                val declared = o.optLong("byteLength", -1)
                val expected = rw.toLong() * rh.toLong() * 4L
                if (declared != expected) {
                    return null to Invalid(
                        "resource '$resourceId' declares $declared bytes, not ${rw}x${rh}x4 = $expected",
                    )
                }
                if (expected > MAX_BYTES) return null to Invalid("resource '$resourceId' exceeds the byte limit")
                if (file.length() != expected) {
                    // Truncated or padded: the file and the descriptor disagree
                    // about what was produced, and neither can be trusted.
                    return null to Invalid(
                        "resource '$resourceId' file is ${file.length()} bytes, not $expected",
                    )
                }
                val bytes = try {
                    file.readBytes()
                } catch (e: Exception) {
                    return null to Invalid("resource '$resourceId' file unreadable: ${e.message}")
                }
                val crc = CRC32()
                crc.update(bytes)
                val declaredCrc = o.optLong("checksum", -1)
                if (crc.value != declaredCrc) {
                    return null to Invalid(
                        "resource '$resourceId' checksum ${crc.value} does not match declared $declaredCrc",
                    )
                }
                entries[resourceId] = Entry(
                    resourceId, overlayId, pw.toFloat(), ph.toFloat(), rw, rh,
                    o.optBoolean("premultiplied", false), bytes,
                )
            }
            return OverlayResources(entries) to null
        }
    }
}
