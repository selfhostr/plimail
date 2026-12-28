package io.selfhostr.plimail.feature.chat

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File

/** One note plays at a time, at the speed the user chose. */
@OptIn(ExperimentalCoroutinesApi::class)
class VoicePlaybackTest {
    private val players = FakeAudioPlayers()
    private val file = File("note.m4a")

    private fun TestScope.playback() = VoicePlayback(players, backgroundScope, io = kotlin.coroutines.EmptyCoroutineContext)

    @Test
    fun `a tap plays, a second pauses, a third resumes`() = runTest {
        val p = playback()
        p.toggle("a") { file }
        runCurrent()
        assertEquals("a", p.state.value.key)
        assertEquals(PlayPhase.Playing, p.state.value.phase)
        assertTrue(players.players.single().playing)
        p.toggle("a") { file }
        assertEquals(PlayPhase.Paused, p.state.value.phase)
        assertFalse(players.players.single().playing)
        p.toggle("a") { file }
        assertEquals(PlayPhase.Playing, p.state.value.phase)
        assertTrue(players.players.single().playing)
        assertEquals(1, players.players.size)
    }

    @Test
    fun `starting another note stops the first, there is never more than one playing`() = runTest {
        val p = playback()
        p.toggle("a") { file }
        runCurrent()
        p.toggle("b") { file }
        runCurrent()
        assertEquals(2, players.players.size)
        assertTrue(players.players[0].released)
        assertFalse(players.players[0].playing)
        assertTrue(players.players[1].playing)
        assertEquals("b", p.state.value.key)
        // The first one reads as idle, at the start.
        assertEquals(PlayPhase.Idle, p.state.value.phaseOf("a"))
        assertEquals(0L, p.state.value.positionOf("a"))
        assertEquals(PlayPhase.Playing, p.state.value.phaseOf("b"))
        assertEquals(1, players.players.count { it.playing })
    }

    @Test
    fun `the draft before sending is a note like the others`() = runTest {
        val p = playback()
        p.toggle(PlaybackState.DRAFT) { file }
        runCurrent()
        p.toggle("a") { file }
        runCurrent()
        assertTrue(players.players[0].released)
        assertEquals(1, players.players.count { it.playing })
    }

    @Test
    fun `the speed goes 1, 1,5, 2 and applies to the note that plays and to the next`() = runTest {
        val p = playback()
        p.toggle("a") { file }
        runCurrent()
        assertEquals(1f, players.players[0].currentSpeed)
        p.cycleSpeed()
        assertEquals(1.5f, p.state.value.speed)
        assertEquals(1.5f, players.players[0].currentSpeed)
        p.cycleSpeed()
        assertEquals(2f, players.players[0].currentSpeed)
        p.toggle("b") { file }
        runCurrent()
        assertEquals(2f, players.players[1].currentSpeed)
        p.cycleSpeed()
        assertEquals(1f, p.state.value.speed)
        assertEquals(1f, players.players[1].currentSpeed)
    }

    @Test
    fun `the position follows the player while it plays and stops while paused`() = runTest {
        val p = playback()
        p.toggle("a") { file }
        runCurrent()
        players.players[0].position = 2_300
        advanceTimeBy(150)
        assertEquals(2_300L, p.state.value.positionOf("a"))
        p.toggle("a") { file }
        players.players[0].position = 9_999
        advanceTimeBy(500)
        assertEquals(2_300L, p.state.value.positionOf("a"))
    }

    @Test
    fun `a seek moves a note that plays, and starts one that does not at that place`() = runTest {
        val p = playback()
        p.toggle("a") { file }
        runCurrent()
        p.seek("a", 4_000) { file }
        assertEquals(4_000L, players.players[0].position)
        assertEquals(4_000L, p.state.value.positionOf("a"))
        p.seek("b", 7_000) { file }
        runCurrent()
        assertEquals(7_000L, players.players[1].position)
        assertEquals("b", p.state.value.key)
        assertTrue(players.players[1].playing)
        assertTrue(players.players[0].released)
    }

    @Test
    fun `a seek while the player prepares waits for it, then the note starts there`() = runTest {
        val p = playback()
        players.onCreate = { player -> player.whilePreparing = { p.seek("a", 5_000) { file } } }
        p.toggle("a") { file }
        runCurrent()
        assertEquals(1, players.players.size)
        assertFalse(players.players.single().seekedBeforePrepared)
        assertEquals(5_000L, players.players.single().position)
        assertTrue(players.players.single().playing)
    }

    @Test
    fun `a note played to its end is idle again and plays from the start`() = runTest {
        val p = playback()
        p.toggle("a") { file }
        runCurrent()
        players.players[0].done()
        assertNull(p.state.value.key)
        assertEquals(PlayPhase.Idle, p.state.value.phaseOf("a"))
        p.toggle("a") { file }
        runCurrent()
        assertEquals(2, players.players.size)
        assertTrue(players.players[1].playing)
    }

    @Test
    fun `stop silences everything, leaving the screen included`() = runTest {
        val p = playback()
        p.toggle("a") { file }
        runCurrent()
        p.stop()
        assertTrue(players.players[0].released)
        assertNull(p.state.value.key)
        assertEquals(PlayPhase.Idle, p.state.value.phase)
        // The speed is the user's: it stays.
        p.cycleSpeed()
        p.stop()
        assertEquals(1.5f, p.state.value.speed)
    }

    @Test
    fun `a note that cannot be fetched or read fails, and a new tap tries again`() = runTest {
        val p = playback()
        var tries = 0
        p.toggle("a") { tries++; throw java.io.IOException("offline") }
        runCurrent()
        assertEquals(PlayPhase.Failed, p.state.value.phaseOf("a"))
        p.toggle("a") { tries++; file }
        runCurrent()
        assertEquals(2, tries)
        assertEquals(PlayPhase.Playing, p.state.value.phaseOf("a"))
        players.players.last().error()
        assertEquals(PlayPhase.Failed, p.state.value.phaseOf("a"))
        assertTrue(players.players.last().released)
    }

    @Test
    fun `a late answer of a note replaced meanwhile does not play`() = runTest {
        val p = playback()
        val gate = kotlinx.coroutines.CompletableDeferred<File>()
        p.toggle("slow") { gate.await() }
        runCurrent()
        assertEquals(PlayPhase.Loading, p.state.value.phase)
        p.toggle("fast") { file }
        runCurrent()
        gate.complete(file)
        runCurrent()
        assertEquals("fast", p.state.value.key)
        assertEquals(1, players.players.size)
        assertEquals(1, players.players.count { it.playing })
    }
}
