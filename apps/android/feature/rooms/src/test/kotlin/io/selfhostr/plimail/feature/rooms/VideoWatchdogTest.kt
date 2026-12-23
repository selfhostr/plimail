package io.selfhostr.plimail.feature.rooms

import io.selfhostr.plimail.feature.rooms.VideoWatchdog.Action
import io.selfhostr.plimail.feature.rooms.VideoWatchdog.Sample
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

/** When a remote picture counts as frozen by the media stack, with a clock the test moves. */
class VideoWatchdogTest {
    private var now = 0L
    private val dog = VideoWatchdog { now }
    private val key = "u2/CAMERA"

    /** One reading each second for [seconds], frames fixed and packets growing by [perSecond]. */
    private fun run(seconds: Int, frames: Long, packets: () -> Long, watched: Boolean = true): List<Action> =
        (1..seconds).map {
            now += 1_000
            dog.check(key, Sample(watched, frames, packets()))
        }

    @Test
    fun `a picture that gets frames is left alone`() {
        var frames = 0L
        var packets = 0L
        repeat(30) {
            now += 1_000
            frames += 30
            packets += 100
            assertEquals(Action.None, dog.check(key, Sample(true, frames, packets)))
        }
    }

    @Test
    fun `packets arrive and no frame is shown for the stall time, it is subscribed again`() {
        var packets = 0L
        val out = run(5, 10, { packets += 50; packets })
        assertEquals(listOf(Action.None, Action.None, Action.None, Action.Resubscribe(1), Action.None), out.take(5).let { listOf(it[0], it[1], it[2], it[3], it[4]) })
    }

    @Test
    fun `nothing from the network is a bad network, not acted on, however long`() {
        val out = run(60, 10, { 100 })
        assertEquals(true, out.all { it == Action.None })
    }

    @Test
    fun `a still shared screen that sends a few packets is not acted on`() {
        var packets = 0L
        // A packet every second or so: well under the threshold over the stall time.
        val out = run(60, 10, { packets += 2; packets })
        assertEquals(true, out.all { it == Action.None })
    }

    @Test
    fun `a track that adaptive stream paused is not acted on and the wait starts over when it is watched again`() {
        var packets = 0L
        // Paused: not watched for a long time, packets stop.
        val paused = run(20, 10, { packets }, watched = false)
        assertEquals(true, paused.all { it == Action.None })
        // Watched again: the wait starts from this reading, no act before the stall time.
        val back = run(3, 10, { packets += 50; packets })
        assertEquals(true, back.all { it == Action.None })
    }

    @Test
    fun `at most three tries in a row, with waits that grow, and none after that until a frame comes`() {
        var packets = 0L
        val times = mutableListOf<Long>()
        repeat(120) {
            now += 1_000
            packets += 50
            if (dog.check(key, Sample(true, 10, packets)) is Action.Resubscribe) times += now
        }
        assertEquals(3, times.size)
        // First after the stall time, then after 3 s plus the wait of the first try, and so on.
        assertEquals(true, times[1] - times[0] >= 6_000)
        assertEquals(true, times[2] - times[1] >= 9_000)
        // A frame comes: the count starts over.
        now += 1_000
        assertEquals(Action.None, dog.check(key, Sample(true, 11, packets)))
        val again = run(5, 11, { packets += 50; packets })
        assertEquals(1, again.count { it is Action.Resubscribe })
    }

    @Test
    fun `a picture not on screen or muted by its sender is never acted on`() {
        var packets = 0L
        val out = run(30, 0, { packets += 50; packets }, watched = false)
        assertEquals(true, out.all { it == Action.None })
    }

    @Test
    fun `a new track whose counters restart low is judged on its own packets`() {
        var packets = 10_000L
        run(2, 10, { packets += 50; packets })
        // Subscribed again: the counters start from zero; fewer than the threshold arrive in the next window.
        packets = 0
        val out = run(4, 10, { packets += 2; packets })
        assertEquals(true, out.all { it == Action.None })
    }

    @Test
    fun `each picture has its own state and a gone one is forgotten`() {
        now += 1_000
        dog.check("a", Sample(true, 1, 0))
        dog.check("b", Sample(true, 1, 0))
        dog.retain(setOf("a"))
        now += 4_000
        // "b" starts again as a first reading: nothing, even with packets.
        assertEquals(Action.None, dog.check("b", Sample(true, 1, 1_000)))
    }
}
