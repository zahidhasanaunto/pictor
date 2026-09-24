package dev.pictor.video

import androidx.media3.common.MediaItem
import androidx.media3.transformer.EditedMediaItem
import org.junit.Assert.assertEquals
import org.junit.Test

class CompositionVideoItemTest {
    private fun presentation(startUs: Long, endUs: Long, sourceDurationUs: Long): Long {
        val media = MediaItem.Builder()
            .setClippingConfiguration(MediaItem.ClippingConfiguration.Builder()
                .setStartPositionUs(startUs).setEndPositionUs(endUs).build())
            .build()
        val item = compositionVideoItem(media, sourceDurationUs).build()
        // Exercise Media3's own validation, not a transcription of its maths.
        val method = EditedMediaItem::class.java.getDeclaredMethod("getPresentationDurationUs")
        method.isAccessible = true
        return method.invoke(item) as Long
    }

    @Test fun untrimmed() = assertEquals(6_000_000L, presentation(0, 6_000_000, 6_000_000))
    @Test fun trimStart() = assertEquals(4_809_000L, presentation(1_191_000, 6_000_000, 6_000_000))
    @Test fun trimEnd() = assertEquals(4_000_000L, presentation(0, 4_000_000, 6_000_000))
    @Test fun trimBoth() = assertEquals(3_000_000L, presentation(1_000_000, 4_000_000, 6_000_000))
    @Test fun legacyExplicitEnd() = assertEquals(3_000_000L, presentation(1_000_000, 4_000_000, 4_000_000))
}
