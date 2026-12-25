package io.selfhostr.plimail.feature.chat

import android.content.ContentResolver
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.drawable.AnimatedImageDrawable
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.net.Uri
import android.os.Build
import android.util.LruCache
import android.widget.ImageView
import androidx.annotation.RequiresApi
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
import androidx.compose.ui.platform.testTag
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import io.selfhostr.plimail.core.designsystem.DECORATION_ANIM_MAX_BYTES
import io.selfhostr.plimail.core.designsystem.DECORATION_ANIM_MAX_PIXELS
import io.selfhostr.plimail.core.designsystem.DECORATION_ANIM_MAX_SIDE
import io.selfhostr.plimail.core.designsystem.decorationAnimAccepted
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.nio.ByteBuffer
import java.security.MessageDigest
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.math.max

/** A picture of the chat ready to draw: a still bitmap, or a GIF or animated WebP the view plays. */
internal sealed interface ChatPicture {
    class Still(val bitmap: ImageBitmap) : ChatPicture

    class Animated(val drawable: Drawable) : ChatPicture

    /** The picture is there but too large to be drawn here (its canvas, or the memory it needs): said, never left blank. */
    data object Refused : ChatPicture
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

    /**
     * A new, stopped drawable of the animated decoration at [path] (a server path, versioned), decoded at most [px] on its
     * long side, for one play. Read through the pictures' disk cache; refused from its header when it is too large in bytes
     * or canvas, or no animated WebP. Null then, and before Android 9. The caller stops it and lets it go.
     */
    suspend fun decorationAnimation(path: String, px: Int): Drawable? = null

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

/** Where the bytes of a picture are: small ones in memory, the others only ever read as a stream. */
internal sealed interface PictureInput {
    class InMemory(val data: ByteArray) : PictureInput

    class OnDisk(val file: File) : PictureInput

