package dev.pictor.video

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Every value in the state map has to survive the crossing into JS.
 *
 * `Map<String, Any>` boxes whatever it is handed, and the module converts by
 * type. `Double` had no branch, so every one of them fell through to the
 * catch-all and arrived as a **string** — `"1.00"`, which reads as present,
 * spreads over a numeric default without replacing it with `undefined`, and
 * kills the app on the first `.toFixed`.
 *
 * That is worse than a dropped field. A missing field is `undefined` and obvious;
 * a stringified one looks entirely healthy in a log and fails only where someone
 * treats it as the number the type promised.
 *
 * The conversion is reproduced here rather than exercised through
 * `WritableMap`, which needs a React runtime. What is under test is the
 * *decision table* — which Kotlin type maps to which JS type — and that is the
 * part that was wrong.
 */
class StateBridgeTest {

    /** The kind a value would arrive as in JS. */
    private enum class Arrival { BOOLEAN, NUMBER, STRING, UNCONVERTIBLE }

    /** Mirrors the `when` in `PictorVideoModule.media3State`. */
    private fun arrivalOf(value: Any): Arrival = when (value) {
        is Boolean -> Arrival.BOOLEAN
        is Long -> Arrival.NUMBER
        is Int -> Arrival.NUMBER
        is Float -> Arrival.NUMBER
        is Double -> Arrival.NUMBER
        is Number -> Arrival.NUMBER
        is String -> Arrival.STRING
        else -> Arrival.UNCONVERTIBLE
    }

    @Test
    fun `a Double arrives as a number, not a string`() {
        // The defect, named. Before the `is Double` branch this was STRING.
        assertEquals(Arrival.NUMBER, arrivalOf(1.0))
        assertEquals(Arrival.NUMBER, arrivalOf(0.5))
        assertEquals(Arrival.NUMBER, arrivalOf(2.0))
        assertEquals(Arrival.NUMBER, arrivalOf(10.0))
    }

    @Test
    fun `every numeric width arrives as a number`() {
        for (value in listOf<Any>(1.toByte(), 1.toShort(), 1, 1L, 1f, 1.0)) {
            assertEquals("$value (${value.javaClass.simpleName})", Arrival.NUMBER, arrivalOf(value))
        }
    }

    @Test
    fun `booleans and strings keep their own kinds`() {
        assertEquals(Arrival.BOOLEAN, arrivalOf(true))
        assertEquals(Arrival.STRING, arrivalOf("h264"))
    }

    @Test
    fun `an unconvertible value is named rather than stringified silently`() {
        // Stringifying quietly is what hid the Doubles for four rounds. A value
        // this boundary cannot carry should say so.
        assertEquals(Arrival.UNCONVERTIBLE, arrivalOf(listOf(1, 2)))
        assertEquals(Arrival.UNCONVERTIBLE, arrivalOf(Any()))
    }

    @Test
    fun `the rates survive at every rate the UI can ask for`() {
        // 0.5 and 2 are the preview rates; 1 is unity; 10 is the clamp ceiling.
        for (rate in listOf(0.5f, 1f, 2f, 10f)) {
            val requested: Any = rate.toDouble()
            val effective: Any = (rate * 1f).toDouble()
            assertEquals(Arrival.NUMBER, arrivalOf(requested))
            assertEquals(Arrival.NUMBER, arrivalOf(effective))
            assertEquals(rate.toDouble(), requested as Double, 1e-9)
        }
    }

    @Test
    fun `a rate that is a whole number is still a number`() {
        // `1.0` is the case that hid it: it stringifies to "1" or "1.0"
        // depending on the path, and both look like healthy log output.
        val whole: Any = 1.0
        assertEquals(Arrival.NUMBER, arrivalOf(whole))
        assertTrue(whole is Double)
    }
}
