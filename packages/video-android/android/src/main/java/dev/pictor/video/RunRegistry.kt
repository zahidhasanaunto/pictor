package dev.pictor.video

import java.util.concurrent.CountDownLatch

/**
 * Which run is in flight, so a cancellation can reach it — and release it.
 *
 * ## The two rules, and what each one cost
 *
 * **Publication and cancellation are one decision.** They used to be two steps
 * apiece: a run checked a `cancelled` flag and then assigned itself to a field,
 * while a cancel set that flag and then read that field. A cancel landing
 * between the check and the assignment read nothing, cancelled nothing and
 * released nothing, while the run it was meant to stop went on to start. The
 * waiter then sat until its timeout — 600 s, on an export a person was watching.
 * Here both sides take the same lock, so a cancel is either seen by the
 * publication or finds the published run. Never neither.
 *
 * **The waiter is released before anything that can block.** Media3's
 * `Transformer.cancel()` does not call the run's listener, so the cancelling
 * side must count the latch down itself — and it must do that *first*. Measured
 * on a wedged shard: the cancel found a live transformer and a live latch, and
 * the waiter still sat for 288 seconds, because `cancel()` blocks joining the
 * threads that are stuck and the countdown was the line after it. Stopping the
 * work is best-effort; ending the wait is not.
 *
 * Generic in the thing being stopped so this holds no Android types and the
 * rules above can be tested for real rather than re-stated in a test's own copy.
 */
internal class RunRegistry<T> {

    /** One run's registration: its waiter, and what would stop it. */
    class Handle<T>(val latch: CountDownLatch) {
        @Volatile internal var target: T? = null
        /** Set under the lock. True once a cancel has claimed this run. */
        @Volatile var cancelled: Boolean = false
            internal set
    }

    private val lock = Any()
    private var active: Handle<T>? = null

    /**
     * Offer a built run. `false` means a cancel got here first, so do not start
     * it — the caller releases its own latch and reports the run cancelled.
     */
    fun publish(handle: Handle<T>, target: T): Boolean = synchronized(lock) {
        if (handle.cancelled) return false
        handle.target = target
        active = handle
        true
    }

    /**
     * Claim whatever is in flight, release its waiter, then try to stop it.
     *
     * Returns false when there was nothing published — the caller has already
     * recorded the intent to cancel, and the run that has not published yet
     * will see it and refuse.
     *
     * `stop` runs after the release and its outcome is nobody's business here:
     * a stop that throws, blocks or never happens must not decide whether the
     * export is still waiting.
     */
    fun cancel(stop: (T) -> Unit): Boolean {
        val handle = synchronized(lock) {
            val current = active
            current?.cancelled = true
            current
        }
        if (handle == null) return false
        handle.latch.countDown()
        val target = handle.target
        if (target != null) stop(target)
        return true
    }

    /**
     * Mark the next publication refused, without needing one yet.
     *
     * A cancel that arrives while a composition is still being built has no run
     * to claim. Recording it on the handle is what makes the publication refuse
     * rather than start something nobody wants.
     */
    fun refuse(handle: Handle<T>) = synchronized(lock) { handle.cancelled = true }

    /**
     * Forget `handle`, if it is still the one in flight.
     *
     * Scoped, because the caller is a Media3 listener and a listener can arrive
     * **late**. `Transformer.cancel()` does not invoke it, so a wedged run's
     * listener may fire minutes later — by which time a newer export has
     * published itself here. An unscoped clear then forgot the *new* run, and
     * the next cancel found nothing to stop and nothing to release: the very
     * failure this class exists to prevent, reintroduced from the other end.
     *
     * Returns false when the handle was not current, which is the caller's
     * signal that its result belongs to an export nobody is waiting for.
     */
    fun clear(handle: Handle<T>): Boolean = synchronized(lock) {
        if (active !== handle) return false
        active = null
        true
    }

    /** Forget whatever is in flight. For a job ending, not for a listener. */
    fun clear() = synchronized(lock) { active = null }
}
