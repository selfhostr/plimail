package io.selfhostr.plimail.feature.chat

import android.content.Context
import android.media.MediaRecorder
import android.os.Build
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.io.File

/** Why the microphone could not be used, or the take was dropped. */
enum class RecorderProblem {
    /** RECORD_AUDIO refused, and it can be asked again. */
    PermissionDenied,

    /** RECORD_AUDIO refused for good (« ne plus demander »): only the system settings can grant it. */
    PermissionBlocked,

    /** The microphone is busy or the recorder did not start. */
    Unavailable,

    /** Under [VOICE_MIN_MS]. */
    TooShort,
}

/** Which of the two limits stopped a take by itself. */
enum class VoiceLimit { Duration, Size }

sealed interface RecorderState {
    data object Idle : RecorderState

    /** [level] is the loudness of the last 100 ms, 0..100, for the live meter. */
    data class Recording(val elapsedMs: Long, val level: Int = 0) : RecorderState

    /** A take to listen to, send or delete. [limit] says it was cut at a limit. */
    data class Recorded(val file: File, val durationMs: Long, val waveform: List<Int>, val limit: VoiceLimit? = null) : RecorderState

    data class Problem(val problem: RecorderProblem) : RecorderState
}

/** One take of the microphone, as the recorder drives it. The phone's implementation is [MediaRecorderCapture]. */
internal interface VoiceCapture {
    val file: File

    /** Starts writing [file]; throws when the microphone cannot be opened. */
    fun start()

    /** The loudest sample since the last call, 0..32767. */
    fun amplitude(): Int

    /** Bytes written so far. */
    fun size(): Long

    /** Finishes the file; false when nothing usable was written (stopped at once). */
    fun stop(): Boolean

    /** Gives the microphone back and drops the file. */
    fun discard()
}

internal interface VoiceCaptureFactory {
    /** [onLimit] is told when the capture itself stopped at a limit. */
    fun create(onLimit: (VoiceLimit) -> Unit): VoiceCapture

    /** A monotonic clock in milliseconds, for the length of a take. */
    fun now(): Long = System.nanoTime() / 1_000_000
}

/**
 * The recorder's state machine: Idle, Recording, Recorded (to listen to, send or delete), Problem. It stops by itself at
 * [VOICE_MAX_MS] and [VOICE_MAX_BYTES], keeping the take with the limit that was reached. A take under [VOICE_MIN_MS] is
 * dropped. Every state that holds a file owns it: leaving the state deletes the file, except when it is sent ([release]).
 * The permission is the screen's business: it reports a refusal with [permissionRefused].
 */
internal class VoiceRecorder(
    private val factory: VoiceCaptureFactory,
    private val scope: CoroutineScope,
    private val clock: () -> Long = factory::now,
    private val tickMs: Long = TICK_MS,
) {
    private val _state = MutableStateFlow<RecorderState>(RecorderState.Idle)
    val state: StateFlow<RecorderState> = _state.asStateFlow()
    private var capture: VoiceCapture? = null
    private var ticker: Job? = null
    private var startedAt = 0L
    private var levels = ArrayList<Float>()

    /** Starts a take; a no-op while one is under way or waits for its decision. */
    fun start() {
        if (_state.value is RecorderState.Recording || _state.value is RecorderState.Recorded) return
        val take = try {
            factory.create(onLimit = { limit -> scope.launch { finish(limit) } }).also { it.start() }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            _state.value = RecorderState.Problem(RecorderProblem.Unavailable)
            return
        }
        capture = take
        levels = ArrayList()
        startedAt = clock()
        _state.value = RecorderState.Recording(0)
        ticker = scope.launch {
            while (true) {
                delay(tickMs)
                tick()
            }
        }
    }

    private fun tick() {
        val take = capture ?: return
        val elapsed = clock() - startedAt
        val peak = runCatching { take.amplitude() }.getOrDefault(0)
        levels += (peak / MAX_AMPLITUDE).coerceIn(0f, 1f)
        when {
            elapsed >= VOICE_MAX_MS -> finish(VoiceLimit.Duration)
            runCatching { take.size() }.getOrDefault(0L) >= VOICE_MAX_BYTES - SIZE_MARGIN -> finish(VoiceLimit.Size)
            else -> _state.value = RecorderState.Recording(elapsed, (levels.last() * 100).toInt())
        }
    }

    /** Ends the take for the listener to decide (the stop button, or a limit). */
    fun stop() = finish(null)

    private fun finish(limit: VoiceLimit?) {
        val take = capture ?: return
        capture = null
        ticker?.cancel()
        val elapsed = (clock() - startedAt).coerceAtMost(VOICE_MAX_MS)
        val ok = runCatching { take.stop() }.getOrDefault(false)
        when {
            !ok || elapsed < VOICE_MIN_MS -> {
                take.discard()
                _state.value = RecorderState.Problem(if (ok || elapsed < VOICE_MIN_MS) RecorderProblem.TooShort else RecorderProblem.Unavailable)
            }
            else -> _state.value = RecorderState.Recorded(take.file, elapsed, peaksOf(levels), limit)
        }
    }

    /** Drops what is recorded or being recorded (the cross), deleting the file. */
    fun cancel() {
        ticker?.cancel()
        capture?.let { runCatching { it.stop() }; it.discard() }
        capture = null
        (_state.value as? RecorderState.Recorded)?.file?.delete()
        _state.value = RecorderState.Idle
    }

    /** The take left for the server (sent): back to idle, the file kept for the upload to read. */
    fun release() {
        _state.value = RecorderState.Idle
    }

    /** The screen's answer when RECORD_AUDIO was refused; [blocked] when the system will not ask again. */
    fun permissionRefused(blocked: Boolean) {
        if (_state.value is RecorderState.Recording) cancel()
        _state.value = RecorderState.Problem(if (blocked) RecorderProblem.PermissionBlocked else RecorderProblem.PermissionDenied)
    }

    /** The message about a problem was read. */
    fun dismissProblem() {
        _state.update { if (it is RecorderState.Problem) RecorderState.Idle else it }
    }

    companion object {
        const val TICK_MS = 100L
        private const val MAX_AMPLITUDE = 32767f

        /** Stops this far under the size limit, a tick of AAC being a few hundred bytes. */
        private const val SIZE_MARGIN = 32L * 1024
    }
}

