package dev.pictor.video

/**
 * Where a resume may be released, and where it has to be re-primed first.
 *
 * The readiness gate releases the transport only on a frame that shows the
 * epoch's position. That is the right rule, and it is kept exactly: this is the
 * arithmetic behind it, pulled out so it can be reasoned about and tested
 * without a player.
 *
 * ## The failure it exists for
 *
 * A resume's target is the transport clock, and the clock can sit ahead of the
 * newest frame that exists. When the app goes to the background the renderer
 * stops latching before the transport stops counting, so the last frame on
 * screen ends up a frame or two behind the position the player reports. Arming
 * on the clock then asks for a frame that nothing will produce — the decoder is
 * paused, and Media3 need not emit anything for a seek to the position it is
 * already at — so the gate waits out its three seconds and the transport is
 * left stopped. Pressing play again re-arms the same impossible wait.
 *
 * Measured on a Pixel 7, opening the system document picker from "Add music":
 * targets 46,667 us and 53,334 us ahead of the newest frame against a 40,000 us
 * backward tolerance, wedging two runs in five. The runs that recovered had
 * gaps inside the tolerance.
 *
 * ## What is done about it
 *
 * Re-prime, rather than relax. When no frame can satisfy the hold, playback
 * seeks to the timestamp of the frame already on screen — a real position that
 * differs from the clock, so the decoder emits for it — and the gate then
 * releases on a frame produced for this epoch. The tolerances are untouched,
 * nothing starts on an unverified frame, and the distance moved is whatever the
 * renderer fell behind rather than a nudge chosen to clear the comparison.
 */
internal object ResumeReadiness {

    /**
     * How far a frame may sit from the epoch's target and still be its first.
     *
     * Backwards by about a frame, because a seek lands on the preceding
     * keyframe-derived sample; forwards by a second, because the first frame
     * after a seek into a long GOP can legitimately be later than asked for.
     */
    const val FRAME_MATCH_BACK_US = 40_000L
    const val FRAME_MATCH_AHEAD_US = 1_000_000L

    /** Whether a frame at [framePtsUs] shows the position [targetUs] asks for. */
    fun matches(framePtsUs: Long, targetUs: Long): Boolean =
        framePtsUs >= targetUs - FRAME_MATCH_BACK_US &&
            framePtsUs <= targetUs + FRAME_MATCH_AHEAD_US

    /**
     * The position a stalled resume has to re-prime at, or null to wait as usual.
     *
     * [framePtsUs] is the newest latched, associated frame of the current
     * generation, or null when there is none — after a seek, for instance, where
     * `FrameClock.bump` has cleared it and the seek's own frame is on its way.
     * With nothing latched there is nothing to re-prime at and nothing to
     * conclude, so the ordinary wait applies.
     *
     * Returns null when the gate can already be satisfied, so an ordinary start
     * or seek is completely unaffected: this only fires where playback would
     * otherwise wait for a frame that cannot arrive.
     *
     * A frame further behind than [FRAME_MATCH_AHEAD_US] is not treated as the
     * current picture at all. That is a stalled pipeline rather than a renderer
     * that stopped a couple of frames early, and seeking a second backwards to
     * meet it would be starting playback somewhere nobody asked for. It is left
     * to time out and be reported, which is what that timeout is for.
     */
    fun primeTargetUs(clockUs: Long, framePtsUs: Long?): Long? {
        if (framePtsUs == null) return null
        if (matches(framePtsUs, clockUs)) return null
        // Ahead of the clock is not this problem: a frame in front of the target
        // is already covered by the forward tolerance, and seeking back to it
        // would move playback the wrong way.
        if (framePtsUs > clockUs) return null
        if (framePtsUs < clockUs - FRAME_MATCH_AHEAD_US) return null
        return framePtsUs
    }
}
