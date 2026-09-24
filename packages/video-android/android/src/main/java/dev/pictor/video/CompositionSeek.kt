package dev.pictor.video

import androidx.media3.common.Player

/** Media3 seeks in milliseconds. A duplicate must not erase its latched frame. */
internal fun isRedundantCompositionSeek(positionMs: Long, targetUs: Long, state: Int): Boolean =
    (state == Player.STATE_READY || state == Player.STATE_BUFFERING) &&
        positionMs == targetUs / 1000
