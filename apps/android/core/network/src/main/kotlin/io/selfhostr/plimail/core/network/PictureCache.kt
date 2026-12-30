package io.selfhostr.plimail.core.network

import okhttp3.Cache
import okhttp3.Call
import okhttp3.Dispatcher
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.File
import java.io.IOException
import java.util.concurrent.atomic.AtomicInteger

/**
 * The pictures the server lets the phone keep (the senders' icons, the chat's photos and images, the thumbnails), on disk
 * in [directory], [maxBytes] at most, the least used leaving first. Each lives as long as the server said
 * (`Cache-Control`), then is asked again by its ETag. Only answers that are images enter, never a voice note or a file, nor
 * the images of a mail's body. The folder is private to the app and out of the backups, as the mail kept beside it.
 *
 * They belong to the session: [clear] is part of the erase at its end (`MailRepository.clear`).
 */
class PictureCache(private val directory: File, maxBytes: Long = MAX_BYTES) {
    private val cache = Cache(directory, maxBytes)
    private val turn = AtomicInteger()

    /** Of its own, so that an erase stops the pictures on their way and nothing else. */
    private val dispatcher = Dispatcher()

    /** Sends the pictures through the cache, every other request to [client] as it is. */
    fun over(client: OkHttpClient): Call.Factory {
        val pictures = client.newBuilder().dispatcher(dispatcher).cache(cache)
            .addInterceptor(OfThisSession())
            .addNetworkInterceptor(ImagesOnly)
            .build()
        return Call.Factory { request -> (if (isPicture(request)) pictures else client).newCall(request) }
    }

    /** Forgets every picture. What is still being received is not kept. Blocking. */
    fun clear() {
        turn.incrementAndGet()
        dispatcher.cancelAll()
        try {
            cache.evictAll()
        } catch (e: IOException) {
            // A full disk: the files still go.
            directory.listFiles()?.forEach { it.delete() }
            throw e
        }
    }

    /**
     * An answer of the session before the last [clear] is not handed on. One whose copy was being written then lost it with
     * the others; one that began to be written after is closed here, and what closing it may have completed goes too.
     */
    private inner class OfThisSession : Interceptor {
        override fun intercept(chain: Interceptor.Chain): Response {
            val mine = turn.get()
            val response = chain.proceed(chain.request())
            if (mine == turn.get()) return response
            response.close()
            cache.evictAll()
            throw IOException("another session")
        }
    }

    private object ImagesOnly : Interceptor {
        override fun intercept(chain: Interceptor.Chain): Response {
            val response = chain.proceed(chain.request())
            val body = response.body
            val image = body?.contentType()?.type == "image" && body.contentLength() <= MAX_PICTURE
            // 304: the picture is here already, only its date moves.
            if (image || response.code == 304) return response
            return response.newBuilder().header("Cache-Control", "no-store").build()
        }
    }

    /** Forgets the pictures of the chat's conversation [id], deleted or left. Blocking. */
    fun forgetConversation(id: String) {
        val kept = cache.urls()
        while (kept.hasNext()) {
            // …/api/chat/conversations/{id}/…
            val path = kept.next().toHttpUrlOrNull()?.pathSegments ?: continue
            if (path.zipWithNext().any { it.first == "conversations" && it.second == id }) kept.remove()
        }
    }

    /**
     * Once: the images of the avatar decorations an earlier version kept here (their licence does not allow them any more).
     * Blocking.
     */
    fun forgetDecorations() {
        val done = File(directory, "no-decorations")
        if (done.exists()) return
        val kept = cache.urls()
        while (kept.hasNext()) {
            // …/api/chat/decorations/images/{file}, behind the server's own path if it has one.
            val path = kept.next().toHttpUrlOrNull()?.pathSegments ?: continue
            if (path.size >= 4 && path[path.size - 3] == "decorations" && path[path.size - 2] == "images") kept.remove()
        }
        directory.mkdirs()
        done.createNewFile()
    }

    /**
     * Forgets the thumbnails of the attachments of the messages [gone] names, by id: deleted, or of an account that left.
     * Blocking.
     */
    fun forgetThumbnails(gone: (messageId: String) -> Boolean) {
        val kept = cache.urls()
        while (kept.hasNext()) {
            // …/mail/messages/{id}/attachments/{part}/thumbnail
            val path = kept.next().toHttpUrlOrNull()?.pathSegments ?: continue
            if (path.last() == "thumbnail" && path.size >= 5 && path[path.size - 5] == "messages" && gone(path[path.size - 4])) kept.remove()
        }
    }

    companion object {
        /** In the app's cache folder. */
        const val FOLDER = "pictures"
        const val MAX_BYTES = 40L * 1024 * 1024
        private const val MAX_PICTURE = 5L * 1024 * 1024

        internal fun isPicture(request: Request): Boolean = request.method == "GET" && isPicture(request.url)

        /** On the paths of the API, before the server's own is put in front. */
        private fun isPicture(url: HttpUrl): Boolean {
            val path = url.pathSegments
            if (path.getOrNull(0) != "api") return false
            return when (path.getOrNull(1)) {
                "sender-favicons" -> path.size == 3
                "mail" -> path.last() == "thumbnail"
                "chat" -> when (path.getOrNull(2)) {
                    "photos" -> true
                    "gifs" -> path.getOrNull(3) == "media"
                    "conversations" -> path.size == 6 && path[4] == "attachments" || path.last() == "image"
                    else -> false
                }
                else -> false
            }
        }
    }
}
