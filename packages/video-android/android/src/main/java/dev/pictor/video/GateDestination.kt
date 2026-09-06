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
 * Except that `link(2)` does not work everywhere. Measured on a Pixel 7:
 * `/storage/emulated/0/Android/data/...` is a FUSE mount with no hard links, and
 * every external destination raised `EPERM`. So there is a second path —
 * `O_CREAT | O_EXCL` to claim the name, then the rename — which is still one
 * kernel operation for the race, and costs a two-syscall window in which the
 * target exists and is empty. See `reserveThenRename`.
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
    fun stage(
        source: File,
        staging: File,
        keepGoing: () -> Boolean,
        beatEpoch: Long,
        /** Gate-only: hold inside the copy so a cancel can land in it. */
        hold: Boolean = false,
    ): String? {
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
                        if (hold) {
                            // A deterministic hold, not a sleep and a hope: the
                            // copy of a two-second clip is milliseconds, and no
                            // amount of timing lands a cancel inside it.
                            while (keepGoing()) Thread.sleep(20)
                            return "cancelled"
                        }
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
          has no window to happen in — and on success the target appears
          complete, never empty.
        */
        try {
            Os.link(staging.absolutePath, target.path)
            runCatching { staging.delete() }
            return null
        } catch (e: ErrnoException) {
            if (e.errno == OsConstants.EEXIST) {
                runCatching { staging.delete() }
                return "'$name' already exists; pass overwrite to replace it"
            }
            if (!linkUnsupported(e)) {
                runCatching { staging.delete() }
                return "publishing '$name' failed: " + errnoName(e)
            }
            // Falls through: this filesystem has no hard links. Measured on a
            // Pixel 7 — `link` into /storage/emulated/0/Android/data raises
            // EPERM, because the emulated volume is a FUSE mount that does not
            // implement them. Every external destination would have been
            // unpublishable without an overwrite.
        }
        return reserveThenRename(staging, target, name)
    }

    /**
     * The no-hard-links path: claim the name, then fill it.
     *
     * `O_CREAT | O_EXCL` is still one operation — the kernel either creates the
     * file or reports that someone else already has — so the race is closed the
     * same way. What it costs is a window: between the reservation and the
     * rename the target exists and is empty.
     *
     * That window is two syscalls wide, not the length of an export, which is
     * why the reservation happens here at publication rather than at
     * validation. And it only ever exposes a zero-byte file that this export is
     * about to fill: there is no previous version to damage, because the whole
     * branch is the one where the target did not exist.
     */
    private fun reserveThenRename(staging: File, target: Target, name: String): String? {
        val flags = OsConstants.O_WRONLY or OsConstants.O_CREAT or OsConstants.O_EXCL
        try {
            val fd = Os.open(target.path, flags, 384 /* 0600 */)
            runCatching { Os.close(fd) }
        } catch (e: ErrnoException) {
            runCatching { staging.delete() }
            return if (e.errno == OsConstants.EEXIST) {
                "'$name' already exists; pass overwrite to replace it"
            } else {
                "publishing '$name' failed: " + errnoName(e)
            }
        }
        return try {
            // Replaces our own placeholder, and nothing else: the reservation
            // is what makes this rename safe despite being a replacing one.
            Os.rename(staging.absolutePath, target.path)
            null
        } catch (e: ErrnoException) {
            runCatching { File(target.path).delete() }
            runCatching { staging.delete() }
            "publishing '$name' failed: " + errnoName(e)
        }
    }

    /**
     * Errnos on which to try the other path rather than give up.
     *
     * `EACCES` is in here, which looks wrong for a permission error and is not.
     * Measured on a Pixel 7: `link` into the app's own external files directory
     * — a directory it can and does write to — raises `EACCES`, because the FUSE
     * volume refuses the *operation*, not the caller. Treating it as denial made
     * every external destination unpublishable without an overwrite.
     *
     * Nothing is masked by being permissive here. The fallback's first act is
     * `open(O_CREAT | O_EXCL)` on the same path, so a directory that genuinely
     * cannot be written to fails there, with its own errno and its own message.
     */
    private fun linkUnsupported(e: ErrnoException): Boolean =
        e.errno == OsConstants.EPERM ||
            e.errno == OsConstants.EACCES ||
            e.errno == OsConstants.EOPNOTSUPP ||
            e.errno == OsConstants.EMLINK ||
            e.errno == OsConstants.EXDEV

    /** The constant's name, never the path it was raised for. */
    private fun errnoName(e: ErrnoException): String = when (e.errno) {
        OsConstants.ENOSPC -> "no space left on the device"
        OsConstants.EACCES -> "permission denied (EACCES)"
        OsConstants.EPERM -> "the operation is not permitted here (EPERM)"
        OsConstants.EXDEV -> "the staging file and the destination are on different filesystems"
        OsConstants.EROFS -> "the filesystem is read-only"
        OsConstants.ENOENT -> "the directory no longer exists"
        else -> "errno " + e.errno
    }
}
