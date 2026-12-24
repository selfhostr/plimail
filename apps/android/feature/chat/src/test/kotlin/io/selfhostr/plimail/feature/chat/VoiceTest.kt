package io.selfhostr.plimail.feature.chat

import io.selfhostr.plimail.core.network.PlimailHttp
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** What the phone computes for voice notes, and how it reads them (specs/api/chat-voice.md). */
class VoiceTest {
    private val json = PlimailHttp.json

    // --- Waveform ---

    @Test
    fun `the waveform is scaled to the loudest slice and silence stays low`() {
        val levels = List(640) { if (it < 320) 0.1f else 0.5f }
        val peaks = peaksOf(levels, 64)
        assertEquals(64, peaks.size)
        assertEquals(100, peaks.max())
        // 0.1 against 0.5.
        assertEquals(20, peaks.first())
        assertTrue(peaks.all { it in 4..100 })
        assertEquals(List(64) { 4 }, peaksOf(List(640) { 0f }, 64))
        assertEquals(List(8) { 4 }, peaksOf(emptyList(), 8))
    }

    @Test
    fun `a short note has as many bars as samples, never more than 64`() {
        assertEquals(5, peaksOf(listOf(0.1f, 0.2f, 0.4f, 0.2f, 0.1f)).size)
        assertEquals(64, peaksOf(List(3000) { 0.3f }).size)
        // One bar of 1..64 is what the server accepts.
        assertEquals(1, peaksOf(listOf(0.5f)).size)
        assertEquals(listOf(100), peaksOf(listOf(0.5f)))
    }

    @Test
    fun `every sample counts, also when the slices are not even`() {
        // 100 samples in 64 bars: the loud one at the end must not be dropped.
        val levels = List(100) { if (it == 99) 1f else 0.01f }
        val peaks = peaksOf(levels)
        assertEquals(100, peaks.last())
        assertEquals(64, peaks.size)
    }

    @Test
    fun `the header carries the bars comma separated, clamped to 0 to 100 and to 64`() {
        assertEquals("10,40,80,40,10", waveformHeader(listOf(10, 40, 80, 40, 10)))
        assertEquals("0,100,100", waveformHeader(listOf(-5, 100, 250)))
        assertEquals(64, waveformHeader(List(100) { 50 }).split(',').size)
        // A server refuses an empty waveform: one low bar goes instead.
        assertEquals("4", waveformHeader(emptyList()))
    }

    @Test
    fun `lengths read m ss, rounded to the second`() {
        assertEquals(listOf("0:00", "0:01", "0:01", "0:12", "1:05", "5:00"), listOf(0L, 999, 1000, 12_400, 65_000, 300_000).map(::voiceClock))
        assertEquals("0:00", voiceClock(-10))
    }

    // --- Speeds ---

    @Test
    fun `the speed goes 1x, 1,5x, 2x and round again`() {
        assertEquals(listOf(1.5f, 2f, 1f), listOf(1f, 1.5f, 2f).map(::nextSpeed))
        assertEquals(listOf("1×", "1,5×", "2×"), VOICE_SPEEDS.map(::speedLabel))
    }

    // --- Transcription ---

    @Test
    fun `the summary is offered from 40 words`() {
        assertFalse(canSummarize(39))
        assertTrue(canSummarize(40))
        fun view(words: Int, summary: String? = null) =
            ChatVoiceTranscript("done", "texte", "fr", words, summary).view() as TranscriptView.Text
        assertFalse(view(39).canSummarize)
        assertTrue(view(40).canSummarize)
        // Once summarised, the action gives way to the summary.
        assertFalse(view(120, "Il passe demain.").canSummarize)
        assertEquals("Il passe demain.", view(120, "Il passe demain.").summary)
        // A blank summary is none.
        assertNull(view(120, "  ").summary)
    }

    @Test
    fun `a server that does not count words is counted here`() {
        val long = List(45) { "mot" }.joinToString(" ")
        assertTrue((ChatVoiceTranscript("done", long, null, 0, null).view() as TranscriptView.Text).canSummarize)
        assertFalse((ChatVoiceTranscript("done", "trois petits mots", null, 0, null).view() as TranscriptView.Text).canSummarize)
        assertEquals(0, countWords("   "))
        assertEquals(3, countWords("un  deux\ntrois"))
    }

    @Test
    fun `each status says what it is, an unknown one says nothing`() {
        assertEquals(TranscriptView.Pending, ChatVoiceTranscript("pending").view())
        assertEquals(TranscriptView.Missing(failed = true), ChatVoiceTranscript("failed").view())
        assertEquals(TranscriptView.Missing(failed = false), ChatVoiceTranscript("unavailable").view())
        assertEquals(TranscriptView.Silent, ChatVoiceTranscript("done", "", "fr", 0, null).view())
        assertEquals(TranscriptView.Silent, ChatVoiceTranscript("done", null).view())
        assertEquals(TranscriptView.Hidden, ChatVoiceTranscript("translated").view())
        assertEquals(3, TranscriptView.FOLD_LINES)
    }

