package dev.pictor.video

import org.json.JSONArray
import org.json.JSONObject

/**
 * A resolved scene, validated, in the form the GL interpreter executes.
 *
 * **Native never receives a project.** It receives a scene that
 * `resolveVideoScene` already produced — ids, indices and numbers — and its only
 * job is to refuse anything it cannot faithfully execute and then execute the
 * rest. There is no timeline arithmetic here, no window mapping, no
 * placement decision: those exist once, in TypeScript, and this would be the
 * second copy if it had them.
 *
 * ## Refuse, never skip
 *
 * Every unknown command, unsupported version or malformed field fails the whole
 * run before Transformer starts. A skipped command is a frame that is quietly
 * missing something the timeline said was there, encoded permanently — and
 * unlike preview, nothing downstream will ever notice.
 */
internal class SceneProgram private constructor(
    val timeUs: Long,
    val projectWidth: Int,
    val projectHeight: Int,
    val clearColor: Int,
    val clipId: String,
    val windowIndex: Int,
) {
    /** What went wrong, or null if nothing did. */
    class Invalid(val reason: String)

    companion object {
        /** The only schema this build executes. */
        const val SUPPORTED_VERSION = 2

        /** Commands this spike implements. Anything else is refused, not skipped. */
        private val SUPPORTED_OPS = setOf("clear", "video")

        /**
         * Parse and validate, or say why not.
         *
         * Everything is checked *before* Transformer is started: a run that
         * fails halfway has already written a partial file and taken an encoder
         * with it, and none of these failures need to get that far.
         */
        fun parse(json: String): Pair<SceneProgram?, Invalid?> {
            val root = try {
                JSONObject(json)
            } catch (e: Exception) {
                return null to Invalid("malformed JSON: ${e.message}")
            }

            val version = root.optInt("version", -1)
            if (version != SUPPORTED_VERSION) {
                return null to Invalid("unsupported scene version $version, expected $SUPPORTED_VERSION")
            }

            if (!root.has("timeUs") || !root.has("projectSize") || !root.has("commands")) {
                return null to Invalid("scene is missing timeUs, projectSize or commands")
            }
            val timeUs = root.optLong("timeUs", -1)
            if (timeUs < 0) return null to Invalid("timeUs is not a non-negative integer")

            val size = root.optJSONObject("projectSize")
                ?: return null to Invalid("projectSize is not an object")
            val width = size.optDouble("width", Double.NaN)
            val height = size.optDouble("height", Double.NaN)
            if (!finite(width) || !finite(height) || width <= 0 || height <= 0) {
                return null to Invalid("projectSize is not a positive finite size")
            }

            val commands: JSONArray = root.optJSONArray("commands")
                ?: return null to Invalid("commands is not an array")
            if (commands.length() == 0) return null to Invalid("commands is empty")

            var clearColor: Int? = null
            var clipId: String? = null
            var windowIndex = -1

            for (i in 0 until commands.length()) {
                val command = commands.optJSONObject(i)
                    ?: return null to Invalid("command $i is not an object")
                val op = command.optString("op", "")
                if (op !in SUPPORTED_OPS) {
                    // Includes `overlay`, which this spike does not implement.
                    // Refusing is the point: a silently dropped overlay is a
                    // wrong frame nothing later can detect.
                    return null to Invalid("command $i has unsupported op '$op'")
                }
                when (op) {
                    "clear" -> {
                        // Order is part of the representation, not a convention:
                        // the resolver puts `clear` first and an interpreter that
                        // accepted it elsewhere would be deciding paint order.
                        if (i != 0) return null to Invalid("clear must be the first command, found at $i")
                        val color = parseColor(command.optString("color", ""))
                            ?: return null to Invalid("clear has an unparseable color")
                        clearColor = color
                    }
                    "video" -> {
                        if (clearColor == null) return null to Invalid("video command before any clear")
                        if (clipId != null) return null to Invalid("more than one video command")
                        val id = command.optString("clipId", "")
                        if (id.isEmpty()) return null to Invalid("video command has no clipId")
                        val window = command.optInt("windowIndex", -1)
                        if (window < 0) return null to Invalid("video command has no windowIndex")
                        // This gate exports a single source, so window 0 is the
                        // only identity the media can satisfy. A scene naming
                        // another one is describing a timeline this run does not
                        // have, and running it would encode the right pixels
                        // under the wrong claim.
                        if (window != 0) {
                            return null to Invalid("windowIndex $window has no window in a single-source run")
                        }
                        val matrix = command.optJSONArray("matrix")
                            ?: return null to Invalid("video command has no matrix")
                        if (matrix.length() != 6) return null to Invalid("matrix is not six numbers")
                        for (k in 0 until 6) {
                            if (!finite(matrix.optDouble(k, Double.NaN))) {
                                return null to Invalid("matrix[$k] is not finite")
                            }
                        }
                        // This spike executes identity video only. A transform is
                        // a real command it cannot honour, so it is refused rather
                        // than approximated.
                        if (!isIdentity(matrix)) {
                            return null to Invalid("only the identity matrix is supported in this spike")
                        }
                        val opacity = command.optDouble("opacity", Double.NaN)
                        if (!finite(opacity)) return null to Invalid("opacity is not finite")
                        if (opacity != 1.0) {
                            return null to Invalid("only full opacity is supported in this spike")
                        }
                        clipId = id
                        windowIndex = window
                    }
                }
            }

            if (clearColor == null) return null to Invalid("no clear command")
            if (clipId == null) return null to Invalid("no video command")

            return SceneProgram(
                timeUs = timeUs,
                projectWidth = width.toInt(),
                projectHeight = height.toInt(),
                clearColor = clearColor,
                clipId = clipId,
                windowIndex = windowIndex,
            ) to null
        }

        private fun finite(value: Double) = !value.isNaN() && !value.isInfinite()

        private fun isIdentity(m: JSONArray): Boolean =
            m.optDouble(0) == 1.0 && m.optDouble(1) == 0.0 && m.optDouble(2) == 0.0 &&
                m.optDouble(3) == 1.0 && m.optDouble(4) == 0.0 && m.optDouble(5) == 0.0

        /** `#aarrggbb` or `#rrggbb` to packed ARGB. */
        private fun parseColor(hex: String): Int? {
            val raw = hex.removePrefix("#")
            if (raw.length != 6 && raw.length != 8) return null
            val value = raw.toLongOrNull(16) ?: return null
            return if (raw.length == 8) value.toInt() else (0xff000000L or value).toInt()
        }
    }
}
