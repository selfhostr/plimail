package io.selfhostr.plimail.feature.rooms

import io.selfhostr.plimail.feature.rooms.StuckCallDetector.Reading
import io.selfhostr.plimail.feature.rooms.StuckCallDetector.Verdict
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

/** When a call that says connected is judged to carry nothing, with a clock the test moves. */
class StuckCallDetectorTest {
    private var now = 0L
    private val d = StuckCallDetector { now }

    private fun tick(micOpen: Boolean = true, sent: Long = 0, tracks: Int = 0, received: Long = 0, eligible: Boolean = true, serverMuted: Boolean = false): Verdict {
        now += 1_000
        return d.check(Reading(eligible, micOpen, sent, tracks, received, serverMuted))
    }

    private fun verdicts(seconds: Int, f: (Int) -> Verdict) = (1..seconds).map(f)

    @Test
    fun `a microphone whose packets grow, even a silent one, is healthy`() {
        var sent = 0L
        assertEquals(true, verdicts(120) { sent += 3; tick(sent = sent) }.all { it == Verdict.None })
    }

    @Test
    fun `an open microphone that sends nothing for ten seconds is repaired`() {
        val v = verdicts(12) { tick(sent = 0) }
        // The first reading only sets the baseline; ten seconds later the verdict comes.
        assertEquals(1, v.count { it == Verdict.Repair })
        assertEquals(Verdict.Repair, v[10])
        assertEquals(1, d.attempt)
    }

    @Test
    fun `the server saying muted confirms it and shortens the wait`() {
        val v = verdicts(8) { tick(sent = 0, serverMuted = true) }
        assertEquals(Verdict.Repair, v[5])
        assertEquals(1, v.count { it == Verdict.Repair })
    }

    @Test
    fun `a closed microphone with a quiet remote side is never judged by the own packets`() {
        val v = verdicts(60) { tick(micOpen = false, sent = 0) }
        assertEquals(true, v.all { it == Verdict.None })
    }

    @Test
    fun `nothing received on remote microphones that are subscribed is a sign when the own one proves nothing`() {
        val v = verdicts(12) { tick(micOpen = false, tracks = 2, received = 100) }
        assertEquals(Verdict.Repair, v[10])
    }

    @Test
    fun `remote packets that arrive, or no remote microphone to wait for, are no sign`() {
        var received = 0L
        assertEquals(true, verdicts(60) { received += 10; tick(micOpen = false, tracks = 1, received = received) }.all { it == Verdict.None })
        assertEquals(true, verdicts(60) { tick(micOpen = false, tracks = 0) }.all { it == Verdict.None })
    }

    @Test
    fun `with the own microphone sending, a silent remote side is theirs to mend`() {
        var sent = 0L
        assertEquals(true, verdicts(60) { sent += 3; tick(sent = sent, tracks = 1, received = 0) }.all { it == Verdict.None })
    }

    @Test
    fun `nothing is judged while joining, reconnecting, in a phone call or without network, and the wait starts over`() {
        repeat(8) { tick(sent = 0) }
        // Not eligible for a long time: the eight seconds already waited do not count any more.
        assertEquals(true, verdicts(60) { tick(sent = 0, eligible = false) }.all { it == Verdict.None })
        val v = verdicts(12) { tick(sent = 0) }
        assertEquals(Verdict.Repair, v[10])
    }

    @Test
    fun `at most two repairs, then the truth once, then silence`() {
        val all = verdicts(200) { tick(sent = 0) }
        // Every window is ten seconds plus the reading that restarts it.
        assertEquals(listOf(Verdict.Repair, Verdict.Repair, Verdict.GiveUp), all.filter { it != Verdict.None })
    }

    @Test
    fun `a sign of life starts the count of repairs over`() {
        verdicts(12) { tick(sent = 0) }
        assertEquals(1, d.attempt)
        var sent = 0L
        verdicts(5) { sent += 3; tick(sent = sent) }
        assertEquals(0, d.attempt)
    }

    @Test
    fun `a rejoin by the user starts all over`() {
        verdicts(200) { tick(sent = 0) }
        d.reset()
        val v = verdicts(12) { tick(sent = 0) }
        assertEquals(Verdict.Repair, v[10])
    }
}
