package dev.pictor.video

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * The comparison whose absence was the defect.
 *
 * A player attaches to a `Surface` once and keeps it for life, so a surface
 * replaced underneath it leaves the player rendering into an orphan — decoding,
 * releasing frames, reporting nothing wrong, and delivering none of them to the
 * live texture. Measured on a Pixel 7: metadata offered climbing 2018 → 2164
 * over five seconds while availability stayed pinned at 180 and the renderer
 * pulled zero frames, with a black preview and playback state READY.
 */
class SurfaceAttachmentTest {

    @Before
    fun reset() {
        SurfaceGeneration.resetForTest()
    }

    @Test
    fun `never attached is stale`() {
        // NONE is not "generation zero", it is "no attachment" — and a player
        // that has never attached cannot show anything.
        assertTrue(SurfaceGeneration.isStale(SurfaceGeneration.NONE))
    }

    @Test
    fun `a new surface advances the generation`() {
        val before = SurfaceGeneration.current
        assertTrue(SurfaceGeneration.advance() > before)
    }

    @Test
    fun `an attachment to the live surface is current`() {
        val attached = SurfaceGeneration.advance()
        assertFalse(SurfaceGeneration.isStale(attached))
    }

    @Test
    fun `an attachment made before a replacement is stale`() {
        val attached = SurfaceGeneration.advance()
        // The editor remounts and builds a new texture and surface.
        SurfaceGeneration.advance()
        assertTrue(
            "a player holding the previous surface must be re-attached",
            SurfaceGeneration.isStale(attached),
        )
    }

    @Test
    fun `re-attaching an unchanged surface is not required`() {
        // Idempotence matters: re-attaching for no reason makes Media3 drop and
        // rebuild its output, which costs frames at exactly the wrong moment.
        val attached = SurfaceGeneration.advance()
        assertFalse(SurfaceGeneration.isStale(attached))
        assertFalse(SurfaceGeneration.isStale(attached))
    }

    @Test
    fun `every replacement is detected, not only the first`() {
        var attached = SurfaceGeneration.advance()
        repeat(5) {
            SurfaceGeneration.advance()
            assertTrue(SurfaceGeneration.isStale(attached))
            attached = SurfaceGeneration.current
            assertFalse(SurfaceGeneration.isStale(attached))
        }
    }
}
