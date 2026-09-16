package dev.pictor.video

import android.Manifest
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.annotation.RequiresApi
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Publishing a finished export to the device's media collection.
 *
 * ## Pending, then published — never in between
 *
 * A row inserted with `IS_PENDING = 1` is visible to this app and to nothing
 * else: not the gallery, not the media scanner, not another app's picker. The
 * bytes stream into it, the result is opened and checked, and only then does
 * `IS_PENDING = 0` make it real. Writing a visible row and filling it
 * afterwards would put a truncated video in the user's gallery for as long as
 * the copy takes, and leave one there permanently if the copy failed.
 *
 * Every unsuccessful path deletes the row. A pending row nobody deletes is
 * invisible and still occupies storage, which is the worst of both.
 *
 * ## Two paths, because `IS_PENDING` arrived in API 29
 *
 * On 29 and above the pending row above is the whole story. Below it there is no
 * `IS_PENDING` and no `RELATIVE_PATH`, so the same guarantee is built out of the
 * filesystem: the bytes stream into a **dot-prefixed** file, which the media
 * scanner ignores, and only a completed, verified file is renamed into place and
 * handed to the scanner. Nothing partial is ever visible on either path, which is
 * the property that matters — the mechanism differs because the platform does.
 *
 * The legacy path needs `WRITE_EXTERNAL_STORAGE`, which is why this module's
 * manifest declares it with `maxSdkVersion="28"`. It disappears on every device
 * that has scoped storage, and the save reports a specific, actionable error
 * rather than throwing when a host has not asked for it.
 *
 * This branch exists on paper until an API 24..28 device or emulator runs it.
 * Until then `minSdk 24` is a *build* claim, not a verified one — see
 * `docs/research/min-sdk-24.md`.
 *
 * ## What it will not do
 *
 * Delete a published item. Release is the *temporary's* business; once a row is
 * published it belongs to the user and to the media store, and this never
 * removes one — including on the paths that clean up after themselves.
 */
internal object MediaStoreSave {

    /** Where a saved export lands. One folder, so a sweep can be specific. */
    private const val RELATIVE_PATH = "Movies/Pictor"

    /**
     * The stored form of {@link RELATIVE_PATH}.
     *
     * MediaStore normalises a relative path to a trailing slash, so a sweep that
     * compares against the unslashed constant matches nothing. Compared exactly
     * rather than by prefix: `Movies/PictorOther/` starts with `Movies/Pictor`.
     */
    private const val RELATIVE_PATH_STORED = "Movies/Pictor/"

    /** The same folder as {@link RELATIVE_PATH}, as a name under `Movies`. */
    private const val LEGACY_FOLDER = "Pictor"

    /**
     * What an unfinished legacy save is called.
     *
     * The leading dot is what hides it — the media scanner skips dot-prefixed
     * files — and the suffix is what a sweep matches on. Both are needed: the dot
     * keeps it out of the gallery, the suffix keeps the sweep from deleting
     * something a person put there.
     */
    private const val LEGACY_PENDING_SUFFIX = ".part"

    /**
     * The names this writes, and only those.
     *
     * A file a user renamed, or one another tool put in the same folder, is not
     * this app's to delete even while it is pending.
     */
    private val OWN_NAME = Regex("""^Pictor-\d{8}-\d{6}(?: \(\d+\))?\.mp4$""")
    private const val MIME = "video/mp4"

    /**
     * Gate-only: hold inside the copy, so a kill can land there.
     *
     * A 3.5 MB copy is a few hundred milliseconds and `am force-stop` takes
     * longer than that to take effect, so the stale-pending-row case — the one
     * the startup sweep exists for — cannot be produced by timing. Inert unless
     * the build has diagnostics: see [Diagnostics].
     */
    @Volatile var holdInCopy: Boolean = false

    /** Cancellation, per job id, so a cancel cannot stop a different save. */
    private val cancellations = HashMap<String, AtomicBoolean>()

    private fun flagFor(jobId: String): AtomicBoolean =
        synchronized(cancellations) { cancellations.getOrPut(jobId) { AtomicBoolean(false) } }

    fun cancel(jobId: String): Boolean =
        synchronized(cancellations) { cancellations[jobId]?.getAndSet(true) != null }

    private fun forget(jobId: String) {
        synchronized(cancellations) { cancellations.remove(jobId) }
    }

