package dev.pictor.video

import android.content.Context
import android.net.Uri
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import org.json.JSONArray
import org.json.JSONObject

/**
 * Media the app owns, copied out of wherever it was picked from.
 *
 * ## Why a copy at all
 *
 * A picker hands back a reference, not a file. `content://` grants are scoped
 * to the activity result that produced them and stop resolving once the process
 * dies; `expo-document-picker`'s `copyToCacheDirectory` improves on that by
 * writing into **cache**, which Android reclaims whenever it wants storage
 * back. Both are fine until the moment someone reopens a project, and then the
 * song is simply gone — with no error until an export fails.
 *
 * So an accepted source is copied into `filesDir`, which is app-owned and
 * durable, and the project stores *that* URI. Nothing a picker returned is ever
 * persisted.
 *
 * ## Content-addressed, deliberately
 *
 * The name is the SHA-256 of the bytes, never the user's filename. Three things
 * fall out of that and all three are required:
 *
 * - the filename cannot leak what the file was called, or anything else about
 *   the person who chose it;
 * - adding the same song twice stores it once, so duplicated items share a
 *   source instead of doubling the storage;
 * - a partially written copy can never be mistaken for a complete one, because
 *   its name is only assigned after the last byte is hashed.
 *
 * ## Written whole or not at all
 *
 * Bytes go to `<random>.part`, are flushed and fsynced, and only then renamed
 * to `<sha256>.bin`. A kill mid-copy leaves a `.part` that no project can refer
 * to and that [sweep] removes. There is no window in which a truncated file
 * carries a name something else is pointing at.
 *
 * ## Deletion is never implicit
 *
 * Nothing here is reference-counted, and Undo removes no files. An Undo that
 * deleted the source would make Redo restore an item pointing at nothing —
 * the edit history would be intact and the media gone. Sources are removed only
 * by an explicit [sweep] against the set of tokens a project still names.
 */
object ManagedSources {

    private const val DIR = "pictor-sources"
    private const val SUFFIX = ".bin"
    private const val PART_SUFFIX = ".part"

    /** Refuse absurd inputs rather than filling the user's storage. */
    private const val MAX_BYTES = 512L * 1024L * 1024L

    private fun dir(context: Context): File {
        // `filesDir`, not `cacheDir`. The whole point is surviving the cleanup
        // that cache exists to permit.
        val d = File(context.filesDir, DIR)
        if (!d.exists()) d.mkdirs()
        return d
    }