    class FromApp(val resolver: ContentResolver, val uri: Uri) : PictureInput
}

/** The largest file shown as a picture; a larger one is a file to open. */
internal const val MAX_PICTURE_BYTES = 50L * 1024 * 1024

/**
 * Whether a canvas of this size may be decoded. Its size is only what the file says, and the decoder of a GIF or a WebP
 * holds all of it, whatever size is asked for; an animation holds it several times ([animated]).
 */
internal fun canvasFits(width: Int, height: Int, mime: String?, animated: Boolean): Boolean {
    val pixels = width.toLong() * height
    val most = when {
        animated -> 8_000_000L
        mime == "image/gif" || mime == "image/webp" -> 40_000_000L
        else -> 120_000_000L
    }
    return pixels in 1..most
}

/** The canvas is too large ([canvasFits]). */
private class CanvasTooLarge(val animated: Boolean) : IllegalStateException("canvas too large")

/**
 * Downloads with the app's own client (the bearer token, never the host of a GIF), keeps the bytes of the last few small
 * pictures in memory and the larger ones in files while the app runs, and decodes on demand, two at a time. Animated GIFs
 * and WebPs play from Android 9 (ImageDecoder); on 8.x they show their first frame, there being no decoder for them in the
 * platform and no image library in the app. A picture that cannot be read, or not in the memory there is, is null.
 */
@Singleton
internal class ChatMediaLoader @Inject constructor(
    private val api: ChatApi,
    @ApplicationContext private val context: Context,
) : ChatMedia {
    private val bytes = object : LruCache<String, ByteArray>(CACHE_BYTES) {
        override fun sizeOf(key: String, value: ByteArray): Int = value.size
    }

    /** Under `attachments/` of the cache, which the mail reader's FileProvider serves and a sign-out erases. */
    private val opened = File(context.cacheDir, "attachments/chat")

    /** The pictures too large for the memory; those of the last run go before the first one is read. */
    private val pictures by lazy { File(opened, ".pictures").also { it.deleteRecursively() } }
    private val downloads = Semaphore(4)
    private val decodes = Semaphore(2)

    @Volatile
    private var generation = 0

    override fun reset() {
        generation++
        bytes.evictAll()
        pictures.deleteRecursively()
        emojiIndex.reset()
    }

    private suspend fun fetch(path: String): PictureInput {
        bytes.get(path)?.let { return PictureInput.InMemory(it) }
        val mine = generation
        val read = downloads.withPermit {
            withContext(Dispatchers.IO) {
                val kept = File(pictures, keyOf(path))
                if (kept.setLastModified(System.currentTimeMillis())) PictureInput.OnDisk(kept) else download(path, kept)
            }
        }
        // An answer of the account or server left behind is not kept, nor handed on.
        if (mine != generation) {
            (read as? PictureInput.OnDisk)?.file?.delete()
            throw IllegalStateException("another account")
        }
        if (read is PictureInput.InMemory) bytes.put(path, read.data)
        return read
    }

    /** At most [MAX_IN_MEMORY] in memory, the rest straight to [target]. */
    private suspend fun download(path: String, target: File): PictureInput = api.download(path).bodyOrThrow().use { body ->
        if (body.contentLength() > MAX_PICTURE_BYTES) throw IOException("picture too large")
        val source = body.source()
        if (!source.request(MAX_IN_MEMORY + 1L)) return@use PictureInput.InMemory(source.readByteArray())
        save(source.inputStream(), target, MAX_PICTURE_BYTES)
        // The oldest go; the one just read stays, even alone over the limit.
        var total = 0L
        pictures.listFiles().orEmpty().sortedByDescending { it.lastModified() }.forEach { file ->
            total += file.length()
            if (total > MAX_ON_DISK && file != target) file.delete()
        }
        PictureInput.OnDisk(target)
    }

    /** [from] becomes [target] once whole, never before. */
    private suspend fun save(from: InputStream, target: File, max: Long) {
        val dir = checkNotNull(target.parentFile).apply { mkdirs() }
        val partial = File.createTempFile("part", null, dir)
        try {
            partial.outputStream().use { out ->
                val buffer = ByteArray(64 * 1024)
                var total = 0L
                while (true) {
                    currentCoroutineContext().ensureActive()
                    val n = from.read(buffer)
                    if (n < 0) break
                    total += n
                    if (total > max) throw IOException("file too large")
                    out.write(buffer, 0, n)
                }
            }
            if (!partial.renameTo(target)) throw IOException("file not saved")
        } finally {
            partial.delete()
        }
    }

    /** [read] then decoded; null when it cannot be, for want of memory too. */
    private suspend fun picture(maxPx: Int, animate: Boolean, read: suspend () -> PictureInput): ChatPicture? = try {
        val input = read()
        decodes.withPermit { withContext(Dispatchers.Default) { decode(input, maxPx, animate) } }
    } catch (e: CancellationException) {
        throw e
    } catch (_: CanvasTooLarge) {
        ChatPicture.Refused
    } catch (_: Exception) {
        null
    } catch (_: OutOfMemoryError) {
        bytes.evictAll()
        ChatPicture.Refused
    }

    override suspend fun picture(path: String, maxPx: Int, animate: Boolean): ChatPicture? = picture(maxPx, animate) { fetch(path) }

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
                api.download(path).bodyOrThrow().use { body ->
                    val source = body.source()
                    if (source.request(MAX_EMOJI_BYTES + 1L)) ByteArray(0) else source.readByteArray()
                }
            }.also { if (mine == generation && looksLikeWebp(it)) bytes.put(path, it) }
            if (mine != generation || !looksLikeWebp(data)) return null
            withContext(Dispatchers.Default) {
                val drawable = (decode(PictureInput.InMemory(data), px, animate = true) as? ChatPicture.Animated)?.drawable
                // The file plays its turns and stops, whatever loop count it carries.
                if (drawable is AnimatedImageDrawable) drawable.repeatCount = EMOJI_TURNS - 1
                drawable
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        } catch (_: OutOfMemoryError) {
            null
        }
    }

    override suspend fun decorationAnimation(path: String, px: Int): Drawable? {
        // The same rule as [canPlayDecoration], spelt out so that lint sees the guard.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return null
        return try {
            val mine = generation
            // Through the client's picture cache (on disk, as long as the server said): the bytes are not kept here.
            val data = withContext(Dispatchers.IO) {
                api.download(path).bodyOrThrow().use { body ->
                    val known = body.contentLength()
                    if (known > DECORATION_ANIM_MAX_BYTES) return@use null
                    val source = body.source()
                    if (source.request(DECORATION_ANIM_MAX_BYTES + 1L)) null else source.readByteArray()
                }
            }
            // A page answered with a 200, a still file, a huge canvas: refused before any decoder sees it.
            if (mine != generation || data == null || !decorationAnimAccepted(data)) return null
            withContext(Dispatchers.Default) { decodeDecoration(data, px) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        } catch (_: OutOfMemoryError) {
            null
        }
    }

    override suspend fun localPicture(uri: String, maxPx: Int): ChatPicture? =
        picture(maxPx, animate = false) { PictureInput.FromApp(context.contentResolver, Uri.parse(uri)) }

    override suspend fun file(path: String, name: String): File = withContext(Dispatchers.IO) {
        val mine = generation
        // A folder for each file: another one of the same name does not take the place of the one an app has open.
        val target = File(File(opened, keyOf(path)), safeName(name))
        if (target.isFile) return@withContext target
        api.download(path).bodyOrThrow().use { save(it.byteStream(), target, Long.MAX_VALUE) }
        if (mine != generation) {
            target.delete()
            throw IllegalStateException("another account")
        }
        target
    }

    private fun keyOf(path: String): String =
        MessageDigest.getInstance("SHA-256").digest(path.toByteArray()).joinToString("") { "%02x".format(it) }

    private fun safeName(name: String): String =
        name.map { if (it.isLetterOrDigit() || it in "._- ") it else '_' }.joinToString("").trim().ifEmpty { "fichier" }.take(120)

    companion object {
        private const val CACHE_BYTES = 24 * 1024 * 1024
        private const val MAX_IN_MEMORY = 2 * 1024 * 1024
        private const val MAX_ON_DISK = 100L * 1024 * 1024
        private const val MAX_EMOJI_BYTES = 512 * 1024

        /** Throws when the canvas is too large or the bytes are no picture. */
        internal fun decode(input: PictureInput, maxPx: Int, animate: Boolean): ChatPicture? {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return decodeStill(input, maxPx)
            return try {
                decodeModern(input, maxPx, animate)
            } catch (e: CanvasTooLarge) {
                // Too large to play: its first picture, when that one fits.
                if (e.animated) decodeModern(input, maxPx, animate = false) else throw e
            }
        }

        @RequiresApi(Build.VERSION_CODES.P)
        private fun decodeModern(input: PictureInput, maxPx: Int, animate: Boolean): ChatPicture? {
            val source = when (input) {
                is PictureInput.InMemory -> ImageDecoder.createSource(ByteBuffer.wrap(input.data))
                is PictureInput.OnDisk -> ImageDecoder.createSource(input.file)
                is PictureInput.FromApp -> ImageDecoder.createSource(input.resolver, input.uri)
            }
            val sized = ImageDecoder.OnHeaderDecodedListener { decoder, info, _ ->
                val (width, height) = info.size.width to info.size.height
                val plays = animate && info.isAnimated
                if (!canvasFits(width, height, info.mimeType, plays)) throw CanvasTooLarge(plays)
                val long = max(width, height)
                if (long > maxPx) decoder.setTargetSize(scaled(width, maxPx, long), scaled(height, maxPx, long))
            }
            if (!animate) return ChatPicture.Still(ImageDecoder.decodeBitmap(source, sized).asImageBitmap())
            return when (val drawable = ImageDecoder.decodeDrawable(source, sized)) {
                is AnimatedImageDrawable -> ChatPicture.Animated(drawable)
                is BitmapDrawable -> ChatPicture.Still(drawable.bitmap.asImageBitmap())
                else -> null
            }
        }

        /** One new, stopped, single-turn drawable, at most [px] on its long side, or null when it is not an animation. */
        @RequiresApi(Build.VERSION_CODES.P)
        internal fun decodeDecoration(data: ByteArray, px: Int): Drawable? {
            val sized = ImageDecoder.OnHeaderDecodedListener { decoder, info, _ ->
                val (width, height) = info.size.width to info.size.height
                if (!info.isAnimated || width > DECORATION_ANIM_MAX_SIDE || height > DECORATION_ANIM_MAX_SIDE ||
                    width.toLong() * height > DECORATION_ANIM_MAX_PIXELS
                ) throw CanvasTooLarge(true)
                val long = max(width, height)
                if (px in 1 until long) decoder.setTargetSize(scaled(width, px, long), scaled(height, px, long))
            }
            val drawable = ImageDecoder.decodeDrawable(ImageDecoder.createSource(ByteBuffer.wrap(data)), sized)
            return (drawable as? AnimatedImageDrawable)?.apply { repeatCount = 0 }
        }

        private fun scaled(side: Int, maxPx: Int, long: Int): Int = max(1, (side.toLong() * maxPx / long).toInt())

        private fun decodeStill(input: PictureInput, maxPx: Int): ChatPicture? {
            fun read(options: BitmapFactory.Options): Bitmap? = when (input) {
                is PictureInput.InMemory -> BitmapFactory.decodeByteArray(input.data, 0, input.data.size, options)
                is PictureInput.OnDisk -> BitmapFactory.decodeFile(input.file.path, options)
                is PictureInput.FromApp -> input.resolver.openInputStream(input.uri)?.use { BitmapFactory.decodeStream(it, null, options) }
            }
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            read(bounds)
            if (!canvasFits(bounds.outWidth, bounds.outHeight, bounds.outMimeType, animated = false)) return ChatPicture.Refused
            var sample = 1
            while (max(bounds.outWidth, bounds.outHeight) / (sample * 2) >= maxPx) sample *= 2
            return read(BitmapFactory.Options().apply { inSampleSize = sample })?.let { ChatPicture.Still(it.asImageBitmap()) }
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
    /** Told when the picture is too large to be drawn (the screen then offers another way to see it). */
    onRefused: () -> Unit = {},
) {
    val media = LocalChatMedia.current
    var picture by remember(path) { mutableStateOf<ChatPicture?>(null) }
    LaunchedEffect(path, animate, maxPx, local) {
        picture = path?.let { if (local) media.localPicture(it, maxPx) else media.picture(it, maxPx, animate) }
        if (picture == ChatPicture.Refused) onRefused()
    }
    when (val p = picture) {
        is ChatPicture.Still -> Image(p.bitmap, contentDescription = contentDescription, modifier = modifier, contentScale = contentScale)
        is ChatPicture.Animated -> PlayingGif(p.drawable, modifier, contentScale)
        ChatPicture.Refused -> TooLargeNote(modifier)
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

/** « Image trop grande pour être affichée »: in the place of a picture the app refuses to draw. */
@Composable
internal fun TooLargeNote(modifier: Modifier = Modifier) {
    androidx.compose.foundation.layout.Box(modifier.testTag("pictureTooLarge"), contentAlignment = androidx.compose.ui.Alignment.Center) {
        androidx.compose.material3.Text(
            androidx.compose.ui.res.stringResource(R.string.chat_image_too_large),
            style = androidx.compose.ui.text.TextStyle(fontSize = 13.sp),
            color = io.selfhostr.plimail.core.designsystem.PlimailTheme.colors.ink2,
            textAlign = androidx.compose.ui.text.style.TextAlign.Center,
            modifier = Modifier.padding(8.dp),
        )
    }
}
