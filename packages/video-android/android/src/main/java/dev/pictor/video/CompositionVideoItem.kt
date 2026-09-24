package dev.pictor.video

import androidx.media3.common.MediaItem
import androidx.media3.transformer.EditedMediaItem

/**
 * Media3 applies the MediaItem's trim itself. Its duration is the untrimmed
 * source duration, NOT end - start: that would apply the trim twice and reject
 * any end beyond that shortened duration. Speed is applied separately as well.
 * Legacy callers without metadata supply endUs as the known source extent;
 * with an explicit clipping end this gives the same presentation duration.
 */
internal fun compositionVideoItem(media: MediaItem, sourceDurationUs: Long): EditedMediaItem.Builder =
    EditedMediaItem.Builder(media)
        .setRemoveAudio(true)
        .setDurationUs(sourceDurationUs)
