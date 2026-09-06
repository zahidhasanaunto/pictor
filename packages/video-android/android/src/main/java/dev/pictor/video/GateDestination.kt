package dev.pictor.video

import android.media.MediaExtractor
import android.media.MediaFormat
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream

/**
 * Getting the finished file where the caller asked for it, or not at all.
 *
 * ## Why this is not a copy
 *
 * A destination that is written in place is visible while it is half-written. A
 * player that opens it sees a truncated container; a gallery scanner indexes a
 * file that will change under it; a failure at 90% leaves something that looks
 * like a video and is not one. So the bytes go to a staging file **in the
 * destination's own directory** — same filesystem, so the last step can be a
 * rename — and the target only ever appears complete.
 *
 * ## Why the existence check is not the guard
 *
 * `if (!target.exists()) write(target)` is two operations with a gap in it, and
 * something else can create the target inside that gap. The refusal is
 * `link(2)`, which fails with `EEXIST` in the kernel: there is no gap. The
 * preflight check remains, but only so a doomed export can be refused before it
 * encodes for eight seconds — it is a courtesy, not the guarantee.
 *
 * ## Why replacement is a single rename
 *
 * `rename(2)` over an existing path is atomic: the old contents are there until
 * the instant the new ones are, and nothing observes a gap. Moving the old file
 * aside first would be strictly worse — two atomic steps with a window between
 * them where the destination does not exist at all.
 *
 * ## Paths do not appear in errors
 *
 * Every reason names the file and nothing above it. A message that quotes a
 * directory puts it in a log, a crash report and whatever the host displays.
 */
internal object GateDestination {

    /** The last segment. Directories are the private part. */
    fun describe(path: String): String {
        val trimmed = path.trimEnd('/')
        val name = trimmed.substringAfterLast('/')
        return if (name.isEmpty()) "(unnamed)" else name
    }

    /** Parsed from JavaScript, which has already refused every non-`file:` form. */
    data class Target(val path: String, val overwrite: Boolean)

    fun parse(json: String): Target? {
        val o = runCatching { JSONObject(json) }.getOrNull() ?: return null
        if (o.optString("kind") != "file") return null
        val path = o.optString("path")
        if (path.isEmpty()) return null
        return Target(path, o.optBoolean("overwrite", false))
    }

    /**
     * Everything knowable before eight seconds of encoding.
     *
     * Not the guarantee — the directory can be unmounted and the target created
     * while the export runs — but the difference between failing now and failing
     * after the work.
     */
    fun validate(target: Target): String? {
        val file = File(target.path)
        val name = describe(target.path)
        val parent = file.parentFile
            ?: return "the destination '$name' has no directory to write into"
        if (!parent.exists()) return "the directory for '$name' does not exist"
        if (!parent.isDirectory) return "the destination for '$name' is not a directory"
        if (!parent.canWrite()) return "the directory for '$name' is not writable"
        if (file.isDirectory) return "the destination '$name' is an existing directory"
        if (file.exists() && !target.overwrite) {
            return "'$name' already exists; pass overwrite to replace it"
        }
        return null
    }

    /** What a finished container has to be before anyone is told it is done. */
    fun probe(path: String): JSONObject {
        val result = JSONObject()
        var extractor: MediaExtractor? = null
        try {
            val file = File(path)
            val bytes = if (file.exists()) file.length() else 0L
            extractor = MediaExtractor()
            extractor.setDataSource(path)
            var video = false
            var audio = false
            var durationUs = 0L
            for (i in 0 until extractor.trackCount) {
                val format = extractor.getTrackFormat(i)
                val mime = format.getString(MediaFormat.KEY_MIME) ?: ""
                if (mime.startsWith("video/")) video = true
                if (mime.startsWith("audio/")) audio = true
                if (format.containsKey(MediaFormat.KEY_DURATION)) {
                    durationUs = maxOf(durationUs, format.getLong(MediaFormat.KEY_DURATION))
                }
            }
            result.put("readable", bytes > 0 && video)
                .put("bytes", bytes)
                .put("tracks", extractor.trackCount)
                .put("hasVideo", video)
                .put("hasAudio", audio)
                .put("durationUs", durationUs)
        } catch (e: Exception) {
            result.put("readable", false).put("error", e.javaClass.simpleName)
        } finally {
            runCatching { extractor?.release() }
        }
        return result
    }

    /** A staging name in the destination's directory, so publication is a rename. */
    fun stagingFor(target: Target, unique: Long): File =
        File(File(target.path).parentFile, ".pictor-staging-$unique.tmp")

    /**
     * Copy, flush, close.
     *
     * `sync()` before close because a rename can be durable while the bytes it
     * points at are not: the metadata operation and the data are ordered
     * separately, and a device that loses power between them publishes a
     * complete-looking file full of nothing.
     *
     * Returns an error reason, or `null`. Beats as it goes, and stops when
     * `keepGoing` says the job was cancelled.
     */
    fun stage(source: File, staging: File, keepGoing: () -> Boolean, beatEpoch: Long): String? {
        val name = describe(staging.absolutePath)
        try {
            FileInputStream(source).use { input ->
                FileOutputStream(staging).use { output ->
                    val buffer = ByteArray(256 * 1024)
                    while (true) {
                        if (!keepGoing()) return "cancelled"
                        val read = input.read(buffer)
                        if (read <= 0) break
                        output.write(buffer, 0, read)
                        // Copying a large file is minutes of work that moves the
                        // bar by one reserved share. Without this it is silence.
                        ExportHeartbeat.beat("publishBytes", beatEpoch)
                    }
                    output.flush()
                    output.fd.sync()
                }
            }
        } catch (e: Exception) {
            return "staging '$name' failed: " + e.javaClass.simpleName
        }
        return null
    }

    /**
     * The last step, and the only one that makes the target appear.
     *
     * Returns an error reason, or `null`. Never leaves the staging file behind
     * on failure, and never leaves an existing target damaged.
     */
    fun publish(staging: File, target: Target): String? {
        val name = describe(target.path)
        if (target.overwrite) {
            /*
              One rename, not a backup and a rename.

              `rename(2)` replaces atomically: the old contents are readable
              until the instant the new ones are. Moving the old file aside first
              would add a window in which the destination does not exist, which
              is the failure this is supposed to prevent.
            */
            return try {
                Os.rename(staging.absolutePath, target.path)
                null
            } catch (e: ErrnoException) {
                runCatching { staging.delete() }
                "publishing '$name' failed: " + errnoName(e)
            }
        }
        /*
          `link(2)`, because the check and the write must be one operation.

          `exists()` then `rename()` is two, and something else can create the
          target in the gap. `link` fails with EEXIST in the kernel, so the race
          has no window to happen in.
        */
        return try {
            Os.link(staging.absolutePath, target.path)
            runCatching { staging.delete() }
            null
        } catch (e: ErrnoException) {
            runCatching { staging.delete() }
            if (e.errno == OsConstants.EEXIST) {
                "'$name' already exists; pass overwrite to replace it"
            } else {
                "publishing '$name' failed: " + errnoName(e)
            }
        }
    }

    /** The constant's name, never the path it was raised for. */
    private fun errnoName(e: ErrnoException): String = when (e.errno) {
        OsConstants.ENOSPC -> "no space left on the device"
        OsConstants.EACCES, OsConstants.EPERM -> "permission denied"
        OsConstants.EXDEV -> "the staging file and the destination are on different filesystems"
        OsConstants.EROFS -> "the filesystem is read-only"
        OsConstants.ENOENT -> "the directory no longer exists"
        else -> "errno " + e.errno
    }
}
