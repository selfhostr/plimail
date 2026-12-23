package io.selfhostr.plimail.feature.chat

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.drawable.AnimatedImageDrawable
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.os.Build
import android.util.LruCache
import android.widget.ImageView
import androidx.compose.foundation.Image
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.viewinterop.AndroidView
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.nio.ByteBuffer
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.math.max

/** A picture of the chat ready to draw: a still bitmap, or a GIF or animated WebP the view plays. */
internal sealed interface ChatPicture {
    class Still(val bitmap: ImageBitmap) : ChatPicture

    class Animated(val drawable: Drawable) : ChatPicture
}

/** Where the chat gets its pictures and files from: the server, through the signed-in client. */
internal interface ChatMedia {
    /** The picture at [path] (a server path), at most [maxPx] on its long side; null when it cannot be read. */
    suspend fun picture(path: String, maxPx: Int, animate: Boolean): ChatPicture?

    /** A picture still on the phone (a file picked, not sent yet), at most [maxPx] on its long side. */
    suspend fun localPicture(uri: String, maxPx: Int): ChatPicture?

    /** The file at [path] saved under the cache, for the app that opens it. */
    suspend fun file(path: String, name: String): File

    /**
     * The animated emoji the instance serves (`/emoji-anim/index.json`): the name of a file and the length (ms) of one
     * turn of it. Empty when the instance has none (an older server) or cannot be reached; read again after a while.
     */
    suspend fun animatedEmojis(): Map<String, Int> = emptyMap()

    /**
     * A new, stopped drawable of the animation [name] of the instance, decoded at most [px] on its long side, for one
     * play; null when it cannot be read or the system cannot play it (before Android 9). The caller stops it and lets it go.
     */
    suspend fun emojiAnimation(name: String, px: Int): Drawable? = null

    /** Another account or server: what was read for the last one is dropped, and its answers still on the way are ignored. */
    fun reset() {}
}

/** No picture: previews, and screens whose pictures are not the point. */
internal object NoMedia : ChatMedia {
    override suspend fun picture(path: String, maxPx: Int, animate: Boolean): ChatPicture? = null

    override suspend fun localPicture(uri: String, maxPx: Int): ChatPicture? = null

    override suspend fun file(path: String, name: String): File = throw UnsupportedOperationException()
}

internal val LocalChatMedia = staticCompositionLocalOf<ChatMedia> { NoMedia }

/**
 * Downloads with the app's own client (the bearer token, never the host of a GIF), keeps the bytes of the last few
 * pictures in memory and decodes on demand. Animated GIFs and WebPs play from Android 9 (ImageDecoder); on 8.x
 * they show their first frame, there being no decoder for them in the platform and no image library in the app.
 */