    /**
     * Copy [uri] into app-owned storage and return where it went.
     *
     * `{ok, uri, token, byteLength, sha256, created}` or `{ok:false, reason}`.
     * `created` is false when the bytes were already stored — the caller must
     * not release a source it did not bring into existence, because something
     * else is using it.
     */
    fun ingest(context: Context, uri: String): JSONObject {
        val out = JSONObject()
        val parsed =
            try {
                Uri.parse(uri)
            } catch (e: Exception) {
                return out.put("ok", false).put("reason", "unparseable uri")
            }

        val directory = dir(context)
        // The temporary name is random and carries nothing: it exists only long
        // enough to be renamed to the digest of what it holds.
        val part = File(directory, "ingest-${System.nanoTime()}-${(0..0xFFFFFF).random()}$PART_SUFFIX")

        var total = 0L
        val digest = MessageDigest.getInstance("SHA-256")

        try {
            val input =
                context.contentResolver.openInputStream(parsed)
                    ?: return out.put("ok", false).put("reason", "source could not be opened")

            input.use { stream ->
                FileOutputStream(part).use { output ->
                    val buffer = ByteArray(256 * 1024)
                    while (true) {
                        val read = stream.read(buffer)
                        if (read <= 0) break
                        total += read
                        if (total > MAX_BYTES) {
                            throw IllegalStateException("source exceeds $MAX_BYTES bytes")
                        }
                        digest.update(buffer, 0, read)
                        output.write(buffer, 0, read)
                    }
                    output.flush()
                    // Durable before the rename, so the name never appears over
                    // bytes the platform has not committed.
                    output.fd.sync()
                }
            }

            if (total <= 0L) {
                part.delete()
                return out.put("ok", false).put("reason", "source was empty")
            }

            val hex = digest.digest().joinToString("") { "%02x".format(it) }
            val target = File(directory, hex + SUFFIX)

            if (target.exists() && target.length() == total) {
                /*
                    Already stored. The copy just made is redundant, and the
                    existing one is what everything else already points at, so
                    the new bytes go and the old name is returned.
                */
                part.delete()
                return out
                    .put("ok", true)
                    .put("uri", Uri.fromFile(target).toString())
                    .put("token", hex)
                    .put("byteLength", target.length())
                    .put("sha256", hex)
                    .put("created", false)
            }

            if (!part.renameTo(target)) {
                part.delete()
                return out.put("ok", false).put("reason", "could not commit the copy")
            }

            return out
                .put("ok", true)
                .put("uri", Uri.fromFile(target).toString())
                .put("token", hex)
                .put("byteLength", total)
                .put("sha256", hex)
                .put("created", true)
        } catch (e: Exception) {
            // Every failure path takes its partial with it. A `.part` left
            // behind is storage nobody can account for.
            try {
                part.delete()
            } catch (ignored: Exception) {
                // Reporting the delete over the failure that caused it would
                // bury the useful half of the message.
            }
            return out.put("ok", false).put("reason", e.javaClass.simpleName + (e.message?.let { ": $it" } ?: ""))
        }
    }

    /** Drop one managed source. Returns whether a file went away. */
    fun release(context: Context, token: String): Boolean {
        if (!safeToken(token)) return false
        val file = File(dir(context), token + SUFFIX)
        return file.exists() && file.delete()
    }

    /**
     * Remove every managed source whose token is not in [keep], and every
     * `.part` left by a killed process.
     *
     * The keep list is the project's, so this is the only thing that deletes
     * media and it is always given the full set of what is still referenced.
     */
    fun sweep(context: Context, keep: JSONArray): JSONObject {
        val keepSet = HashSet<String>(keep.length())
        for (i in 0 until keep.length()) keepSet.add(keep.optString(i))

        var removed = 0
        var kept = 0
        var partials = 0
        val files = dir(context).listFiles() ?: emptyArray()
        for (file in files) {
            val name = file.name
            when {
                name.endsWith(PART_SUFFIX) -> {
                    // Nothing can be pointing at one: names are only assigned
                    // after the last byte is written.
                    if (file.delete()) partials += 1
                }
                name.endsWith(SUFFIX) -> {
                    val token = name.removeSuffix(SUFFIX)
                    if (keepSet.contains(token)) kept += 1 else if (file.delete()) removed += 1
                }
            }
        }
        return JSONObject()
            .put("ok", true)
            .put("removed", removed)
            .put("kept", kept)
            .put("partials", partials)
    }

    /** What is stored, for assertions. Tokens and sizes, never names. */
    fun ledger(context: Context): JSONObject {
        val items = JSONArray()
        var bytes = 0L
        val files = dir(context).listFiles() ?: emptyArray()
        for (file in files) {
            if (!file.name.endsWith(SUFFIX)) continue
            bytes += file.length()
            items.put(
                JSONObject()
                    .put("token", file.name.removeSuffix(SUFFIX))
                    .put("byteLength", file.length()),
            )
        }
        return JSONObject().put("ok", true).put("count", items.length()).put("bytes", bytes).put("items", items)
    }

    /**
     * A token is 64 lowercase hex characters and nothing else.
     *
     * Checked before it reaches a path so that a token from anywhere cannot
     * name a file outside the directory.
     */
    private fun safeToken(token: String): Boolean =
        token.length == 64 && token.all { it in '0'..'9' || it in 'a'..'f' }
}
