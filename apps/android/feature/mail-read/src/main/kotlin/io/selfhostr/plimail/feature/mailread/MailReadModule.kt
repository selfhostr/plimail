package io.selfhostr.plimail.feature.mailread

import android.content.Context
import android.graphics.BitmapFactory
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import io.selfhostr.plimail.core.database.MailCache
import io.selfhostr.plimail.core.network.UserRequests
import okhttp3.OkHttpClient
import java.io.File
import javax.inject.Singleton

/** Turns the JPEG of the thumbnail route into an image; a fake in JVM tests. */
fun interface ThumbnailDecoder {
    fun decode(bytes: ByteArray): ImageBitmap?
}

@Module
@InstallIn(SingletonComponent::class)
object MailReadModule {
    /** Attachments go to the cache: the system may clear it, a new download then fetches them again. */
    @Provides
    @Singleton
    fun attachmentDownloader(client: OkHttpClient, @ApplicationContext context: Context, cache: MailCache, user: UserRequests): AttachmentDownloader =
        AttachmentDownloader(client, File(context.cacheDir, "attachments"), generation = { cache.generation }, user = user)

    @Provides
    fun thumbnailDecoder(): ThumbnailDecoder = ThumbnailDecoder { bytes ->
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
    }
}