@Singleton
internal class ChatMediaLoader @Inject constructor(
    private val api: ChatApi,
    @ApplicationContext private val context: Context,
) : ChatMedia {
    private val bytes = object : LruCache<String, ByteArray>(CACHE_BYTES) {
        override fun sizeOf(key: String, value: ByteArray): Int = value.size
    }

    @Volatile
    private var generation = 0

    override fun reset() {
        generation++
        bytes.evictAll()
        emojiIndex.reset()
    }

    private suspend fun fetch(path: String): ByteArray {
        bytes.get(path)?.let { return it }
        val mine = generation
        val read = withContext(Dispatchers.IO) { api.download(path).bodyOrThrow().use { it.bytes() } }
        // An answer of the account or server left behind is not kept, nor handed on.
        if (mine != generation) throw IllegalStateException("another account")
        if (read.size <= MAX_CACHED) bytes.put(path, read)
        return read
    }

    override suspend fun picture(path: String, maxPx: Int, animate: Boolean): ChatPicture? = try {
        val data = fetch(path)
        withContext(Dispatchers.Default) { decode(data, maxPx, animate) }
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    private val emojiIndex = EmojiIndexCache(read = {
        withContext(Dispatchers.IO) { api.download("${EMOJI_ANIM_BASE}index.json").bodyOrThrow().use { it.string() } }
    })

    override suspend fun animatedEmojis(): Map<String, Int> = emojiIndex.get()

    override suspend fun emojiAnimation(name: String, px: Int): Drawable? {
        // The same rule as [canDecodeAnimatedWebp], spelt out so that lint sees the guard.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return null
        return try {
            val path = emojiAnimationPath(name)
            val mine = generation
            val data = bytes.get(path) ?: withContext(Dispatchers.IO) {
                // Public, without the session: a page answered with a 200 is not a file and is never kept.
                api.download(path).bodyOrThrow().use { it.bytes() }
            }.also { if (mine == generation && looksLikeWebp(it) && it.size <= MAX_EMOJI_BYTES) bytes.put(path, it) }
            if (mine != generation || data.size > MAX_EMOJI_BYTES || !looksLikeWebp(data)) return null
            withContext(Dispatchers.Default) {
                val drawable = (decode(data, px, animate = true) as? ChatPicture.Animated)?.drawable
                // The file plays its turns and stops, whatever loop count it carries.
                if (drawable is AnimatedImageDrawable) drawable.repeatCount = EMOJI_TURNS - 1
                drawable
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
    }

    override suspend fun localPicture(uri: String, maxPx: Int): ChatPicture? = try {
        val data = withContext(Dispatchers.IO) {
            context.contentResolver.openInputStream(android.net.Uri.parse(uri))?.use { it.readBytes() }
        }
        data?.let { withContext(Dispatchers.Default) { decode(it, maxPx, animate = false) } }
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    override suspend fun file(path: String, name: String): File {
        val data = fetch(path)
        return withContext(Dispatchers.IO) {
            // Under `attachments/` of the cache, which the mail reader's FileProvider already serves.
            val dir = File(context.cacheDir, "attachments/chat").apply { mkdirs() }
            File(dir, safeName(name)).also { it.writeBytes(data) }
        }
    }

    private fun safeName(name: String): String =
        name.map { if (it.isLetterOrDigit() || it in "._- ") it else '_' }.joinToString("").trim().ifEmpty { "fichier" }.take(120)

    companion object {
        private const val CACHE_BYTES = 24 * 1024 * 1024
        private const val MAX_CACHED = 8 * 1024 * 1024
        private const val MAX_EMOJI_BYTES = 512 * 1024

        internal fun decode(data: ByteArray, maxPx: Int, animate: Boolean): ChatPicture? {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                val source = ImageDecoder.createSource(ByteBuffer.wrap(data))
                val sized = ImageDecoder.OnHeaderDecodedListener { decoder, info, _ ->
                    val long = max(info.size.width, info.size.height)
                    if (long > maxPx) {
                        decoder.setTargetSize(max(1, info.size.width * maxPx / long), max(1, info.size.height * maxPx / long))
                    }
                }
                if (animate) {
                    val drawable = ImageDecoder.decodeDrawable(source, sized)
                    if (drawable is AnimatedImageDrawable) return ChatPicture.Animated(drawable)
                    if (drawable is BitmapDrawable) return ChatPicture.Still(drawable.bitmap.asImageBitmap())
                    return null
                }
                return ChatPicture.Still(ImageDecoder.decodeBitmap(source, sized).asImageBitmap())
            }
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(data, 0, data.size, bounds)
            var sample = 1
            while (max(bounds.outWidth, bounds.outHeight) / (sample * 2) >= maxPx) sample *= 2
            val options = BitmapFactory.Options().apply { inSampleSize = sample }
            val bitmap: Bitmap = BitmapFactory.decodeByteArray(data, 0, data.size, options) ?: return null
            return ChatPicture.Still(bitmap.asImageBitmap())
        }
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal abstract class ChatMediaModule {
    @dagger.Binds
    abstract fun media(loader: ChatMediaLoader): ChatMedia
}

/**
 * A picture of the chat read through [LocalChatMedia]: [placeholder] while it loads or when it cannot be read, a still
 * bitmap or, with [animate], a playing GIF.
 */
@Composable
internal fun ChatImage(
    path: String?,
    modifier: Modifier = Modifier,
    contentScale: ContentScale = ContentScale.Crop,
    animate: Boolean = false,
    maxPx: Int = 720,
    contentDescription: String? = null,
    local: Boolean = false,
    placeholder: @Composable () -> Unit = {},
) {
    val media = LocalChatMedia.current
    var picture by remember(path) { mutableStateOf<ChatPicture?>(null) }
    LaunchedEffect(path, animate, maxPx, local) {
        picture = path?.let { if (local) media.localPicture(it, maxPx) else media.picture(it, maxPx, animate) }
    }
    when (val p = picture) {
        is ChatPicture.Still -> Image(p.bitmap, contentDescription = contentDescription, modifier = modifier, contentScale = contentScale)
        is ChatPicture.Animated -> PlayingGif(p.drawable, modifier, contentScale)
        null -> androidx.compose.foundation.layout.Box(modifier) { placeholder() }
    }
}

@Composable
private fun PlayingGif(drawable: Drawable, modifier: Modifier, contentScale: ContentScale) {
    val scale = if (contentScale == ContentScale.Crop) ImageView.ScaleType.CENTER_CROP else ImageView.ScaleType.FIT_CENTER
    AndroidView(
        factory = { ImageView(it).apply { scaleType = scale } },
        update = { view ->
            view.scaleType = scale
            view.setImageDrawable(drawable)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && drawable is AnimatedImageDrawable) {
                drawable.repeatCount = AnimatedImageDrawable.REPEAT_INFINITE
                drawable.start()
            }
        },
        modifier = modifier,
    )
    DisposableEffect(drawable) {
        onDispose {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && drawable is AnimatedImageDrawable) drawable.stop()
        }
    }
}
