package io.selfhostr.plimail.feature.rooms

import io.selfhostr.plimail.feature.rooms.StuckCallDetector.Reading
import io.selfhostr.plimail.feature.rooms.StuckCallDetector.Verdict
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

/** When a call that says connected is judged to carry nothing: each scene of the emulator check, with a clock the test moves. */
class StuckCallDetectorTest {
    private var now = 0L
    private val d = StuckCallDetector { now }

    private fun tick(
        micOpen: Boolean = false,
        micSent: Long = 0,
        camOn: Boolean = false,
        camSent: Long = 0,
        othersOpen: Int = 0,
        received: Long = 0,
        serverMuted: Boolean = false,
        camReads: Int = 0,
        eligible: Boolean = true,
    ): Verdict {
        now += 1_000
        return d.check(Reading(eligible, micOpen, micSent, camOn, camSent, othersOpen, received, serverMuted, camReads))
    }

    private fun run(seconds: Int, f: (Int) -> Verdict) = (1..seconds).map(f)

    private fun List<Verdict>.fired() = filter { it != Verdict.None }

    @Test
    fun `frozen browser, nothing more received from someone who did speak, is never judged`() {
        var received = 0L
        // Someone spoke for a while, then their browser froze: everything received before counts for good.
        run(20) { received += 40; tick(othersOpen = 1, received = received) }
        assertEquals(emptyList<Verdict>(), run(600) { tick(othersOpen = 1, received = received) }.fired())
    }

    @Test
    fun `published but silent, a microphone that sends nothing from the start, gets one single rejoin and no notice`() {
        val first = run(30) { tick(othersOpen = 1, received = 0) }.fired()
        assertEquals(listOf(Verdict.SilentRepair), first)
        // The new connection: still silent. No second rejoin, no notice, however long.
        d.newConnection()
        assertEquals(emptyList<Verdict>(), run(600) { tick(othersOpen = 1, received = 0) }.fired())
    }

    @Test
    fun `nobody sending from the start is no sign`() {
        assertEquals(emptyList<Verdict>(), run(600) { tick(othersOpen = 0) }.fired())
    }

    @Test
    fun `all closed for minutes, nothing is ever judged`() {
        assertEquals(emptyList<Verdict>(), run(900) { tick() }.fired())
    }

    @Test
    fun `camera only, its packets stopped and the server says camera off twice, is repaired after ten seconds`() {
        val v = run(14) { tick(camOn = true, camSent = 0, camReads = 2) }
        assertEquals(Verdict.Repair, v[10])
        assertEquals(1, v.fired().size)
        // One read only is not enough, and packets that grow are healthy.
        val d2 = StuckCallDetector { now }
        now = 0
        val v2 = run(30) { now += 0; d2.check(Reading(true, false, 0, true, 0, 0, 0, false, 1)).also { now += 1_000 } }
        assertEquals(emptyList<Verdict>(), v2.fired())
        var sent = 0L
        assertEquals(emptyList<Verdict>(), run(60) { sent += 20; tick(camOn = true, camSent = sent, camReads = 5) }.fired())
    }

    @Test
    fun `a camera on and watched by nobody, alone in the room, sends nothing and is left alone`() {
        // Dynacast stops an unwatched video: no packets, and the server's list still shows the camera.
        assertEquals(emptyList<Verdict>(), run(900) { tick(camOn = true, camSent = 0, camReads = 0) }.fired())
        // And a list that disagrees only once is not twice in a row.
        assertEquals(emptyList<Verdict>(), run(60) { tick(camOn = true, camSent = 0, camReads = 1) }.fired())
    }

    @Test
    fun `an open microphone that sends nothing for ten seconds is repaired, five when the server says muted and the connection settled`() {
        val v = run(14) { tick(micOpen = true, micSent = 0) }
        assertEquals(Verdict.Repair, v[10])
        assertEquals(1, v.fired().size)
        val d2 = StuckCallDetector { now }
        now = 0
        d2.newConnection()
        now = 20_000
        val out = (1..8).map { now += 1_000; d2.check(Reading(true, true, 0, false, 0, 0, 0, true, 0)) }
        assertEquals(Verdict.Repair, out[5])
    }

