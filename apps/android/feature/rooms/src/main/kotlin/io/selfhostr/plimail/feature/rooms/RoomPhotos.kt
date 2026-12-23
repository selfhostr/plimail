package io.selfhostr.plimail.feature.rooms

import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.graphics.ImageBitmap

/**
 * The chat photos of the people in the rooms. The rooms know no photo themselves: the chat module, which reads the
 * members' `photoUrl` and keeps the pictures in its cache, implements this and Hilt hands it over. Nothing new on the
 * server.
 */
interface RoomPhotos {
    /** The photo of the member [userId] at most [maxPx] on its long side; null when there is none or it cannot be read. */
    suspend fun photoOf(userId: String, maxPx: Int): ImageBitmap?
}

/** No photo: previews, tests and a build without the chat. */
object NoPhotos : RoomPhotos {
    override suspend fun photoOf(userId: String, maxPx: Int): ImageBitmap? = null
}

/** Where the avatars of the rooms find the photos. */
internal val LocalRoomPhotos = compositionLocalOf<RoomPhotos> { NoPhotos }
