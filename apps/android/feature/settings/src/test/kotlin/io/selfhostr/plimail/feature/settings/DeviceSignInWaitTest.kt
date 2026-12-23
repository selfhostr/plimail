package io.selfhostr.plimail.feature.settings

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** When a sign-in with a code is checked, on a clock moved by hand. */
class DeviceSignInWaitTest {
    private var time = 1_000_000L

    private fun started(expiresIn: Long = 900, interval: Long = 5) = DeviceSignInWait.started({ time }, expiresIn, interval)

    @Test
    fun `the first check comes one interval after the code`() {
        val w = started(interval = 7)
        assertEquals(7_000, w.untilNext())
        time += 6_999
        assertEquals(1, w.untilNext())
        time += 50
        assertEquals(0, w.untilNext())
    }

    @Test
    fun `the server sets the pace, slower when Microsoft asks to slow down`() {
        val w = started()
        time += 5_000
        w.pending(5)
        assertEquals(5_000, w.untilNext())
        time += 5_000
        w.pending(10)
        assertEquals(10_000, w.untilNext())
        // Never in a loop without a pause, nor asleep for good.
        w.pending(0)
        assertEquals(1_000, w.untilNext())
        w.pending(100_000)
        assertEquals(60_000, w.untilNext())
    }

    @Test
    fun `nothing is asked while the screen is not in front, and at once when it is back`() {
        val w = started()
        w.left()
        assertNull(w.untilNext())
        time += 60_000
        assertNull(w.untilNext())
        w.back()
        assertEquals(0, w.untilNext())
    }

    @Test
    fun `coming and going many times does not check faster than the server asked`() {
        val w = started()
        repeat(20) {
            w.left()
            w.back()
        }
        assertEquals(5_000, w.untilNext())
        time += 5_000
        w.pending(10)
        repeat(20) {
            time += 100
            w.left()
            w.back()
            w.hurry()
        }
        assertEquals(8_000, w.untilNext())
        // A lost network's longer wait is dropped, the pace is not.
        time += 8_000
        w.noAnswer()
        w.noAnswer()
        w.noAnswer()
        assertEquals(40_000, w.untilNext())
        w.left()
        w.back()
        assertEquals(10_000, w.untilNext())
    }

    @Test
    fun `showing a screen that never left does not hurry the check`() {
        val w = started()
        w.back()
        assertEquals(5_000, w.untilNext())
    }

    @Test
    fun `without an answer it asks less and less often, then as before`() {
        val w = started()
        val waits = List(6) {
            w.noAnswer()
            w.untilNext()
        }
        assertEquals(listOf<Long?>(5_000, 10_000, 20_000, 40_000, 60_000, 60_000), waits)
        assertTrue(w.lost)
        w.hurry()
        assertEquals(5_000, w.untilNext())
        w.pending(5)
        assertFalse(w.lost)
        assertEquals(5_000, w.untilNext())
        w.noAnswer()
        assertEquals(5_000, w.untilNext())
    }

    @Test
    fun `at the end of the code one last check, then it is over`() {
        val w = started(expiresIn = 12)
        time += 5_000
        w.pending(60)
        // The end comes before the next check: asked then, not after.
        assertEquals(7_000, w.untilNext())
        assertFalse(w.over)
        time += 7_000
        assertEquals(0, w.untilNext())
        assertFalse(w.over)
        w.pending(5)
        assertTrue(w.over)
    }

    @Test
    fun `back long after the end, one check says how it went`() {
        val w = started(expiresIn = 60)
        w.left()
        time += 3_600_000
        w.back()
        assertEquals(0, w.untilNext())
        assertFalse(w.over)
        w.noAnswer()
        assertTrue(w.over)
    }

    @Test
    fun `after the process died it asks at once and keeps the end`() {
        val end = started(expiresIn = 600).expiresAt
        time += 100_000
        val w = DeviceSignInWait.resumed({ time }, end)
        assertEquals(0, w.untilNext())
        assertEquals(end, w.expiresAt)
        w.pending(5)
        assertEquals(5_000, w.untilNext())
        assertFalse(w.over)
        time = end
        w.pending(5)
        assertTrue(w.over)
    }

    @Test
    fun `after a reboot, whose clock starts again, the end is at most one life of a code away`() {
        val end = started().expiresAt
        time = 5_000
        assertEquals(5_000L + 900_000, DeviceSignInWait.resumed({ time }, end).expiresAt)
    }

    @Test
    fun `odd numbers of the server are brought back to sane ones`() {
        val w = started(expiresIn = 1_000_000, interval = 0)
        assertEquals(time + 900_000, w.expiresAt)
        assertEquals(1_000, w.untilNext())
        assertEquals(60_000, started(interval = 5_000).untilNext())
        assertEquals(time + 1_000, started(expiresIn = -3).expiresAt)
    }
}