    @Test
    fun `the short wait does not apply during the first fifteen seconds of a connection, the server's list is late`() {
        d.newConnection()
        // The list still says muted for the first seconds of the new connection, and the microphone is slow to start sending.
        val early = run(8) { tick(micOpen = true, micSent = 0, serverMuted = true) }
        assertEquals(emptyList<Verdict>(), early.fired())
        var sent = 0L
        assertEquals(emptyList<Verdict>(), run(60) { sent += 3; tick(micOpen = true, micSent = sent, serverMuted = true) }.fired())
    }

    @Test
    fun `one good repair followed by quiet is not repaired again`() {
        assertEquals(1, run(14) { tick(micOpen = true, micSent = 0) }.count { it == Verdict.Repair })
        // The new connection: counters from zero, the microphone sends (a silent one still does), then nobody speaks.
        d.newConnection()
        var sent = 0L
        val after = run(600) { sent += 3; tick(micOpen = true, micSent = sent, othersOpen = 1, received = 0) }
        assertEquals(emptyList<Verdict>(), after.fired())
    }

    @Test
    fun `counters that restart from zero on a new connection are not a stop`() {
        var sent = 5_000L
        run(5) { sent += 3; tick(micOpen = true, micSent = sent) }
        d.newConnection()
        sent = 0
        assertEquals(emptyList<Verdict>(), run(60) { sent += 3; tick(micOpen = true, micSent = sent) }.fired())
    }

    @Test
    fun `nothing is judged while joining, reconnecting, in a phone call or without network, and the wait starts over`() {
        run(8) { tick(micOpen = true, micSent = 0) }
        assertEquals(emptyList<Verdict>(), run(60) { tick(micOpen = true, micSent = 0, eligible = false) }.fired())
        assertEquals(Verdict.Repair, run(14) { tick(micOpen = true, micSent = 0) }[10])
    }

    @Test
    fun `at most two repairs by our own sending, then the truth once, then silence`() {
        val all = run(200) { tick(micOpen = true, micSent = 0) }
        assertEquals(listOf(Verdict.Repair, Verdict.Repair, Verdict.GiveUp), all.fired())
    }

    @Test
    fun `the notice is kept while the phone only receives, and goes when our packets grow again`() {
        run(200) { tick(micOpen = true, micSent = 0) }
        var received = 0L
        // Others are heard all the time: this does not remove it.
        assertEquals(emptyList<Verdict>(), run(120) { received += 50; tick(micOpen = true, micSent = 0, othersOpen = 1, received = received) }.fired())
        tick(micOpen = true, micSent = 0, othersOpen = 1, received = received + 1)
        val back = tick(micOpen = true, micSent = 10, othersOpen = 1, received = received + 2)
        assertEquals(Verdict.Clear, back)
    }

    @Test
    fun `the notice goes when the user closes what we were failing to send`() {
        run(200) { tick(micOpen = true, micSent = 0) }
        assertEquals(Verdict.Clear, tick(micOpen = false))
        assertEquals(emptyList<Verdict>(), run(60) { tick() }.fired())
    }

    @Test
    fun `a rejoin by hand, or leaving, starts all over`() {
        run(200) { tick(micOpen = true, micSent = 0) }
        d.reset()
        assertEquals(Verdict.Repair, run(14) { tick(micOpen = true, micSent = 0) }[10])
    }

    @Test
    fun `after the notice, closing the microphone and opening it again still stuck is repaired anew, then the notice again`() {
        assertEquals(listOf(Verdict.Repair, Verdict.Repair, Verdict.GiveUp), run(200) { tick(micOpen = true, micSent = 0) }.fired())
        assertEquals(Verdict.Clear, tick(micOpen = false))
        assertEquals(emptyList<Verdict>(), run(30) { tick() }.fired())
        // Opened anew and still stuck: the count started again from zero.
        assertEquals(listOf(Verdict.Repair, Verdict.Repair, Verdict.GiveUp), run(200) { tick(micOpen = true, micSent = 0) }.fired())
    }

    @Test
    fun `a camera opened anew after the notice starts the count again`() {
        assertEquals(listOf(Verdict.Repair, Verdict.Repair, Verdict.GiveUp), run(200) { tick(micOpen = true, micSent = 0) }.fired())
        // The microphone stays open and stuck; the user turns a camera on: all starts again, nothing is skipped.
        val v = run(14) { tick(micOpen = true, micSent = 0, camOn = true, camSent = 0) }.fired()
        assertEquals(listOf(Verdict.Repair), v)
    }

