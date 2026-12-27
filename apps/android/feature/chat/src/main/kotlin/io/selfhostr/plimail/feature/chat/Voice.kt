package io.selfhostr.plimail.feature.chat

import io.selfhostr.plimail.core.ui.decimalMark
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

// What the recorder and the player compute on the phone (specs/api/chat-voice.md), the same rules as the web's `voice.ts`.

/** Longest note, in milliseconds (5 minutes). */
internal const val VOICE_MAX_MS = 300_000L

/** Largest note file, in bytes (8 MiB). */
internal const val VOICE_MAX_BYTES = 8L * 1024 * 1024

/** Most points of a waveform. */
internal const val VOICE_BARS = 64

/** A transcription of at least this many words is long enough to be summarised. */
internal const val VOICE_SUMMARY_MIN_WORDS = 40

/** Under this a recording is a slip of the finger, not a note. */
internal const val VOICE_MIN_MS = 700L

/** The value of a waveform bar for silence, and of a note whose waveform could not be read. */
internal const val VOICE_FLOOR = 4

/**
 * The loudness of [bars] equal slices of [levels] (0..1, one per sample of the recording), scaled so the loudest slice is
 * 100 and a silent note stays low (4). Fewer samples than bars give as many bars as samples, so a short note is not
 * padded with empty ones. No sample at all: a flat low waveform.
 */
internal fun peaksOf(levels: List<Float>, bars: Int = VOICE_BARS): List<Int> {
    if (levels.isEmpty()) return List(bars) { VOICE_FLOOR }
    val count = min(bars, levels.size)
    val raw = List(count) { b ->
        val from = b * levels.size / count
        val to = max(from + 1, (b + 1) * levels.size / count)
        var sum = 0.0
        for (i in from until to) sum += levels[i].toDouble() * levels[i]
        sqrt(sum / (to - from))
    }
    val top = raw.max()
    if (top < 0.002) return List(count) { VOICE_FLOOR }
    return raw.map { max(VOICE_FLOOR, (it / top * 100).roundToInt()) }
}

/** What `X-Voice-Waveform` carries: the bars, comma separated, each clamped to 0..100 (at most [VOICE_BARS] of them). */
internal fun waveformHeader(waveform: List<Int>): String =
    waveform.ifEmpty { listOf(VOICE_FLOOR) }.take(VOICE_BARS).joinToString(",") { it.coerceIn(0, 100).toString() }

/** `m:ss`, rounded to the nearest second. */
internal fun voiceClock(ms: Long): String {
    val total = (max(0L, ms) + 500) / 1000
    return "${total / 60}:${(total % 60).toString().padStart(2, '0')}"
}

/** Whether a transcription of [words] words is long enough for a summary. */
internal fun canSummarize(words: Int): Boolean = words >= VOICE_SUMMARY_MIN_WORDS

internal fun countWords(text: String): Int = text.trim().split(Regex("\\s+")).count { it.isNotEmpty() }

/** The playback speeds, in the order a tap goes through them. */
internal val VOICE_SPEEDS = listOf(1f, 1.5f, 2f)

internal fun nextSpeed(speed: Float): Float = VOICE_SPEEDS[(VOICE_SPEEDS.indexOf(speed) + 1) % VOICE_SPEEDS.size]

/** « 1× », « 1,5× », « 2× ». */
internal fun speedLabel(speed: Float): String = (if (speed % 1f == 0f) speed.toInt().toString() else speed.toString().replace('.', decimalMark())) + "×"

/** What a note shows under its player. */
internal sealed interface TranscriptView {
    /** Being transcribed. */
    data object Pending : TranscriptView

    /** `failed` or `unavailable`: said discreetly, the note stays playable. */
    data class Missing(val failed: Boolean) : TranscriptView

    /** Done, but nobody speaks in it. */
    data object Silent : TranscriptView

    /** Any status this version does not know: nothing is shown. */
    data object Hidden : TranscriptView

    /** The text, folded to [FOLD_LINES] lines, with a « Résumer » when it is long enough and has no [summary] yet. */
    data class Text(val text: String, val canSummarize: Boolean, val summary: String?) : TranscriptView

    companion object {
        /** Lines the transcription shows before « Afficher tout ». */
        const val FOLD_LINES = 3
    }
}

/** No transcript at all is nothing to show, never « being transcribed ». */
internal fun ChatVoiceTranscript?.view(): TranscriptView = if (this == null) TranscriptView.Hidden else when (status) {
    "pending" -> TranscriptView.Pending
    "failed" -> TranscriptView.Missing(failed = true)
    "unavailable" -> TranscriptView.Missing(failed = false)
    "done" -> {
        val body = text.orEmpty()
        if (body.isBlank()) {
            TranscriptView.Silent
        } else {
            val n = if (words > 0) words else countWords(body)
            TranscriptView.Text(body, canSummarize = canSummarize(n) && summary.isNullOrBlank(), summary = summary?.takeIf { it.isNotBlank() })
        }
    }
    else -> TranscriptView.Hidden
}

/** [transcript] put in the note [attachmentId] of the message, whatever else it holds (the summary just asked, a new status). */
internal fun ChatMessage.withTranscript(attachmentId: String, transcript: ChatVoiceTranscript): ChatMessage =
    copy(attachments = attachments.map { a -> if (a.id == attachmentId && a.voice != null) a.copy(voice = a.voice.copy(transcript = transcript)) else a })
