package io.selfhostr.plimail.feature.maillist.data

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import io.selfhostr.plimail.api.endpoints.SenderFaviconsApi
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.math.max

/** The answer to one favicon request (iOS `SenderFaviconResult`). */
sealed interface FaviconResult {
    class Image(val bytes: ByteArray) : FaviconResult

    /** The server has no icon for the domain (404) or refuses it (400): not worth asking again this session. */
    data object Missing : FaviconResult

    /**
     * Not known now: a network failure or timeout, a 429 or 5xx, or a 404 the server marks as transient
     * (`X-Favicon-Miss: transient`). Worth asking again later.
     */
    data object Unavailable : FaviconResult

    companion object {
        fun of(status: Int, missHeader: String?, bytes: ByteArray): FaviconResult = when (status) {
            200 -> if (bytes.isEmpty()) Missing else Image(bytes)
            400 -> Missing
            404 -> if (missHeader.equals("transient", ignoreCase = true)) Unavailable else Missing
            else -> Unavailable
        }
    }
}

/**
 * What the app remembers of the domains whose icon it could not show (iOS `FaviconMisses`): a definitive miss for the
 * session, a failure only until a retry delay has passed, 1 minute after the first failure, then 10 minutes.
 */
class FaviconMisses {
    private val missing = HashSet<String>()
    private val failures = HashMap<String, Pair<Int, Long>>()

    /** null: the domain may be asked now. Else the milliseconds to wait, [Long.MAX_VALUE] for a definitive miss. */
    fun wait(domain: String, nowMs: Long): Long? {
        if (domain in missing) return Long.MAX_VALUE
        val (_, retryAt) = failures[domain] ?: return null
        val left = retryAt - nowMs
        return if (left > 0) left else null
    }

    fun record(result: FaviconResult, domain: String, nowMs: Long) {
        when (result) {
            is FaviconResult.Image -> failures.remove(domain)
            FaviconResult.Missing -> {
                failures.remove(domain)
                missing += domain
            }
            FaviconResult.Unavailable -> {
                val count = (failures[domain]?.first ?: 0) + 1
                val delay = RETRY_DELAYS_MS[minOf(count, RETRY_DELAYS_MS.size) - 1]
                failures[domain] = count to nowMs + delay
            }
        }
    }

    companion object {
        val RETRY_DELAYS_MS = listOf(60_000L, 600_000L)
    }
}

/**
 * The domain to ask an icon for, or null when the sender is a person on a mail provider or the address has no real
 * domain (the web's `faviconDomain`, which the server's checks mirror).
 */
fun faviconDomain(email: String?): String? {
    val at = email?.lastIndexOf('@') ?: return null
    if (at < 0) return null
    val domain = email.substring(at + 1).trim().lowercase()
    val labels = domain.split('.')
    if (labels.size < 2 || labels.last().length < 2 || labels.any { it.isEmpty() }) return null
    if (!domain.all { it in 'a'..'z' || it in '0'..'9' || it == '.' || it == '-' }) return null
    if (labels.last() in RESERVED || domain.endsWith(".home.arpa")) return null
    return if (domain in PERSONAL_PROVIDERS) null else domain
}

private val RESERVED = setOf(
    "localhost", "local", "localdomain", "internal", "intranet", "lan", "home", "corp", "invalid", "test",
    "example", "onion", "arpa",
)

private val PERSONAL_PROVIDERS = setOf(
    "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "hotmail.fr", "live.com", "msn.com",
    "yahoo.com", "yahoo.fr", "icloud.com", "me.com", "mac.com", "proton.me", "protonmail.com", "pm.me",
    "gmx.ch", "gmx.net", "gmx.de", "gmx.fr", "bluewin.ch", "orange.fr", "free.fr", "laposte.net",
    "wanadoo.fr", "sfr.fr", "aol.com", "mail.com", "fastmail.com", "tutanota.com", "tuta.io",
    "infomaniak.com", "ik.me",
)

/** Where a row gets its sender's icon; null in previews and screenshots, which draw the initial. */
interface FaviconSource {
    /** The icon at once if it is in memory. */
    fun cached(domain: String): ImageBitmap?

    suspend fun image(domain: String): ImageBitmap?

    /** null when the domain may be asked now, else the milliseconds to wait ([Long.MAX_VALUE]: never). */
    suspend fun waitMs(domain: String): Long?
}

/** Twice what an avatar shows on the densest screens. */
private const val MAX_ICON_PX = 256

/**
 * The icon, close to [MAX_ICON_PX] at most: the sender chooses it, and a file of a few KB may hold thousands of pixels a
 * side, which no canvas draws. Null when it cannot be read.
 */
internal fun decodeIcon(bytes: ByteArray): Bitmap? = try {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    var sample = 1
    while (max(bounds.outWidth, bounds.outHeight) / sample > 2 * MAX_ICON_PX) sample *= 2
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
} catch (_: RuntimeException) {
    null
} catch (_: OutOfMemoryError) {
    null
}

/**
 * The icons of the session (iOS `FaviconCache`): images kept in memory, misses remembered by [FaviconMisses]. One
 * request per domain at a time, and at most four at once: the server fetches four misses per user at a time. A fetch
 * is not tied to the row that asked: a row scrolled away does not cancel it, so its answer is kept.
 */
@Singleton
class FaviconCache @Inject constructor(private val api: SenderFaviconsApi) : FaviconSource {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val images = LruCache<String, ImageBitmap>(MAX_IMAGES)
    private val misses = FaviconMisses()
    private val inflight = HashMap<String, Deferred<ImageBitmap?>>()
    private val slots = Semaphore(MAX_CONCURRENT)
    private val lock = Mutex()

    override fun cached(domain: String): ImageBitmap? = images.get(domain)

    override suspend fun image(domain: String): ImageBitmap? {
        images.get(domain)?.let { return it }
        val task = lock.withLock {
            inflight[domain] ?: run {
                if (misses.wait(domain, now()) != null) return null
                scope.async { fetch(domain) }.also { inflight[domain] = it }
            }
        }
        return task.await()
    }

    override suspend fun waitMs(domain: String): Long? =
        lock.withLock { if (images.get(domain) != null) null else misses.wait(domain, now()) }

    private suspend fun fetch(domain: String): ImageBitmap? {
        var result = slots.withPermit { request(domain) }
        var decoded: ImageBitmap? = null
        if (result is FaviconResult.Image) {
            decoded = decodeIcon(result.bytes)?.asImageBitmap()
            if (decoded == null) result = FaviconResult.Missing
        }
        lock.withLock {
            misses.record(result, domain, now())
            decoded?.let { images.put(domain, it) }
            inflight.remove(domain)
        }
        return decoded
    }

    private suspend fun request(domain: String): FaviconResult = try {
        val res = api.senderFaviconsGet(domain)
        val bytes = res.body()?.use { it.bytes() } ?: ByteArray(0)
        res.errorBody()?.close()
        FaviconResult.of(res.code(), res.headers()["X-Favicon-Miss"], bytes)
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        FaviconResult.Unavailable
    }

    /** Another account: which senders it heard from is not kept. */
    fun clear() = images.evictAll()

    private fun now() = System.currentTimeMillis()

    private companion object {
        const val MAX_CONCURRENT = 4
        const val MAX_IMAGES = 400
    }
}
