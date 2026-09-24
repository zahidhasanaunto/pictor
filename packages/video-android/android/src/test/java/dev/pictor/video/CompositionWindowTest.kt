package dev.pictor.video

import org.junit.Assert.assertEquals
import org.junit.Test

class CompositionWindowTest {
    private val ends = longArrayOf(4_810_000, 8_810_000, 14_810_000)

    @Test fun firstClip() = assertEquals(0, compositionWindowAt(1_000_000, ends))
    @Test fun outgoingFrameBeforeSeam() = assertEquals(0, compositionWindowAt(4_809_999, ends))
    @Test fun incomingFrameAtSeam() = assertEquals(1, compositionWindowAt(4_810_000, ends))
    @Test fun thirdClipAtSeam() = assertEquals(2, compositionWindowAt(8_810_000, ends))
    @Test fun endFrameKeepsLastWindow() = assertEquals(2, compositionWindowAt(14_810_000, ends))
    @Test fun unknownFrameIsNotFirstClip() = assertEquals(-1, compositionWindowAt(-1, ends))
    @Test fun emptyTimeline() = assertEquals(-1, compositionWindowAt(0, longArrayOf()))
    @Test fun backwardsSeekDoesNotKeepLaterIdentity() {
        assertEquals(2, compositionWindowAt(10_000_000, ends))
        assertEquals(0, compositionWindowAt(0, ends))
    }
    @Test fun pendingFrameOwnsIdentityEvenWhenOtherPlayerMoves() {
        val previousWindow = FrameClock.windowIndex
        FrameClock.reset()
        PlaybackAnchor.reset()
        try {
            FrameClock.offerForWindow(6_000_000, 1_000_000_000, 1)
            FrameClock.windowIndex = 2
            FrameClock.markAvailable()
            val frame = FrameClock.take(1_000_000_000)
            assertEquals(1L, frame!![FrameClock.Field.WINDOW_INDEX])
        } finally {
            FrameClock.reset()
            FrameClock.windowIndex = previousWindow
        }
    }
}
