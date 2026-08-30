package dev.pictor.video

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * The attachment lifecycle, as a sequence of events rather than a snapshot.
 *
 * A player attaches to a `Surface` once and keeps it for life, so a surface
 * replaced underneath it leaves the player rendering into an orphan — decoding,
 * releasing frames, reporting nothing wrong, and delivering none of them to the
 * live texture. Measured on a Pixel 7: metadata offered climbing 2018 → 2164
 * over five seconds while availability stayed pinned at 180 and the renderer
 * pulled zero frames, with a black preview and playback state READY.
 *
 * Every case below is an ordering that actually happens on a device. The
 * interesting ones are the two where the obvious implementation is wrong: a
 * playlist arriving before any surface, and an old screen's teardown arriving
 * after the new screen is already running.
 */
class SurfaceAttachmentTest {

    private lateinit var attachment: SurfaceAttachment

    @Before
    fun setUp() {
        attachment = SurfaceAttachment()
    }

    /** Attach the way the adapter does: only when something needs it. */
    private fun attachIfNeeded(): Boolean = attachment.attach()

    @Test
    fun `surface before playlist attaches once and stays attached`() {
        attachment.surfaceLive()
        assertTrue("a new surface must be attached", attachIfNeeded())
        assertEquals(1, attachment.attachments)
        // The playlist then loads and must not cause a second attachment.
        assertFalse("loading a playlist must not rebuild the output", attachIfNeeded())
        assertEquals(1, attachment.attachments)
    }

    @Test
    fun `playlist before surface attaches when the surface arrives`() {
        // Nothing is live yet: a playlist can be loaded with no surface at all,
        // and attaching to nothing must not be mistaken for being attached.
        assertFalse(attachment.needsAttach())
        assertFalse(attachIfNeeded())
        assertEquals(SurfaceAttachment.NONE, attachment.attached)

        attachment.surfaceLive()
        assertTrue("the surface arriving is what triggers attachment", attachIfNeeded())
        assertEquals(attachment.live, attachment.attached)
    }

    @Test
    fun `a remount with an unchanged playlist still re-attaches`() {
        attachment.surfaceLive()
        attachIfNeeded()
        val first = attachment.attached

        // The screen remounts. The playlist is identical, so nothing about the
        // media changes — but the texture and its surface are new, and that is
        // exactly the case that used to render into an orphan.
        attachment.surfaceLive()
        assertTrue(attachment.isStale(first))
        assertTrue(attachIfNeeded())
        assertEquals(2, attachment.attachments)
    }

    @Test
    fun `a rapid replacement lands on the newest surface`() {
        attachment.surfaceLive()
        // B arrives before A was ever attached — the player must end up on B,
        // not on A and certainly not on both.
        val b = attachment.surfaceLive()
        assertTrue(attachIfNeeded())
        assertEquals(b, attachment.attached)
        assertEquals("only the surface that is live gets attached", 1, attachment.attachments)
    }

    @Test
    fun `a late teardown of the old surface cannot detach the new one`() {
        val a = attachment.surfaceLive()
        attachIfNeeded()
        val b = attachment.surfaceLive()
        attachIfNeeded()

        // The old screen's cleanup runs now, after the new screen is already
        // live and attached. Retiring unconditionally here would detach what is
        // on screen and reproduce the defect this whole type exists to prevent.
        assertFalse("retiring an old surface must be refused", attachment.retire(a))
        assertEquals("the live surface must be untouched", b, attachment.live)
        assertEquals(b, attachment.attached)
        assertFalse(attachment.needsAttach())
    }

    @Test
    fun `retiring the live surface is idempotent`() {
        val a = attachment.surfaceLive()
        attachIfNeeded()
        assertTrue(attachment.retire(a))
        assertEquals(SurfaceAttachment.NONE, attachment.live)
        // Twice, and out of order, must all be no-ops rather than errors.
        assertFalse(attachment.retire(a))
        assertFalse(attachment.retire(SurfaceAttachment.NONE))
        assertFalse(attachment.needsAttach())
    }

    @Test
    fun `attaching the same generation repeatedly does nothing`() {
        attachment.surfaceLive()
        assertTrue(attachIfNeeded())
        repeat(10) {
            assertFalse("re-attaching must not rebuild Media3's output", attachIfNeeded())
        }
        assertEquals(1, attachment.attachments)
    }

    @Test
    fun `a player reused across unmount and re-entry follows the surface`() {
        // The player is process-scoped: it outlives the screen. This is the full
        // sequence a user produces by leaving the editor and coming back.
        val first = attachment.surfaceLive()
        attachIfNeeded()

        // Leaving: the screen tears its surface down.
        assertTrue(attachment.retire(first))
        assertFalse(attachment.needsAttach())

        // Returning: a new texture and surface, same player.
        val second = attachment.surfaceLive()
        assertTrue(attachment.needsAttach())
        assertTrue(attachIfNeeded())
        assertEquals(second, attachment.attached)
        assertFalse(attachment.isStale(attachment.attached))
    }

    // ── Latch ownership ─────────────────────────────────────────────
    // `VideoSurface.update` gates every latch on the same comparison, so these
    // describe which ticks are allowed to call updateTexImage at all. The
    // invalid call is prevented here rather than caught at the call site.

    @Test
    fun `a latch is allowed only for the live surface`() {
        val generation = attachment.surfaceLive()
        assertFalse("the live surface may latch", attachment.isStale(generation))
    }

    @Test
    fun `a latch is refused after its surface is retired`() {
        val generation = attachment.surfaceLive()
        attachment.retire(generation)
        // A worklet can tick once more after teardown; that tick must not reach
        // updateTexImage, because the texture it would latch into is gone.
        assertTrue(attachment.isStale(generation))
    }

    @Test
    fun `a latch is refused after the surface is replaced`() {
        val old = attachment.surfaceLive()
        attachment.surfaceLive()
        // The old screen's worklet may still be running. Latching here would
        // pull frames into a texture nobody draws — and would consume the
        // availability event the live texture needed.
        assertTrue(attachment.isStale(old))
    }

    @Test
    fun `rapid re-entry leaves exactly one latching generation`() {
        val generations = (1..5).map { attachment.surfaceLive() }
        val live = generations.last()
        for (stale in generations.dropLast(1)) {
            assertTrue("only the newest surface may latch", attachment.isStale(stale))
        }
        assertFalse(attachment.isStale(live))
    }

    @Test
    fun `generations are never reused`() {
        // Reuse would make a late teardown indistinguishable from a live one.
        val seen = mutableSetOf<Int>()
        repeat(20) {
            val generation = attachment.surfaceLive()
            assertTrue("generation $generation was handed out twice", seen.add(generation))
        }
    }
}
