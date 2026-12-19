package io.selfhostr.plimail.feature.chat

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.PlaybackParams
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import kotlin.coroutines.CoroutineContext
import javax.inject.Singleton

/** The platform's player, as [VoicePlayback] drives it (a fake in the tests). */
internal interface AudioPlayer {
    /** Loads [file]; [onDone] when it plays to its end, [onError] when it cannot be read or breaks. */
    fun prepare(file: File, onDone: () -> Unit, onError: () -> Unit)

    fun start(speed: Float)
    fun pause()
    fun seekTo(ms: Long)
    fun positionMs(): Long
    fun setSpeed(speed: Float)
    fun release()
}

internal fun interface AudioPlayerFactory {
    fun create(): AudioPlayer
}

internal enum class PlayPhase { Idle, Loading, Playing, Paused, Failed }

/** [key] is the note that has the player (an attachment id, or [DRAFT]); the others are idle. */
internal data class PlaybackState(
    val key: String? = null,
    val phase: PlayPhase = PlayPhase.Idle,
    val positionMs: Long = 0,
    /** The speed of every note: it stays when another one is played. */
    val speed: Float = 1f,
) {
    fun phaseOf(note: String): PlayPhase = if (key == note) phase else PlayPhase.Idle
    fun positionOf(note: String): Long = if (key == note) positionMs else 0
    val playing: Boolean get() = phase == PlayPhase.Playing

    companion object {
        /** The take being listened to before it is sent. */
        const val DRAFT = "draft"
    }
}

/**
 * Plays one voice note at a time: starting another one, or [stop], releases the first. A note is a file the caller
 * fetches ([toggle] takes the loader, called only when the note is not already the one loaded). The speed (1×, 1.5×, 2×)
 * is the user's, kept from one note to the next. The position is read every [tickMs] while playing.
 */
internal class VoicePlayback(
    private val factory: AudioPlayerFactory,
    private val scope: CoroutineScope,
    private val tickMs: Long = 100,
    /** Where a file is opened: off the main thread (the tests keep their own). */
    private val io: CoroutineContext = Dispatchers.IO,
) {
    private val _state = MutableStateFlow(PlaybackState())
    val state: StateFlow<PlaybackState> = _state.asStateFlow()
    private var player: AudioPlayer? = null
    private var load: Job? = null
    private var ticker: Job? = null

    /** Where the note being loaded starts: a seek during the load moves it, the player cannot seek before it is prepared. */
    private var startAt = 0L

    /** Plays [key], or pauses it when it is the one playing, or resumes it when paused. [fromMs] is where a fresh start begins. */
    fun toggle(key: String, fromMs: Long = 0, loader: suspend () -> File) {
        val now = _state.value
        if (now.key == key && player != null) {
            when (now.phase) {
                PlayPhase.Playing -> pause()
                PlayPhase.Paused -> resume()
                else -> Unit
            }
            return
        }
        if (now.key == key && now.phase == PlayPhase.Loading) return
        begin(key, fromMs, loader)
    }

    /** Moves the note to [ms]; a note not under way starts there. */
    fun seek(key: String, ms: Long, loader: suspend () -> File) {
        val now = _state.value
        if (now.key == key && now.phase == PlayPhase.Loading) {
            startAt = ms
            _state.value = now.copy(positionMs = ms)
        } else if (now.key == key && player != null) {
            player?.seekTo(ms)
            _state.value = now.copy(positionMs = ms)
        } else {
            begin(key, ms, loader)
        }
    }

    fun cycleSpeed() {
        val next = nextSpeed(_state.value.speed)
        player?.setSpeed(next)
        _state.value = _state.value.copy(speed = next)
    }

    /** Stops whatever plays and forgets it (leaving the screen, a recording that begins). */
    fun stop() {
        release()
        _state.value = _state.value.copy(key = null, phase = PlayPhase.Idle, positionMs = 0)
    }

    private fun begin(key: String, fromMs: Long, loader: suspend () -> File) {
        release()
        startAt = fromMs
        _state.value = _state.value.copy(key = key, phase = PlayPhase.Loading, positionMs = fromMs)
        load = scope.launch {
            try {
                val file = loader()
                val created = factory.create()
                player = created
                withContext(io) { created.prepare(file, onDone = { onDone(key) }, onError = { fail(key) }) }
                if (startAt > 0) created.seekTo(startAt)
                created.start(_state.value.speed)
                _state.value = _state.value.copy(phase = PlayPhase.Playing)
                startTicker(key)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                fail(key)
            }
        }
    }

    private fun pause() {
        player?.pause()
        ticker?.cancel()
        _state.value = _state.value.copy(phase = PlayPhase.Paused)
    }

    private fun resume() {
        val p = player ?: return
        p.start(_state.value.speed)
        _state.value = _state.value.copy(phase = PlayPhase.Playing)
        _state.value.key?.let(::startTicker)
    }

    private fun startTicker(key: String) {
        ticker?.cancel()
        ticker = scope.launch {
            while (true) {
                delay(tickMs)
                val p = player ?: break
                if (_state.value.key != key) break
                _state.value = _state.value.copy(positionMs = runCatching { p.positionMs() }.getOrDefault(_state.value.positionMs))
            }
        }
    }

    /** Played to its end: back to the start, ready to play again. */
    private fun onDone(key: String) {
        if (_state.value.key != key) return
        release()
        _state.value = _state.value.copy(key = null, phase = PlayPhase.Idle, positionMs = 0)
    }

    private fun fail(key: String) {
        if (_state.value.key != key) return
        release()
        _state.value = _state.value.copy(phase = PlayPhase.Failed, positionMs = 0)
    }

    private fun release() {
        load?.cancel()
        ticker?.cancel()
        player?.let { runCatching { it.release() } }
        player = null
    }
}

internal class MediaAudioPlayer : AudioPlayer {
    private var media: MediaPlayer? = null
    private var speed = 1f

    override fun prepare(file: File, onDone: () -> Unit, onError: () -> Unit) {
        val m = MediaPlayer()
        media = m
        m.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
        m.setOnCompletionListener { onDone() }
        m.setOnErrorListener { _, _, _ -> onError(); true }
        m.setDataSource(file.absolutePath)
        m.prepare()
    }

    override fun start(speed: Float) {
        val m = media ?: return
        m.start()
        setSpeed(speed)
    }

    override fun pause() {
        runCatching { media?.pause() }
    }

    override fun seekTo(ms: Long) {
        media?.seekTo(ms.toInt())
    }

    override fun positionMs(): Long = media?.currentPosition?.toLong() ?: 0L

    // Only while playing: on some versions a speed given to a paused player starts it.
    override fun setSpeed(speed: Float) {
        this.speed = speed
        val m = media ?: return
        if (m.isPlaying) runCatching { m.playbackParams = PlaybackParams().setSpeed(speed) }
    }

    override fun release() {
        media?.let { runCatching { it.release() } }
        media = null
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal object VoicePlaybackModule {
    @Provides
    @Singleton
    fun playback(@ApplicationContext context: Context): VoicePlayback =
        VoicePlayback({ MediaAudioPlayer() }, CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate))
}
