package io.selfhostr.plimail.feature.chat

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File

/** The recorder's state machine: Idle, Recording, Recorded, Problem, with its limits, cancel and refused permission. */
@OptIn(ExperimentalCoroutinesApi::class)
class VoiceRecorderTest {
    @TempDir
    lateinit var dir: File

    private fun TestScope.recorder(factory: FakeCaptureFactory) = VoiceRecorder(factory, backgroundScope, clock = { currentTime })

    @Test
    fun `a take goes Idle, Recording, Recorded with its length and its waveform`() = runTest {
        val factory = FakeCaptureFactory(dir)
        val r = recorder(factory)
        assertEquals(RecorderState.Idle, r.state.value)
        r.start()
        assertTrue(r.state.value is RecorderState.Recording)
        assertTrue(factory.takes.single().started)
        advanceTimeBy(2_050)
        val live = r.state.value as RecorderState.Recording
        assertEquals(2_000, live.elapsedMs)
        // 16384 of 32767: half the scale.
        assertEquals(50, live.level)
        r.stop()
        val done = r.state.value as RecorderState.Recorded
        assertEquals(2_050, done.durationMs)
        assertEquals(20, done.waveform.size)
        assertTrue(done.waveform.all { it in 4..100 })
        assertEquals(null, done.limit)
        assertTrue(done.file.exists())
        assertTrue(factory.takes.single().stopped)
    }

    @Test
    fun `a second start while a take runs or waits is ignored`() = runTest {
        val factory = FakeCaptureFactory(dir)
        val r = recorder(factory)
        r.start()
        r.start()
        assertEquals(1, factory.takes.size)
        advanceTimeBy(1_500)
        r.stop()
        r.start()
        assertEquals(1, factory.takes.size)
        assertTrue(r.state.value is RecorderState.Recorded)
    }

    @Test
    fun `at five minutes it stops by itself and says which limit`() = runTest {
        val factory = FakeCaptureFactory(dir)
        val r = recorder(factory)
        r.start()
        advanceTimeBy(VOICE_MAX_MS - 200)
        assertTrue(r.state.value is RecorderState.Recording)
        advanceTimeBy(300)
        val done = r.state.value as RecorderState.Recorded
        assertEquals(VoiceLimit.Duration, done.limit)
        assertEquals(VOICE_MAX_MS, done.durationMs)
        // The cap is the whole waveform, 64 bars at most, for 3000 samples.
        assertEquals(VOICE_BARS, done.waveform.size)
        assertTrue(factory.takes.single().stopped)
    }

    @Test
    fun `at the size limit it stops by itself, well before 8 MiB is passed`() = runTest {
        val factory = FakeCaptureFactory(dir)
        val r = recorder(factory)
        r.start()
        advanceTimeBy(5_000)
        factory.takes.single().bytes = VOICE_MAX_BYTES - 1024
        advanceTimeBy(150)
        val done = r.state.value as RecorderState.Recorded
        assertEquals(VoiceLimit.Size, done.limit)
        assertTrue(done.durationMs in 5_000..5_300)
    }

    @Test
    fun `the recorder's own limit callback ends the take too`() = runTest {
        val factory = FakeCaptureFactory(dir)
        val r = recorder(factory)
        r.start()
        advanceTimeBy(3_000)
        factory.takes.single().onLimit(VoiceLimit.Size)
        advanceTimeBy(1)
        assertTrue(r.state.value is RecorderState.Recorded)
    }

    @Test
    fun `cancel drops the take and deletes its file, also once recorded`() = runTest {
        val factory = FakeCaptureFactory(dir)
        val r = recorder(factory)
        r.start()
        advanceTimeBy(1_000)
        val first = factory.takes.single()
        r.cancel()
        assertEquals(RecorderState.Idle, r.state.value)
        assertTrue(first.discarded)
        assertFalse(first.file.exists())
        // No more ticks after a cancel.
        advanceTimeBy(10_000)
        assertEquals(RecorderState.Idle, r.state.value)

        r.start()
        advanceTimeBy(1_500)
        r.stop()
        val file = (r.state.value as RecorderState.Recorded).file
        assertTrue(file.exists())
        r.cancel()
        assertEquals(RecorderState.Idle, r.state.value)
        assertFalse(file.exists())
    }

    @Test
    fun `a slip of the finger is no note`() = runTest {
        val factory = FakeCaptureFactory(dir)
        val r = recorder(factory)
        r.start()
        advanceTimeBy(300)
        r.stop()
        assertEquals(RecorderState.Problem(RecorderProblem.TooShort), r.state.value)
        assertTrue(factory.takes.single().discarded)
        r.dismissProblem()
        assertEquals(RecorderState.Idle, r.state.value)
    }

    @Test
    fun `a recorder that wrote nothing is a problem, not a note`() = runTest {
        val factory = FakeCaptureFactory(dir, stopOk = false)
        val r = recorder(factory)
        r.start()
        advanceTimeBy(2_000)
        r.stop()
        assertEquals(RecorderState.Problem(RecorderProblem.Unavailable), r.state.value)
        assertFalse(factory.takes.single().file.exists())
    }

    @Test
    fun `a microphone that will not open is a problem`() = runTest {
        val factory = FakeCaptureFactory(dir, failStart = true)
        val r = recorder(factory)
        r.start()
        assertEquals(RecorderState.Problem(RecorderProblem.Unavailable), r.state.value)
        // Another try is allowed from a problem.
        factory.failStart = false
        r.start()
        assertTrue(r.state.value is RecorderState.Recording)
    }

    @Test
    fun `a refused permission says whether it can be asked again`() = runTest {
        val factory = FakeCaptureFactory(dir)
        val r = recorder(factory)
        r.permissionRefused(blocked = false)
        assertEquals(RecorderState.Problem(RecorderProblem.PermissionDenied), r.state.value)
        assertTrue(factory.takes.isEmpty())
        r.permissionRefused(blocked = true)
        assertEquals(RecorderState.Problem(RecorderProblem.PermissionBlocked), r.state.value)
        r.dismissProblem()
        assertEquals(RecorderState.Idle, r.state.value)
    }

    @Test
    fun `releasing a sent take leaves its file for the upload and goes back to idle`() = runTest {
        val factory = FakeCaptureFactory(dir)
        val r = recorder(factory)
        r.start()
        advanceTimeBy(1_000)
        r.stop()
        val file = (r.state.value as RecorderState.Recorded).file
        r.release()
        assertEquals(RecorderState.Idle, r.state.value)
        assertTrue(file.exists())
    }
}