    /**
     * A name that is the user's, and unique enough not to collide.
     *
     * MediaStore will disambiguate a duplicate by appending `(1)`, but relying
     * on that makes two exports a second apart indistinguishable in a gallery.
     * The timestamp is local because the name is read by a person.
     */
    private fun displayName(): String {
        val stamp = SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(Date())
        return "Pictor-$stamp.mp4"
    }

    /**
     * Insert pending, stream, verify, publish. One call, settles once.
     *
     * Returns the published `content:` uri, or an error. On every unsuccessful
     * path — including cancellation — the pending row is deleted before
     * returning, so nothing partial survives.
     */
    fun save(context: Context, jobId: String, sourcePath: String): String {
        val out = JSONObject()
        val cancelled = flagFor(jobId)
        val resolver = context.contentResolver
        val source = File(sourcePath)
        if (!source.exists() || source.length() == 0L) {
            forget(jobId)
            // Named, not pathed: the caller knows what it asked to save.
            return out.put("ok", false).put("error", "the export file is no longer available").toString()
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            return saveLegacy(context, jobId, source, cancelled, out)
        }

        val name = displayName()
        val values = ContentValues().apply {
            put(MediaStore.Video.Media.DISPLAY_NAME, name)
            put(MediaStore.Video.Media.MIME_TYPE, MIME)
            put(MediaStore.Video.Media.RELATIVE_PATH, RELATIVE_PATH)
            // Invisible until the bytes are there and checked.
            put(MediaStore.Video.Media.IS_PENDING, 1)
        }

        var uri: Uri? = null
        try {
            if (cancelled.get()) return cleanup(resolver, null, jobId, out, "cancelled")
            uri = resolver.insert(MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), values)
                ?: return cleanup(resolver, null, jobId, out, "the media collection refused a new item")

            /*
              Streamed, and checked between blocks.

              A cancel that can only be observed once the copy finishes is not a
              cancel, and a large export is seconds of copying.
            */
            var copied = 0L
            resolver.openOutputStream(uri, "w")?.use { output ->
                FileInputStream(source).use { input ->
                    val buffer = ByteArray(256 * 1024)
                    while (true) {
                        if (cancelled.get()) return cleanup(resolver, uri, jobId, out, "cancelled")
                        val read = input.read(buffer)
                        if (read <= 0) break
                        output.write(buffer, 0, read)
                        copied += read
                        if (Diagnostics.ENABLED && holdInCopy) {
                            // Pending row inserted, bytes partly written, and
                            // now waiting to be killed. Exactly the state a
                            // process death leaves behind.
                            output.flush()
                            while (true) Thread.sleep(200)
                        }
                    }
                    output.flush()
                }
            } ?: return cleanup(resolver, uri, jobId, out, "the media collection could not be written to")

            if (copied != source.length()) {
                // Short write with no exception: a full disk can end a stream
                // quietly, and a row this size would play as a truncated video.
                return cleanup(resolver, uri, jobId, out, "the file could not be written completely")
            }
            if (cancelled.get()) return cleanup(resolver, uri, jobId, out, "cancelled")

            val probe = probe(context, uri)
            if (!probe.optBoolean("readable", false)) {
                return cleanup(
                    resolver, uri, jobId, out,
                    "the saved file could not be read back",
                )
            }

            // Published. From here the item is the user's, and nothing in this
            // object removes it.
            val publish = ContentValues().apply { put(MediaStore.Video.Media.IS_PENDING, 0) }
            resolver.update(uri, publish, null, null)
            forget(jobId)
            return out
                .put("ok", true)
                .put("uri", uri.toString())
                .put("displayName", name)
                .put("location", RELATIVE_PATH)
                .put("bytes", copied)
                .put("durationUs", probe.optLong("durationUs"))
                .put("hasVideo", probe.optBoolean("hasVideo"))
                .put("hasAudio", probe.optBoolean("hasAudio"))
                .toString()
        } catch (e: Exception) {
            return cleanup(resolver, uri, jobId, out, describe(e))
        }
    }

    /**
     * The same guarantee without `IS_PENDING`, for API 24..28.
     *
     * A dot-prefixed file is skipped by the media scanner, so it stands in for
     * the pending row: the bytes stream into `.Pictor-….mp4.part`, the result is
     * verified, and only then is it renamed to its real name and scanned. A
     * half-written video is never in the gallery, and a failed or cancelled save
     * leaves nothing behind — the same two properties the 29+ path has, built
     * out of what the platform offered at the time.
     *
     * The order matters. Renaming before verifying would make a truncated file
     * visible for as long as the check took, and scanning before renaming would
     * index the temporary name.
     */
    private fun saveLegacy(
        context: Context,
        jobId: String,
        source: File,
        cancelled: AtomicBoolean,
        out: JSONObject,
    ): String {
        /*
          Asked for, not assumed.

          Writing to shared storage below API 29 needs WRITE_EXTERNAL_STORAGE,
          and a host that has not requested it gets a sentence it can act on
          rather than a SecurityException from inside a copy loop. The adapter
          declares the permission (capped at 28); asking the user for it is the
          host's, because the host owns the moment to ask.
        */
        if (
            context.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            forget(jobId)
            return out
                .put("ok", false)
                .put("needsPermission", Manifest.permission.WRITE_EXTERNAL_STORAGE)
                .put("error", "saving to the gallery on this Android version needs storage permission")
                .toString()
        }

        val folder = File(
            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES),
            LEGACY_FOLDER,
        )
        if (!folder.exists() && !folder.mkdirs()) {
            forget(jobId)
            return out.put("ok", false).put("error", "the gallery folder could not be created").toString()
        }

        val name = displayName()
        val pending = File(folder, ".$name$LEGACY_PENDING_SUFFIX")
        val target = File(folder, name)

        /** Nothing partial survives: the temporary, and the target if we got that far. */
        fun abandon(reason: String): String {
            runCatching { if (pending.exists()) pending.delete() }
            runCatching { if (target.exists()) target.delete() }
            forget(jobId)
            return out
                .put("ok", false)
                .put("cancelled", reason == "cancelled")
                .put("error", reason)
                .toString()
        }

        try {
            if (cancelled.get()) return abandon("cancelled")

            var copied = 0L
            FileOutputStream(pending).use { output ->
                FileInputStream(source).use { input ->
                    val buffer = ByteArray(256 * 1024)
                    while (true) {
                        if (cancelled.get()) return abandon("cancelled")
                        val read = input.read(buffer)
                        if (read <= 0) break
                        output.write(buffer, 0, read)
                        copied += read
                    }
                    output.flush()
                    output.fd.sync()
                }
            }

            if (copied != source.length()) {
                // A full disk ends a stream without throwing, and the result
                // would play as a truncated video.
                return abandon("the file could not be written completely")
            }
            if (cancelled.get()) return abandon("cancelled")

            val probe = probe(context, Uri.fromFile(pending))
            if (!probe.optBoolean("readable", false)) {
                return abandon("the saved file could not be read back")
            }
            if (cancelled.get()) return abandon("cancelled")

            if (!pending.renameTo(target)) return abandon("the saved file could not be published")

            /*
              The scanner's uri, or the file's.

              `scanFile` is asynchronous and the caller wants something to hand
              back, so this waits briefly for the row. A scan that is slow is not
              a failed save: the bytes are in place and the scanner will get to
              them, so a timeout still reports success, with the `file:` uri.
            */
            val scanned = arrayOfNulls<Uri>(1)
            val latch = CountDownLatch(1)
            MediaScannerConnection.scanFile(
                context,
                arrayOf(target.absolutePath),
                arrayOf(MIME),
            ) { _, uri ->
                scanned[0] = uri
                latch.countDown()
            }
            runCatching { latch.await(5, TimeUnit.SECONDS) }

            forget(jobId)
            return out
                .put("ok", true)
                .put("uri", (scanned[0] ?: Uri.fromFile(target)).toString())
                .put("displayName", name)
                .put("location", RELATIVE_PATH)
                .put("bytes", copied)
                .put("legacy", true)
                .put("durationUs", probe.optLong("durationUs"))
                .put("hasVideo", probe.optBoolean("hasVideo"))
                .put("hasAudio", probe.optBoolean("hasAudio"))
                .toString()
        } catch (e: Exception) {
            return abandon(describe(e))
        }
    }

    /** Delete the pending row, then report. Never reached for a published one. */
    private fun cleanup(
        resolver: android.content.ContentResolver,
        uri: Uri?,
        jobId: String,
        out: JSONObject,
        reason: String,
    ): String {
        if (uri != null) runCatching { resolver.delete(uri, null, null) }
        forget(jobId)
        return out
            .put("ok", false)
            .put("cancelled", reason == "cancelled")
            .put("error", reason)
            .toString()
    }

    /**
     * The exception's kind, never its message.
     *
     * A platform message routinely contains the path it failed on, and this
     * text reaches a log and a host. `ENOSPC` arrives as an `IOException` whose
     * message names the file.
     */
    private fun describe(e: Exception): String = when (e) {
        is java.io.IOException -> "the file could not be written; the device may be out of space"
        is SecurityException -> "permission to write to the media collection was refused"
        else -> "saving failed (" + e.javaClass.simpleName + ")"
    }

    /** Opened through the resolver, because a `content:` uri is not a path. */
    private fun probe(context: Context, uri: Uri): JSONObject {
        val result = JSONObject()
        var extractor: MediaExtractor? = null
        try {
            context.contentResolver.openFileDescriptor(uri, "r").use { descriptor ->
                if (descriptor == null) return result.put("readable", false)
                extractor = MediaExtractor()
                extractor!!.setDataSource(descriptor.fileDescriptor)
                var video = false
                var audio = false
                var durationUs = 0L
                for (i in 0 until extractor!!.trackCount) {
                    val format = extractor!!.getTrackFormat(i)
                    val mime = format.getString(MediaFormat.KEY_MIME) ?: ""
                    if (mime.startsWith("video/")) video = true
                    if (mime.startsWith("audio/")) audio = true
                    if (format.containsKey(MediaFormat.KEY_DURATION)) {
                        durationUs = maxOf(durationUs, format.getLong(MediaFormat.KEY_DURATION))
                    }
                }
                result.put("readable", video)
                    .put("tracks", extractor!!.trackCount)
                    .put("hasVideo", video)
                    .put("hasAudio", audio)
                    .put("durationUs", durationUs)
            }
        } catch (e: Exception) {
            result.put("readable", false).put("error", e.javaClass.simpleName)
        } finally {
            runCatching { extractor?.release() }
        }
        return result
    }

    /**
     * Remove pending rows a killed process left behind.
     *
     * Four conditions, all required, because this deletes things:
     *
     * - `IS_PENDING = 1` — a published item is never a candidate;
     * - `OWNER_PACKAGE_NAME` is this package — not "probably ours because of
     *   where it is";
     * - the relative path is exactly `Movies/Pictor/` — not a prefix, since
     *   `Movies/PictorOther/` starts with the same characters;
     * - the display name matches the pattern this code writes.
     *
     * The media store's own visibility rules would hide most foreign pending
     * rows anyway, but relying on that would make the predicate depend on a
     * platform behaviour rather than state it. A row in this folder, with this
     * name, that somebody else wrote is still not this app's to remove.
     */
    fun sweepPending(context: Context): String =
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) sweepLegacy()
        else sweepPendingRows(context)

    /**
     * The legacy sweep: unfinished files, not rows.
     *
     * Same predicate in spirit as the row sweep — this app's folder, this code's
     * name shape — because this deletes things. A file without the suffix is
     * somebody's saved video and is never touched, including one that a person
     * renamed into the folder themselves.
     */
    private fun sweepLegacy(): String {
        val out = JSONObject()
        val folder = File(
            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES),
            LEGACY_FOLDER,
        )
        var swept = 0
        var inspected = 0
        runCatching {
            for (file in folder.listFiles().orEmpty()) {
                inspected += 1
                if (!file.name.startsWith(".") || !file.name.endsWith(LEGACY_PENDING_SUFFIX)) continue
                if (file.delete()) swept += 1
            }
        }
        return out
            .put("ok", true)
            .put("legacy", true)
            .put("inspected", inspected)
            .put("swept", swept)
            .toString()
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private fun sweepPendingRows(context: Context): String {
        val resolver = context.contentResolver
        val collection = MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        var swept = 0
        var inspected = 0
        var skipped = 0
        try {
            /*
              Pending rows have to be asked for.

              From API 30 a plain query excludes them, so the obvious
              `IS_PENDING = 1` selection matches nothing — including the app's
              own. Measured: a row left by a killed process was invisible to the
              very sweep written to collect it, and the sweep reported success
              with nothing found. `QUERY_ARG_MATCH_PENDING` is what makes them
              visible, and only ever the caller's own.
            */
            val args = android.os.Bundle().apply {
                putString(
                    android.content.ContentResolver.QUERY_ARG_SQL_SELECTION,
                    "${MediaStore.Video.Media.IS_PENDING} = 1",
                )
                putInt(MediaStore.QUERY_ARG_MATCH_PENDING, MediaStore.MATCH_INCLUDE)
            }
            resolver.query(
                collection,
                arrayOf(
                    MediaStore.Video.Media._ID,
                    MediaStore.Video.Media.IS_PENDING,
                    MediaStore.Video.Media.RELATIVE_PATH,
                    MediaStore.Video.Media.DISPLAY_NAME,
                    MediaStore.Video.Media.OWNER_PACKAGE_NAME,
                ),
                args,
                null,
            )?.use { cursor ->
                val idColumn = cursor.getColumnIndexOrThrow(MediaStore.Video.Media._ID)
                val pendingColumn = cursor.getColumnIndexOrThrow(MediaStore.Video.Media.IS_PENDING)
                val pathColumn = cursor.getColumnIndexOrThrow(MediaStore.Video.Media.RELATIVE_PATH)
                val nameColumn = cursor.getColumnIndexOrThrow(MediaStore.Video.Media.DISPLAY_NAME)
                val ownerColumn = cursor.getColumnIndexOrThrow(MediaStore.Video.Media.OWNER_PACKAGE_NAME)
                val ours = context.packageName
                while (cursor.moveToNext()) {
                    inspected += 1
                    // Each condition restated against the row, not inferred from
                    // the selection: a query argument is easy to get wrong, and
                    // the cost of being wrong here is deleting someone's file.
                    if (cursor.getInt(pendingColumn) != 1) continue
                    if (cursor.getString(ownerColumn) != ours) { skipped += 1; continue }
                    if (cursor.getString(pathColumn) != RELATIVE_PATH_STORED) { skipped += 1; continue }
                    if (!OWN_NAME.matches(cursor.getString(nameColumn) ?: "")) { skipped += 1; continue }
                    val row = android.content.ContentUris.withAppendedId(collection, cursor.getLong(idColumn))
                    if (runCatching { resolver.delete(row, null, null) }.getOrDefault(0) > 0) swept += 1
                }
            }
        } catch (e: Exception) {
            return JSONObject().put("ok", false).put("error", e.javaClass.simpleName).toString()
        }
        return JSONObject().put("ok", true)
            .put("swept", swept)
            .put("inspected", inspected)
            // Rows seen and deliberately left: the number that proves the
            // predicate is doing something rather than matching everything.
            .put("skipped", skipped)
            .toString()
    }

    /**
     * Hand a saved video to whatever the user picks.
     *
     * `ACTION_SEND` with a chooser, and the **durable `content:` uri** — never
     * the cache path the export produced. A `file:` uri would raise
     * `FileUriExposedException` on any modern target, and even where it did not
     * it would be a path into this app's private storage that the receiver
     * cannot open.
     *
     * `FLAG_GRANT_READ_URI_PERMISSION` and nothing else. The receiver needs to
     * read the video; it has no business writing to the user's gallery, and a
     * write grant handed out for a share is a permission nobody asked for.
     *
     * The item is untouched. Sharing does not copy, rename, re-publish or
     * release anything — the same row is offered every time.
     */
    fun share(context: Context, uri: String): String {
        val target = Uri.parse(uri)
        val send = android.content.Intent(android.content.Intent.ACTION_SEND).apply {
            type = MIME
            putExtra(android.content.Intent.EXTRA_STREAM, target)
            /*
              `ClipData` as well as the extra.

              The grant travels with the clip data, and a chooser that rebuilds
              the intent for the selected target can lose an extra-only uri —
              which produces a receiver that is handed a uri it cannot open.
            */
            clipData = android.content.ClipData.newUri(context.contentResolver, "video", target)
            addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        val chooser = android.content.Intent.createChooser(send, null).apply {
            // The chooser is started from outside an Activity context.
            addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
            addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        val describe = JSONObject()
            .put("action", send.action)
            .put("type", send.type)
            .put("uri", target.toString())
            .put("hasClipData", send.clipData != null)
            .put("clipUri", send.clipData?.getItemAt(0)?.uri?.toString())
            .put("grantsRead", send.flags and android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION != 0)
            .put("grantsWrite", send.flags and android.content.Intent.FLAG_GRANT_WRITE_URI_PERMISSION != 0)
        /*
          No compatible app is not an error.

          A device with nothing that accepts video/mp4 is unusual and possible,
          and the saved video is untouched either way — so this reports the
          absence and lets the UI say so.
        */
        val resolved = context.packageManager.queryIntentActivities(send, 0)
        if (resolved.isEmpty()) {
            return describe.put("ok", false).put("noTargets", true)
                .put("error", "no app on this device can share a video").toString()
        }
        return try {
            context.startActivity(chooser)
            describe.put("ok", true).put("targets", resolved.size).toString()
        } catch (e: Exception) {
            describe.put("ok", false)
                .put("error", "the share sheet could not be opened").toString()
        }
    }

    /** Gate-only support: is this uri still readable? Used after a restart. */
    fun readable(context: Context, uri: String): String =
        probe(context, Uri.parse(uri)).toString()
}
