package dev.pictor.video

/**
 * CompositionPlayer emits project-time PTS, not playlist transition events.
 * Tag the actual offered frame using compiled exclusive window ends, never
 * the playhead: outgoing and incoming frames can be in flight at the seam.
 */
internal fun compositionWindowAt(presentationUs: Long, windowEndsUs: LongArray): Int {
    if (presentationUs < 0 || windowEndsUs.isEmpty()) return -1
    var low = 0
    var high = windowEndsUs.size
    while (low < high) {
        val mid = (low + high) ushr 1
        if (presentationUs < windowEndsUs[mid]) high = mid else low = mid + 1
    }
    return low.coerceAtMost(windowEndsUs.lastIndex)
}
