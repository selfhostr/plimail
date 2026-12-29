package io.selfhostr.plimail.feature.chat

import androidx.compose.ui.graphics.ImageBitmap
import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import android.graphics.drawable.Drawable
import io.selfhostr.plimail.core.designsystem.DECORATION_IDS
import io.selfhostr.plimail.core.designsystem.DecorationBook
import io.selfhostr.plimail.core.designsystem.DecorationEntry
import io.selfhostr.plimail.core.designsystem.DecorationSource
import io.selfhostr.plimail.core.designsystem.decorationAnimPath
import io.selfhostr.plimail.core.designsystem.decorationFile
import io.selfhostr.plimail.core.designsystem.decorationPath
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import javax.inject.Inject
import javax.inject.Singleton

/** `chat.decorationDirectory` (specs/api/chat-decorations.md): the members who wear a decoration the server has. */
@Serializable
internal data class DecorationDirectory(
    val version: String,
    val entries: List<DecorationDirectoryEntry> = emptyList(),
    /** Every decoration worn in the organisation, the wearers the caller does not know of included; absent from an older server. */
    val taken: List<String>? = null,
)

@Serializable
internal data class DecorationDirectoryEntry(val userId: String, val address: String? = null, val decoration: String)

/**
 * The decorations of the people around the app, read from the instance: the directory once in a while (the app has no
 * chat socket, so the `profile` event is replaced by a short delay) and the images through the chat's picture loader
 * (the session's client and its cache), decoded pictures kept here. The feature absent (`404`), a session that is gone
 * or an image that cannot be read are nothing: the book is empty or the image null, and no avatar changes.
 */
@Singleton
internal class ChatDecorations @Inject constructor(
    private val api: ChatApi,
    private val media: ChatMedia,
) : DecorationSource {
    private val state = MutableStateFlow(DecorationBook.EMPTY)
    override val book: StateFlow<DecorationBook> = state.asStateFlow()

    private val lock = Mutex()
    private var readAt = 0L
    private var wait = 0L
    private val images = HashMap<String, ImageBitmap>()
    private val failedAt = HashMap<String, Long>()
    private val imageLock = Mutex()

    /** `features.decorations.animated` of `chat.me`: empty until read, and for an older server. */
    @Volatile
    private var animated: Set<String> = emptySet()
    private var animatedAt = 0L

    @Volatile
    private var generation = 0

    override suspend fun refresh(force: Boolean) {
        lock.withLock {
            val now = System.currentTimeMillis()
            if (!force && readAt != 0L && now - readAt < wait) return
            readAt = now
            wait = RETRY_MS
            val mine = generation
            try {
                val answer = api.decorationDirectory()
                // The account or server changed meanwhile: this answer is the old one's.
                if (mine != generation) return
                val directory = if (answer.isSuccessful) answer.body() else null
                if (directory != null) {
                    wait = FRESH_MS
                    val next = DecorationBook.of(directory.version, directory.entries.map { DecorationEntry(it.userId, it.decoration) })
                    state.value = next
                    readAnimated(now)
                } else if (answer.code() in GONE) {
                    // No decorations here (404), or not signed in or in no organisation: nothing, asked again later.
                    wait = ABSENT_MS
                    state.value = DecorationBook.EMPTY
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Offline or a server error: keep what is known and try again soon.
            }
        }
    }

    /** The animated ones, from `chat.me`, at most every few minutes; failing keeps what is known. */
    private suspend fun readAnimated(now: Long) {
        if (animatedAt != 0L && now - animatedAt < ANIMATED_MS) return
        try {
            val me = api.me()
            if (!me.isSuccessful) return
            val ids = me.body()?.features?.decorations?.animated.orEmpty()
            animated = ids.filter { it in DECORATION_IDS }.toSet()
            animatedAt = now
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Offline: the still ones are all there is until the next read.
        }
    }

    override fun hasAnimation(id: String): Boolean = id in animated

    override suspend fun animation(id: String, big: Boolean, version: String, px: Int): Drawable? {
        if (id !in animated) return null
        val mine = generation
        val drawable = media.decorationAnimation(decorationAnimPath(id, big, version), px)
        // The account or server changed while it was read: this one is not the new one's.
        return if (mine == generation) drawable else null
    }

    override fun reset() {
        generation++
        animated = emptySet()
        animatedAt = 0L
        media.reset()
        state.value = DecorationBook.EMPTY
        readAt = 0L
        wait = 0L
        synchronized(images) { images.clear(); failedAt.clear() }
    }

    private fun keyOf(id: String, big: Boolean, version: String) = "$version/${decorationFile(id, big)}"

    override fun imageNow(id: String, big: Boolean, version: String): ImageBitmap? = synchronized(images) { images[keyOf(id, big, version)] }

    override suspend fun image(id: String, big: Boolean, version: String): ImageBitmap? {
        val key = keyOf(id, big, version)
        synchronized(images) {
            images[key]?.let { return it }
            failedAt[key]?.let { if (System.currentTimeMillis() - it < RETRY_IMAGE_MS) return null }
        }
        // One read at a time: a list of fifty rows asks for the same few images together.
        return imageLock.withLock {
            synchronized(images) { images[key] }?.let { return@withLock it }
            val mine = generation
            val picture = media.picture(decorationPath(id, big, version), maxPx = if (big) 480 else 128, animate = false)
            val bitmap = (picture as? ChatPicture.Still)?.bitmap
            if (mine != generation) return@withLock null
            synchronized(images) {
                if (bitmap != null) images[key] = bitmap else failedAt[key] = System.currentTimeMillis()
            }
            bitmap
        }
    }

    private companion object {
        const val FRESH_MS = 45_000L
        const val RETRY_MS = 15_000L
        const val ABSENT_MS = 5 * 60_000L
        const val ANIMATED_MS = 5 * 60_000L
        const val RETRY_IMAGE_MS = 10_000L
        val GONE = setOf(401, 403, 404)
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal abstract class ChatDecorationsModule {
    @Binds
    abstract fun decorations(impl: ChatDecorations): DecorationSource
}