    @Test
    fun `reads of the server's list thirty milliseconds apart count once`() {
        val c = CameraReads()
        c.reset(1_000)
        c.record(2_000, true)
        c.record(2_030, true)
        assertEquals(1, c.count)
        c.record(5_000, true)
        assertEquals(2, c.count)
        // A read that shows the camera starts the count again, and a read begun before the camera was turned on is ignored.
        c.record(9_000, false)
        assertEquals(0, c.count)
        c.reset(20_000)
        c.record(19_000, true)
        assertEquals(0, c.count)
    }

    @Test
    fun `an unwatched camera makes at most one pair of reads every thirty seconds`() {
        val c = CameraReads()
        c.reset(0)
        var polls = 0
        for (t in 1..600) {
            val at = t * 1_000L
            if (c.pollDue(at)) {
                polls++
                // The pair: the server still shows the camera, so the count goes back to zero.
                c.record(at, false)
                c.record(at + 4_000, false)
            }
        }
        assertEquals(20, polls)
        // Once the pair said "no camera" the app asks no more.
        val d2 = CameraReads()
        d2.reset(0)
        d2.record(1_000, true)
        d2.record(5_000, true)
        assertEquals(false, d2.pollDue(100_000))
    }

    @Test
    fun `a microphone that sends does not start the count of a stuck camera again, the notice comes and stays`() {
        var sent = 0L
        val all = run(300) { sent += 3; tick(micOpen = true, micSent = sent, camOn = true, camSent = 0, camReads = 2) }
        assertEquals(listOf(Verdict.Repair, Verdict.Repair, Verdict.GiveUp), all.fired())
        // It goes with the camera's own packets.
        tick(micOpen = true, micSent = ++sent, camOn = true, camSent = 0, camReads = 2)
        assertEquals(Verdict.Clear, tick(micOpen = true, micSent = ++sent, camOn = true, camSent = 9, camReads = 0))
    }

    @Test
    fun `a camera that sends does not take the notice about the microphone away`() {
        var sent = 0L
        val all = run(300) { sent += 30; tick(micOpen = true, micSent = 0, camOn = true, camSent = sent) }
        assertEquals(listOf(Verdict.Repair, Verdict.Repair, Verdict.GiveUp), all.fired())
    }

    @Test
    fun `a reading that cannot tell is not a microphone the user closed`() {
        assertEquals(listOf(Verdict.Repair, Verdict.Repair, Verdict.GiveUp), run(200) { tick(micOpen = true, micSent = 0) }.fired())
        assertEquals(emptyList<Verdict>(), run(5) { tick(micOpen = false, eligible = false) }.fired())
        assertEquals(emptyList<Verdict>(), run(200) { tick(micOpen = true, micSent = 0) }.fired())
    }

    @Test
    fun `the silent rejoin never happens while the phone shares its screen`() {
        val v = run(60) { now += 1_000; d.check(Reading(true, false, 0, false, 0, 1, 0, false, 0, sharing = true)) }
        assertEquals(emptyList<Verdict>(), v.fired())
    }

    @Test
    fun `no list is asked for once the notice is there`() {
        run(300) { tick(camOn = true, camSent = 0, camReads = 2) }
        run(30) { tick(camOn = true, camSent = 0, camReads = 0) }
        assertEquals(false, d.cameraQuiet())
    }

    @Test
    fun `a read that failed breaks the row, and one begun with the camera does not count`() {
        val c = CameraReads()
        c.reset(1_000)
        c.record(1_000, true)
        assertEquals(0, c.count)
        c.record(2_000, true)
        c.forget()
        c.record(6_000, true)
        assertEquals(1, c.count)
    }

    @Test
    fun `the second read of a pair comes three seconds after the first, and only when that one said no camera`() {
        val c = CameraReads()
        c.reset(0)
        assertEquals(true, c.pollDue(11_000))
        assertEquals(false, c.pollDue(14_000))
        c.record(11_000, true)
        assertEquals(false, c.pollDue(13_000))
        assertEquals(true, c.pollDue(14_000))
        // Asked, not answered yet: not again the next second.
        assertEquals(false, c.pollDue(15_000))
    }
}
