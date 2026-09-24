package dev.pictor.video

/**
 * Waiting for a run to settle, with an end that a cancel can bring forward.
 *
 * ## What this replaces, and what it cost
 *
 * The wait used to be a `Boolean`: settled, or not. A cancel released the
 * latch, so "not settled" could only mean the deadline had expired — and that
 * reasoning was only sound while the release was guaranteed. It is not. A
 * cancel arriving before a Transformer has published, or after its run has
 * already been cleared, has no latch to count down; it sets the cancelled flag
 * and returns. The waiter then sat out its whole deadline with the flag true
 * beside it, and **logged that flag every four seconds while doing so**.
 *
 * Measured, six times: a wedged shard reported its stall in about seven seconds
 * and the export settled 600 010 ms later, because 600 s was the deadline it
 * had been given. A person watching an export that is already known to have
 * failed waits ten minutes.
 *
 * So the flag is now part of the exit condition rather than a decoration on the
 * log line, and the answer is three-valued: a deadline that genuinely expired
 * and a run that was cancelled are different failures, and only one of them
 * means the platform stopped answering.
 *
 * ## Settling outranks cancelling
 *
 * Checked in that order deliberately. A run that finished while the cancel was
 * in flight has a real result, and reporting it as cancelled would throw away
 * an export that succeeded.
 *
 * ## No Android, on purpose
 *
 * Time, waiting and the cancel flag all arrive as functions, so the orderings
 * that caused this can be tested on the JVM instead of being restated in a
 * comment. `RunRegistry` is factored the same way and for the same reason.
 */
internal object BoundedWait {

    enum class Outcome {
        /** The run answered: a result or a failure is waiting to be read. */
        Settled,

        /** A cancel claimed the run before it answered. */
        Cancelled,

        /** The deadline expired with no answer and no cancel. */
        TimedOut,
    }

    /**
     * Wait in slices until the run settles, a cancel claims it, or time runs out.
     *
     * @param awaitSlice waits up to that many milliseconds, true if it settled.
     * @param cancelled read between slices, and once before the first.
     * @param onSlice called with the total waited so far, for the progress log.
     */
    fun await(
        timeoutMs: Long,
        sliceMs: Long,
        nowMs: () -> Long,
        awaitSlice: (Long) -> Boolean,
        cancelled: () -> Boolean,
        onSlice: (Long) -> Unit,
    ): Outcome {
        val deadlineMs = nowMs() + timeoutMs
        /*
          Before the first slice, not only between them.

          A cancel that lands while the composition is still being built is the
          common case — it is exactly the one with no published run to claim —
          and waiting a whole slice to notice it would put the floor for a
          cancelled export at the reporting interval.
        */
        if (cancelled()) return Outcome.Cancelled
        var waitedMs = 0L
        while (true) {
            val remainingMs = deadlineMs - nowMs()
            if (remainingMs <= 0) return Outcome.TimedOut
            val slice = minOf(sliceMs, remainingMs)
            if (awaitSlice(slice)) return Outcome.Settled
            // The run may have settled and been cancelled in the same slice;
            // `awaitSlice` answered first, so this only runs when it did not.
            if (cancelled()) return Outcome.Cancelled
            waitedMs += slice
            onSlice(waitedMs)
        }
    }
}
