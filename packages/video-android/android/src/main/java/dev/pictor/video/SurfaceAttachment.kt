package dev.pictor.video

/**
 * Which presentation surface is live, and which one the player is attached to.
 *
 * A player attaches to a `Surface` once and keeps it for life. When the surface
 * is replaced — a remounted editor, a second `create` — the player goes on
 * rendering into the one it was born with: it decodes, it releases frames, it
 * reports no error, and the live texture receives nothing. On a Pixel 7 that
 * read as metadata offered climbing 2018 → 2164 over five seconds while
 * availability sat at 180 and the renderer pulled zero frames, with a black
 * preview and playback state READY.
 *
 * Nothing in that is an error condition, so it needs a comparison rather than a
 * try/catch. Two facts are enough: which surface is live, and which one an
 * attachment was made against.
 *
 * **Attachment is the adapter's job, not the host's.** A caller that has to
 * remember to re-attach will forget, and the symptom is a black rectangle with
 * healthy counters. So creating a surface attaches it, and this type only
 * decides *whether* an attachment is needed.
 *
 * Deliberately free of Android types and of any player, so the whole decision is
 * testable on the JVM without a device, a mock, or a codec.
 */
internal class SurfaceAttachment {

    /** No surface, and no attachment. Distinct from any real generation. */
    companion object {
        const val NONE = 0
    }

    /** The generation of the surface that is currently live. */
    @Volatile
    var live: Int = NONE
        private set

    /** The generation the player is attached to, or [NONE]. */
    @Volatile
    var attached: Int = NONE
        private set

    /** Attachments actually performed. A gate on needless output rebuilds. */
    @Volatile
    var attachments: Int = 0
        private set

    /** Surfaces that have ever been live. Only ever increases. */
    @Volatile
    var created: Int = 0
        private set

    /**
     * A new surface is live. Returns its generation.
     *
     * Never reuses a number, so a teardown arriving late can always be told
     * apart from the surface it is trying to retire.
     */
    fun surfaceLive(): Int {
        created += 1
        live = created
        return live
    }

    /** Whether an attachment made at [generation] is still the live surface. */
    fun isStale(generation: Int): Boolean = generation == NONE || generation != live

    /** Whether the player needs attaching to the live surface right now. */
    fun needsAttach(): Boolean = live != NONE && isStale(attached)

    /**
     * Record an attachment to whatever is live. Returns whether it acted.
     *
     * Idempotent: re-attaching an unchanged surface makes Media3 drop and
     * rebuild its output, which costs frames at exactly the wrong moment.
     */
    fun attach(): Boolean {
        if (!needsAttach()) return false
        attached = live
        attachments += 1
        return true
    }

    /**
     * Retire the surface of [generation]. Returns whether it was the live one.
     *
     * **Generation-checked, and this is the point.** Teardown of an old surface
     * can arrive after a newer one is already live and attached — the old
     * screen's cleanup running after the new screen's setup, which is the
     * ordinary case rather than a race. Clearing unconditionally there would
     * detach the surface that is actually on screen and reproduce the very
     * defect this exists to prevent.
     *
     * Idempotent: retiring something already retired changes nothing.
     */
    fun retire(generation: Int): Boolean {
        if (generation == NONE || generation != live) return false
        live = NONE
        attached = NONE
        return true
    }

    /** Test seam. Production never rewinds. */
    fun resetForTest() {
        live = NONE
        attached = NONE
        attachments = 0
        created = 0
    }
}
