package io.selfhostr.plimail.feature.chat

import androidx.lifecycle.SavedStateHandle
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension
import org.junit.jupiter.api.io.TempDir
import java.io.File
import kotlin.coroutines.EmptyCoroutineContext

/** The thread's voice notes: record, send, listen, summarize, as the view model drives them. */
@OptIn(ExperimentalCoroutinesApi::class)
class ChatVoiceViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    @TempDir
    lateinit var dir: File

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val repository = ChatRepository(mock.api<ChatApi>())
    private val messages = "GET /api/chat/conversations/$TEAM/messages"
    private val uploads = "POST /api/chat/conversations/$TEAM/attachments"
    private val send = "POST /api/chat/conversations/$TEAM/messages"
    private val players = FakeAudioPlayers()
    private val playback = VoicePlayback(players, CoroutineScope(Dispatchers.Unconfined), io = EmptyCoroutineContext)

    /** Every attachment is "downloaded" to an empty file named after the path. */
    private val media = object : ChatMedia {
        override suspend fun picture(path: String, maxPx: Int, animate: Boolean): ChatPicture? = null
        override suspend fun localPicture(uri: String, maxPx: Int): ChatPicture? = null
        override suspend fun file(path: String, name: String): File = File(dir, name).also { it.writeBytes(byteArrayOf(1)) }
    }

    @AfterEach
    fun close() {
        playback.stop()
        mock.close()
    }

    private fun vm(factory: VoiceCaptureFactory = NoVoiceCapture) = ChatThreadViewModel(
        SavedStateHandle(mapOf("id" to TEAM, "name" to "support", "kind" to "team")),
        repository, FakeFiles(), media, factory, playback,
    )

    private fun open(vararg notes: String, factory: VoiceCaptureFactory = NoVoiceCapture): ChatThreadViewModel {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("POST /api/chat/conversations/$TEAM/read", 200, """{"ok":true}""")
        routes.on(messages, 200, page(message("m8", 8, LEA, "Léa", "Bonjour", attachments = notes.toList())))
        return vm(factory).also { it.sync() }
    }

    private fun voiceReply(id: String = "v9") =
        """{"attachment":${voiceAttachment(id, "pending", null, 0, durationMs = 2_050, waveform = "[50,50]")}}"""

    @Test
    fun `a take is recorded, listened to, then uploaded with its length and waveform and sent as a message of its own`() = runTest {
        val factory = FakeCaptureFactory(dir, clock = { currentTime })
        val vm = open(factory = factory)
        vm.state.until { !it.loading }
        vm.onDraft("brouillon")
        vm.startRecording()
        assertTrue(vm.state.value.recorder is RecorderState.Recording)
        advanceTimeBy(2_050)
        vm.stopRecording()
        val take = vm.state.value.recorder as RecorderState.Recorded
        assertEquals(2_050, take.durationMs)

        // Listened to before it goes.
        vm.toggleDraftVoice()
        assertEquals(PlaybackState.DRAFT, playback.state.value.key)
        assertEquals(take.file, players.players.single().file)

        routes.on(uploads, 201, voiceReply())
        routes.on(send, 201, """{"message":${message("m10", 10, ME, "Noé", "", attachments = listOf(voiceAttachment("v9", "pending", null, 0, durationMs = 2_050)))}}""")
        vm.sendVoice()
        val s = vm.state.until { !it.voiceSending && it.recorder == RecorderState.Idle && it.messages.size == 2 }
        val up = routes.calls(uploads).single()
        assertEquals("audio/mp4", up.getHeader("Content-Type"))
        assertEquals("2050", up.getHeader("X-Voice-Duration-Ms"))
        assertEquals(take.waveform.joinToString(","), up.getHeader("X-Voice-Waveform"))
        assertEquals("note-vocale.m4a", up.getHeader("X-Filename"))
        assertEquals(8, up.body.size)
        assertEquals("""{"text":"","attachmentIds":["v9"]}""", routes.calls(send).single().body.readUtf8())
        // The draft text is untouched, the take's file is gone, the sound stopped.
        assertEquals("brouillon", s.draft)
        assertFalse(take.file.exists())
        assertNull(playback.state.value.key)
        assertEquals(2_050, s.messages.last().attachments.single().voice!!.durationMs)
    }

    @Test
    fun `a note that did not go is kept to send again, and nothing is left on the server when the message fails`() = runTest {
        val factory = FakeCaptureFactory(dir, clock = { currentTime })
        val vm = open(factory = factory)
        vm.state.until { !it.loading }
        vm.startRecording()
        advanceTimeBy(1_500)
        vm.stopRecording()

        routes.on(uploads, 500, """{"error":"boom"}""")
        vm.sendVoice()
        val failed = vm.state.until { !it.voiceSending && it.notice != null }
        assertEquals(ChatError.VoiceSend, failed.notice)
        assertTrue(failed.recorder is RecorderState.Recorded)

        // The file went up but the message did not: the orphan is deleted.
        routes.reset(uploads)
        routes.on(uploads, 201, voiceReply("v7"))
        routes.on(send, 500, """{"error":"boom"}""")
        routes.on("DELETE /api/chat/conversations/$TEAM/attachments/v7", 200, """{"ok":true}""")
        vm.sendVoice()
        routes.awaitCalls("DELETE /api/chat/conversations/$TEAM/attachments/v7")
        assertTrue(vm.state.until { !it.voiceSending }.recorder is RecorderState.Recorded)
    }

    @Test
    fun `a note whose answer was lost keeps its file, and the next tap finds it instead of sending it twice`() = runTest {
        val factory = FakeCaptureFactory(dir, clock = { currentTime })
        val vm = open(factory = factory)
        vm.state.until { !it.loading }
        vm.startRecording()
        advanceTimeBy(1_500)
        vm.stopRecording()
        val thread = "GET /api/chat/conversations/$TEAM/messages"
        routes.on(uploads, 201, voiceReply("v7"))
        routes.on(send, 0, "")
        routes.reset(thread)
        routes.on(thread, 500, """{"error":"boom"}""")
        vm.sendVoice()
        vm.state.until { !it.voiceSending && it.notice != null }
        assertTrue(routes.requests.none { it.method == "DELETE" })

        routes.reset(thread)
        routes.on(thread, 200, page(message("m90", 90, ME, "Noé", "", attachments = listOf("""{"id":"v7","filename":"note.m4a","url":"/api/x/v7"}"""))))
        vm.sendVoice()
        vm.state.until { !it.voiceSending && it.messages.any { m -> m.id == "m90" } }
        assertEquals(1, routes.calls(uploads).size)
        assertEquals(1, routes.calls(send).size)
    }

    @Test
    fun `the take can be thrown away before it goes, its file with it`() = runTest {
        val factory = FakeCaptureFactory(dir, clock = { currentTime })
        val vm = open(factory = factory)
        vm.startRecording()
        advanceTimeBy(1_500)
        vm.stopRecording()
        val file = (vm.state.value.recorder as RecorderState.Recorded).file
        vm.toggleDraftVoice()
        vm.cancelRecording()
        assertEquals(RecorderState.Idle, vm.state.value.recorder)
        assertFalse(file.exists())
        assertNull(playback.state.value.key)
        assertTrue(routes.calls(uploads).isEmpty())
    }

    @Test
    fun `a refused microphone is a message with a way on, and nothing is recorded`() = runTest {
        val factory = FakeCaptureFactory(dir)
        val vm = open(factory = factory)
        vm.recordingPermissionRefused(blocked = false)
        assertEquals(RecorderState.Problem(RecorderProblem.PermissionDenied), vm.state.value.recorder)
        vm.recordingPermissionRefused(blocked = true)
        assertEquals(RecorderState.Problem(RecorderProblem.PermissionBlocked), vm.state.value.recorder)
        vm.dismissRecorderProblem()
        assertEquals(RecorderState.Idle, vm.state.value.recorder)
        assertTrue(factory.takes.isEmpty())
    }

    @Test
    fun `recording stops what plays, and leaving the screen stops the sound and keeps a take under way`() = runTest {
        val factory = FakeCaptureFactory(dir, clock = { currentTime })
        val vm = open(voiceAttachment("v1"), factory = factory)
        val a = vm.state.until { !it.loading }.messages.single().attachments.single()
        vm.toggleVoice(a)
        assertEquals("v1", playback.state.value.key)
        vm.startRecording()
        assertNull(playback.state.value.key)
        advanceTimeBy(1_200)
        vm.leaveScreen()
        assertTrue(vm.state.value.recorder is RecorderState.Recorded)
        vm.toggleVoice(a)
        vm.leaveScreen()
        assertNull(playback.state.value.key)
        assertTrue(players.players.all { !it.playing })
    }

    @Test
    fun `one note plays at a time in the thread`() = runTest {
        val vm = open(voiceAttachment("v1"), voiceAttachment("v2"))
        val notes = vm.state.until { !it.loading }.messages.single().attachments
        vm.toggleVoice(notes[0])
        vm.toggleVoice(notes[1])
        assertEquals("v2", playback.state.value.key)
        assertEquals(1, players.players.count { it.playing })
        // A tap on the waveform seeks inside the note: a quarter of 12 s.
        vm.seekVoice(notes[1], 0.25f)
        assertEquals(3_000L, players.players.last().position)
        vm.cycleVoiceSpeed()
        assertEquals(1.5f, players.players.last().currentSpeed)
    }

    @Test
    fun `the transcription arrives with the next read of the thread`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("POST /api/chat/conversations/$TEAM/read", 200, """{"ok":true}""")
        routes.on(messages, 200, page(message("m8", 8, LEA, "Léa", "", attachments = listOf(voiceAttachment("v1", "pending", null, 0)))))
        routes.on(messages, 200, page(message("m8", 8, LEA, "Léa", "", attachments = listOf(voiceAttachment("v1", "done", "Bonjour tout le monde", 4)))))
        val vm = vm()
        vm.sync()
        val first = vm.state.until { !it.loading }
        assertEquals("pending", first.messages.single().attachments.single().voice!!.transcript!!.status)
        vm.sync()
        val second = vm.state.until { it.messages.single().attachments.single().voice!!.transcript!!.status == "done" }
        assertEquals("Bonjour tout le monde", second.messages.single().attachments.single().voice!!.transcript!!.text)
    }

    private val summary = "POST /api/chat/conversations/$TEAM/attachments/v1/summary"
    private val long = List(60) { "mot" }.joinToString(" ")

    @Test
    fun `a summary is asked once, shown at once and kept in the message`() = runTest {
        val vm = open(voiceAttachment("v1", text = long, words = 60))
        vm.state.until { !it.loading }
        routes.on(
            summary, 200,
            """{"summary":"Il passe demain.","transcript":{"status":"done","text":"$long","language":"fr","words":60,"summary":"Il passe demain."}}""",
        )
        vm.summarize("m8", "v1")
        val s = vm.state.until { it.messages.single().attachments.single().voice!!.transcript!!.summary != null }
        assertEquals("Il passe demain.", s.messages.single().attachments.single().voice!!.transcript!!.summary)
        assertTrue(s.summaries.isEmpty())
        assertEquals(1, routes.calls(summary).size)
        assertEquals("", routes.calls(summary).single().body.readUtf8())
    }

    @Test
    fun `an answer with the summary alone is enough`() = runTest {
        val vm = open(voiceAttachment("v1", text = long, words = 60))
        vm.state.until { !it.loading }
        routes.on(summary, 200, """{"summary":"Court."}""")
        vm.summarize("m8", "v1")
        val s = vm.state.until { it.messages.single().attachments.single().voice!!.transcript!!.summary == "Court." }
        assertEquals(long, s.messages.single().attachments.single().voice!!.transcript!!.text)
    }

    @Test
    fun `a summary that cannot be made says why, and can be asked again`() = runTest {
        val vm = open(voiceAttachment("v1", text = long, words = 60))
        vm.state.until { !it.loading }
        routes.on(summary, 403, """{"error":"off","code":"ai_disabled"}""")
        vm.summarize("m8", "v1")
        assertEquals(ChatError.SummaryDisabled, vm.state.until { it.summaries["v1"]?.error != null }.summaries["v1"]!!.error)
        routes.reset(summary)
        routes.on(summary, 429, """{"error":"quota","code":"ai_quota"}""")
        vm.summarize("m8", "v1")
        assertEquals(ChatError.SummaryQuota, vm.state.until { it.summaries["v1"]?.error == ChatError.SummaryQuota }.summaries["v1"]!!.error)
        routes.reset(summary)
        routes.on(summary, 502, """{"error":"x","code":"ai_provider_error"}""")
        vm.summarize("m8", "v1")
        assertEquals(ChatError.Summary, vm.state.until { it.summaries["v1"]?.error == ChatError.Summary }.summaries["v1"]!!.error)
        assertNotNull(vm.state.value.messages.single().attachments.single().voice)
        assertNull(vm.state.value.messages.single().attachments.single().voice!!.transcript!!.summary)
    }
}
