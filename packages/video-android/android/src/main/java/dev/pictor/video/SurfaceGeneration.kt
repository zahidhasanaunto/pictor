package dev.pictor.video

/**
 * Which presentation surface is the live one.
 *
 * A player attaches to a `Surface` once and keeps it for life. When the surface
 * is replaced — a remounted editor, a second `create` — the player goes on
 * rendering into the one it was born with: it decodes, it releases frames, it
 * reports no error, and the live texture receives nothing. On a Pixel 7 that
 * read as metadata offered climbing past 2000 while availability sat at 180 and
 * the renderer pulled zero frames, with a black preview and a healthy player.
 *
 * Nothing in that is an error condition, which is why it needs a counter rather
 * than a try/catch. Holding a generation lets an attachment be *compared*
 * against reality instead of assumed current.
 *
 * Deliberately free of Android types so the comparison — the whole of the
 * defect — is testable on the JVM without a device or a mock.
 */
internal object SurfaceGeneration {

    /** Never-attached. Distinct from any real generation, and always stale. */
    const val NONE = 0

    @Volatile
    var current: Int = NONE
        private set

    /** A new surface exists. Anything attached to the previous one is stale. */
    @JvmStatic
    fun advance(): Int {
        current += 1
        return current
    }

    /**
     * Whether an attachment made at [attached] is still the live surface.
     *
     * [NONE] is stale by definition: a player that has never attached cannot
     * show anything, and treating it as current would leave it that way.
     */
    @JvmStatic
    fun isStale(attached: Int): Boolean = attached == NONE || attached != current

    /** Test seam. Production never rewinds a generation. */
    @JvmStatic
    fun resetForTest() {
        current = NONE
    }
}
