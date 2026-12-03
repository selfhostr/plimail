package io.selfhostr.plimail.feature.mailread

import io.selfhostr.plimail.core.network.ServerUrlInterceptor
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.InputStream
import javax.inject.Inject

/** An image the proxy answered, for the WebView. */
class ProxiedImage(val mimeType: String, val stream: InputStream)

/**
 * The only loads a message body may make. The document is loaded with [ServerUrlInterceptor.PLACEHOLDER_BASE]
 * as its base, so the image proxy URLs the server writes (`/api/mail/messages/<id>/image?u=...`, spec
 * mail.getBody) resolve to that host; they are fetched here with the app's client (server and device token),
 * never by the WebView. Everything else (a remote image, a font, a stylesheet, another route) is refused.
 */
class BodyResources @Inject constructor(private val client: OkHttpClient) {
    private val base = ServerUrlInterceptor.PLACEHOLDER_BASE.toHttpUrl()

    fun isAllowed(messageId: String, url: String): Boolean {
        val u = url.toHttpUrlOrNull() ?: return false
        if (u.scheme != base.scheme || u.host != base.host || u.port != base.port) return false
        val segments = u.pathSegments
        return segments.size == 5 && segments[0] == "api" && segments[1] == "mail" && segments[2] == "messages" &&
            segments[3].equals(messageId, ignoreCase = true) && segments[4] == "image" &&
            !u.queryParameter("u").isNullOrEmpty()
    }

    /** The proxied image, or null when [url] is not allowed or the proxy refused it. Blocking: call off the main thread. */
    fun fetch(messageId: String, url: String): ProxiedImage? {
        if (!isAllowed(messageId, url)) return null
        val response = runCatching { client.newCall(Request.Builder().url(url).build()).execute() }.getOrNull() ?: return null
        val body = response.body
        val type = body?.contentType()
        if (!response.isSuccessful || body == null || type?.type != "image") {
            response.close()
            return null
        }
        return ProxiedImage("${type.type}/${type.subtype}", body.byteStream())
    }
}