/** AAC in an MP4 container, mono, 64 kbit/s: a minute is about 480 KB, so five minutes stay far under 8 MiB. */
internal class MediaRecorderCapture(private val context: Context, override val file: File, private val onLimit: (VoiceLimit) -> Unit) : VoiceCapture {
    private var recorder: MediaRecorder? = null

    override fun start() {
        file.parentFile?.mkdirs()
        @Suppress("DEPRECATION")
        val r = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) MediaRecorder(context) else MediaRecorder()
        try {
            r.setAudioSource(MediaRecorder.AudioSource.MIC)
            r.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            r.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            r.setAudioChannels(1)
            r.setAudioSamplingRate(44_100)
            r.setAudioEncodingBitRate(64_000)
            r.setMaxDuration(VOICE_MAX_MS.toInt())
            r.setMaxFileSize(VOICE_MAX_BYTES - 64 * 1024)
            r.setOutputFile(file.absolutePath)
            r.setOnInfoListener { _, what, _ ->
                when (what) {
                    MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED -> onLimit(VoiceLimit.Duration)
                    MediaRecorder.MEDIA_RECORDER_INFO_MAX_FILESIZE_REACHED -> onLimit(VoiceLimit.Size)
                }
            }
            r.prepare()
            r.start()
        } catch (e: Exception) {
            runCatching { r.release() }
            file.delete()
            throw e
        }
        recorder = r
        // The first read of maxAmplitude returns 0 and starts the measure.
        r.maxAmplitude
    }

    override fun amplitude(): Int = recorder?.maxAmplitude ?: 0

    override fun size(): Long = file.length()

    override fun stop(): Boolean {
        val r = recorder ?: return false
        recorder = null
        return try {
            r.stop()
            true
        } catch (_: RuntimeException) {
            // « stop failed »: stopped before any audio reached the encoder.
            false
        } finally {
            runCatching { r.release() }
        }
    }

    override fun discard() {
        recorder?.let { runCatching { it.stop() }; runCatching { it.release() } }
        recorder = null
        file.delete()
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal object VoiceCaptureModule {
    @Provides
    fun captureFactory(@ApplicationContext context: Context): VoiceCaptureFactory = object : VoiceCaptureFactory {
        override fun create(onLimit: (VoiceLimit) -> Unit): VoiceCapture {
            // Under the cache, emptied by the system: a take left behind is not kept for ever.
            val dir = File(context.cacheDir, "voice")
            dir.listFiles()?.filter { it.lastModified() < System.currentTimeMillis() - 24 * 3600_000L }?.forEach { it.delete() }
            return MediaRecorderCapture(context, File(dir, "note-${System.currentTimeMillis()}.m4a"), onLimit)
        }
    }
}
