package dev.pictor.video

import androidx.media3.common.Player
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CompositionSeekTest {
    @Test fun readySamePositionKeepsFrame() = assertTrue(isRedundantCompositionSeek(0, 0, Player.STATE_READY))
    @Test fun duplicateWhileBufferingKeepsPendingMetadata() = assertTrue(isRedundantCompositionSeek(150, 150_000, Player.STATE_BUFFERING))
    @Test fun media3MillisecondPrecision() = assertTrue(isRedundantCompositionSeek(150, 150_999, Player.STATE_READY))
    @Test fun aRealSeekInvalidates() = assertFalse(isRedundantCompositionSeek(150, 151_000, Player.STATE_READY))
    @Test fun idleStillNeedsSeek() = assertFalse(isRedundantCompositionSeek(0, 0, Player.STATE_IDLE))
    @Test fun endedStillNeedsSeek() = assertFalse(isRedundantCompositionSeek(0, 0, Player.STATE_ENDED))
}
