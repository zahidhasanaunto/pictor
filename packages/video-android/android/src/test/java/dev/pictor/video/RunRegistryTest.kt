package dev.pictor.video

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.CyclicBarrier
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * The two rules a wedged export was waiting ten minutes on.
 *
 * Both were found on a device, in an export of a sped-up clip: the shard did
 * all of its work — 180 inputs in, its full 28 frames out — and Media3 then
 * never called the run's listener. Everything after that was this class's
 * business, and it got both halves wrong.
 */
class RunRegistryTest {

    private fun handle() = RunRegistry.Handle<String>(CountDownLatch(1))

    @Test
    fun `a cancel before publication refuses the run`() {
        val registry = RunRegistry<String>()
        val h = handle()
        registry.refuse(h)
        assertFalse("a refused run must not start", registry.publish(h, "transformer"))
    }

    @Test
    fun `a cancel after publication reaches the run and releases its waiter`() {
        val registry = RunRegistry<String>()
        val h = handle()
        assertTrue(registry.publish(h, "transformer"))

        val stopped = mutableListOf<String>()
        assertTrue(registry.cancel { stopped.add(it) })

        assertEquals(listOf("transformer"), stopped)
        assertEquals("the waiter must be released", 0L, h.latch.count)
    }

    /**
     * The 288-second one.
     *
     * `Transformer.cancel()` blocks joining Media3's internal threads, and on a
     * wedged pipeline those are the threads that are stuck. With the countdown
     * written after it, the waiter was never released at all — the cancel found
     * a live transformer and a live latch and the export sat there until its
     * timeout. Stopping the work is best-effort; ending the wait is not.
     */
    @Test
    fun `the waiter is released even when stopping never returns`() {
        val registry = RunRegistry<String>()
        val h = handle()
        registry.publish(h, "transformer")

        val forever = CountDownLatch(1)
        val canceller = Thread { registry.cancel { forever.await() } }
        canceller.start()
        try {
            assertTrue(
                "the latch must open without waiting for the stop to return",
                h.latch.await(2, TimeUnit.SECONDS),
            )
        } finally {
            forever.countDown()
            canceller.join(2_000)
        }
    }

    @Test
    fun `a stop that throws still leaves the waiter released`() {
        val registry = RunRegistry<String>()
        val h = handle()
        registry.publish(h, "transformer")
        runCatching { registry.cancel { error("the platform refused") } }
        assertEquals(0L, h.latch.count)
    }

    @Test
    fun `cancelling with nothing published says so`() {
        assertFalse(RunRegistry<String>().cancel { })
    }

    /**
     * The race itself, driven rather than described.
     *
     * Publication used to be "check the flag, then assign" and cancellation
     * "set the flag, then read the field". A cancel landing in that gap did
     * nothing and the run started anyway. For every iteration exactly one of
     * the two must take effect: either the publication is refused, or the
     * cancel claims the published run. "Neither" is the defect, and it is what
     * this hammers for.
     */
    @Test
    fun `a publication and a cancel never both miss`() {
        val neither = AtomicInteger(0)
        repeat(2_000) {
            val registry = RunRegistry<String>()
            val h = handle()
            val gate = CyclicBarrier(2)
            var published = false
            var claimed = false

            val publisher = Thread {
                gate.await()
                published = registry.publish(h, "transformer")
            }
            val canceller = Thread {
                gate.await()
                // What the gate does: record the intent, then claim whatever is
                // in flight. Both orderings of the two threads are exercised.
                registry.refuse(h)
                claimed = registry.cancel { }
            }
            publisher.start(); canceller.start()
            publisher.join(); canceller.join()

            /*
              `published` false means the run never started, so there is nothing
              to release. `claimed` true means the cancel released it. One of
              those must hold — and if the run started, its latch must be open.
            */
            if (published && !claimed) neither.incrementAndGet()
            if (published) {
                assertEquals("a started run must end up released", 0L, h.latch.count)
            }
        }
        assertEquals("a run started with nothing to release it", 0, neither.get())
    }

    /*
      The same failure from the other end: a listener arriving after its export
      has been given up on.

      `Transformer.cancel()` never calls the listener, so a wedged run's
      completion can land minutes later — by which time a newer export owns the
      registry. An unscoped clear forgot the *new* run, and the next cancel then
      found nothing to stop and nothing to release, which is a stall that lasts
      until the deadline.
    */
    @Test
    fun `a late listener cannot forget a newer run`() {
        val registry = RunRegistry<String>()
        val old = RunRegistry.Handle<String>(CountDownLatch(1))
        val new = RunRegistry.Handle<String>(CountDownLatch(1))

        registry.publish(old, "wedged")
        // The wedged export gives up; the job ends and a new one takes over.
        registry.clear()
        registry.publish(new, "fresh")

        // Now the old Transformer finally answers.
        assertEquals(false, registry.clear(old))

        var stopped: String? = null
        assertEquals(true, registry.cancel { stopped = it })
        assertEquals("fresh", stopped)
        assertEquals("the newer run must still be releasable", 0L, new.latch.count)
    }

    @Test
    fun `clearing the run in flight reports that it was the one`() {
        val registry = RunRegistry<String>()
        val handle = RunRegistry.Handle<String>(CountDownLatch(1))
        registry.publish(handle, "a")
        assertEquals(true, registry.clear(handle))
        // And nothing is left to cancel.
        assertEquals(false, registry.cancel { })
    }
}