    @Test
    fun `a note without any transcript is played and nothing waits for one`() {
        // A server that gives none (transcription switched off, an older one), or gives null: no error, no « en cours ».
        assertEquals(TranscriptView.Hidden, (null as ChatVoiceTranscript?).view())
        val absent = PlimailHttp.json.decodeFromString<ChatVoice>("""{"durationMs":4000,"waveform":[5,40]}""")
        assertNull(absent.transcript)
        assertEquals(TranscriptView.Hidden, absent.transcript.view())
        val explicit = PlimailHttp.json.decodeFromString<ChatVoice>("""{"durationMs":4000,"waveform":[5,40],"transcript":null}""")
        assertNull(explicit.transcript)
    }

    @Test
    fun `a transcript put in a message touches that note only`() {
        val message = json.decodeFromString<ChatMessage>(
            message("m1", 1, LEA, "Léa", "", attachments = listOf(voiceAttachment("v1", "pending", null, 0), attachment("a2", "x.png"))),
        )
        val done = ChatVoiceTranscript("done", "Bonjour", "fr", 1, "Court.")
        val changed = message.withTranscript("v1", done)
        assertEquals(done, changed.attachments[0].voice!!.transcript)
        assertEquals(12_000, changed.attachments[0].voice!!.durationMs)
        assertEquals(message.attachments[1], changed.attachments[1])
        // A file that is not a note stays what it is.
        assertNull(message.withTranscript("a2", done).attachments[1].voice)
    }

    // --- Reading the server's answers ---

    @Test
    fun `a voice note is read with its length, its bars and its transcription`() {
        val a = json.decodeFromString<ChatAttachment>(voiceAttachment("v1", summary = "Il passe demain.", words = 52))
        val voice = a.voice!!
        assertEquals(12_000, voice.durationMs)
        assertEquals(listOf(10, 40, 80, 40, 10), voice.waveform)
        assertEquals("done", voice.transcript!!.status)
        assertEquals("fr", voice.transcript!!.language)
        assertEquals(52, voice.transcript!!.words)
        assertEquals("Il passe demain.", voice.transcript!!.summary)
        assertFalse(a.inline)
    }

    @Test
    fun `a server without voice notes gives plain files, and a null voice is none`() {
        val old = json.decodeFromString<ChatAttachment>(attachment("a1", "lac.jpg"))
        assertNull(old.voice)
        val explicit = json.decodeFromString<ChatAttachment>(
            """{"id":"a1","filename":"x.pdf","contentType":"application/pdf","size":1,"inline":false,"url":"/u","voice":null}""",
        )
        assertNull(explicit.voice)
        // The whole page of an older server reads as before.
        val page = json.decodeFromString<MessagesPage>(page(message("m1", 1, LEA, "Léa", "Salut", attachments = listOf(attachment("a1", "x.png")))))
        assertNull(page.messages.single().attachments.single().voice)
    }

    @Test
    fun `fields and statuses a later server adds break nothing`() {
        val a = json.decodeFromString<ChatAttachment>(
            """{"id":"v9","filename":"n.m4a","contentType":"audio/mp4","size":9,"inline":false,"url":"/u","extra":1,
               "voice":{"durationMs":3000,"waveform":[1,2],"speakers":2,
               "transcript":{"status":"diarized","text":"a","language":null,"words":1,"summary":null,"translation":"b"}}}""",
        )
        assertEquals("diarized", a.voice!!.transcript!!.status)
        assertEquals(TranscriptView.Hidden, a.voice!!.transcript.view())
        // A voice with nothing in it still reads: the player shows a flat waveform.
        val bare = json.decodeFromString<ChatAttachment>("""{"id":"v","filename":"n","url":"/u","voice":{}}""")
        assertEquals(emptyList<Int>(), bare.voice!!.waveform)
        assertEquals("pending", bare.voice!!.transcript!!.status)
    }

    @Test
    fun `the answer to a summary carries the summary and the transcript`() {
        val full = json.decodeFromString<VoiceSummaryResponse>(
            """{"summary":"Court.","transcript":{"status":"done","text":"long","language":"fr","words":60,"summary":"Court."}}""",
        )
        assertEquals("Court.", full.summary)
        assertEquals("Court.", full.transcript!!.summary)
        assertNull(json.decodeFromString<VoiceSummaryResponse>("""{"summary":"Court."}""").transcript)
    }

    @Test
    fun `the errors of a note and of a summary are told apart`() {
        fun api(status: Int, code: String) = io.selfhostr.plimail.core.network.ApiException(status, io.selfhostr.plimail.core.network.ErrorPayload(error = code, code = code))
        assertEquals(ChatError.VoiceSend, api(415, "chat_voice_type").toChatError(ChatError.Send))
        assertEquals(ChatError.VoiceSend, api(400, "chat_voice_invalid").toChatError(ChatError.Send))
        assertEquals(ChatError.TooLarge, api(413, "chat_voice_too_large").toChatError(ChatError.Send))
        assertEquals(ChatError.SummaryDisabled, api(403, "ai_disabled").toChatError(ChatError.Summary))
        assertEquals(ChatError.SummaryDisabled, api(409, "ai_not_configured").toChatError(ChatError.Summary))
        assertEquals(ChatError.SummaryQuota, api(429, "ai_quota").toChatError(ChatError.Summary))
        assertEquals(ChatError.Summary, api(502, "ai_provider_error").toChatError(ChatError.Summary))
        assertEquals(ChatError.Gone, api(404, "chat_not_found").toChatError(ChatError.Summary))
    }
}
