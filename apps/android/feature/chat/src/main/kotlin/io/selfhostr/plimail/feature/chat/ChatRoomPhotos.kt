package io.selfhostr.plimail.feature.chat

import androidx.compose.ui.graphics.ImageBitmap
import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import io.selfhostr.plimail.feature.rooms.RoomPhotos
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import javax.inject.Inject
import javax.inject.Singleton

/**
 * The photos of the voice rooms, from what the chat already has: the members' `photoUrl` (read once in a while from
 * the member list) and the chat's picture loader with its cache. A member without a photo, or a read that fails, is null.
 */
@Singleton
internal class ChatRoomPhotos @Inject constructor(
    private val repository: ChatRepository,
    private val media: ChatMedia,
) : RoomPhotos {
    private val lock = Mutex()
    private var paths: Map<String, String> = emptyMap()
    private var readAt = 0L
    private var turn = 0

    private suspend fun paths(): Map<String, String> = lock.withLock {
        val now = System.currentTimeMillis()
        if (turn != repository.turn) {
            turn = repository.turn
            paths = emptyMap()
            readAt = 0L
        }
        if (readAt == 0L || now - readAt > REFRESH_MS) {
            try {
                paths = repository.members().mapNotNull { m -> m.photoUrl?.let { m.id.lowercase() to it } }.toMap()
                readAt = now
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Keep what was known; try again at the next ask, not before a minute.
                readAt = now - REFRESH_MS + RETRY_MS
            }
        }
        paths
    }

    /** The server path of the photo of [userId] (any case), or null. */
    internal suspend fun pathOf(userId: String): String? = paths()[userId.lowercase()]

    override suspend fun photoOf(userId: String, maxPx: Int): ImageBitmap? {
        val path = pathOf(userId) ?: return null
        return (media.picture(path, maxPx, animate = false) as? ChatPicture.Still)?.bitmap
    }

    private companion object {
        const val REFRESH_MS = 5 * 60_000L
        const val RETRY_MS = 60_000L
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal abstract class ChatRoomPhotosModule {
    @Binds
    abstract fun photos(impl: ChatRoomPhotos): RoomPhotos
}
