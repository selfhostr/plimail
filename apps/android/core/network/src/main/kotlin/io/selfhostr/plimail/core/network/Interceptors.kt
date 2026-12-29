package io.selfhostr.plimail.core.network

import java.util.Locale
import okhttp3.ConnectionPool
import okhttp3.Interceptor
import okhttp3.RequestBody
import okhttp3.Response
import okio.BufferedSink
import java.util.concurrent.atomic.AtomicLong

/**
 * The generated client is built once against [PLACEHOLDER_BASE]; this sends each call to the current server
 * instead (scheme, host, port, and the server's path in front of `/api/...`).
 */
class ServerUrlInterceptor(private val current: CurrentServer) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val server = current.url?.url ?: throw NoServerException()
        val prefix = server.encodedPathSegments.filter { it.isNotEmpty() }
        val builder = request.url.newBuilder().scheme(server.scheme).host(server.host).port(server.port)
        if (prefix.isNotEmpty()) {
            builder.encodedPath("/")
            (prefix + request.url.encodedPathSegments).forEach { builder.addEncodedPathSegment(it) }
        }
        return chain.proceed(request.newBuilder().url(builder.build()).build())
    }

    companion object {
        const val PLACEHOLDER_BASE = "http://plimail.invalid/"
    }
}

/** No server chosen yet: a call was made before sign-in. */
class NoServerException : java.io.IOException("No Plimail server is set")

/**
 * Every write carries `X-Requested-With` (specs/api.md#csrf): the server refuses a mutating request without it
 * unless a device token is attached. The QR pairing calls (`auth.qrPairClaim`, `auth.qrPairExchange`) are sent
 * before any token exists, so without it they get `403` and the screen says the server failed.
 */
class RequestedWithInterceptor : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        if (request.header("X-Requested-With") != null) return chain.proceed(request)
        return chain.proceed(request.newBuilder().header("X-Requested-With", "Plimail").build())
    }
}

/**
 * A phone that speaks none of the app's four languages reads English: the server is asked for English too (the mails
 * and pages it writes itself). Nothing is added for the four, the server's own choice stands.
 */
class AcceptLanguageInterceptor : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        if (Locale.getDefault().language in setOf("fr", "en", "de", "it")) return chain.proceed(request)
        return chain.proceed(request.newBuilder().header("Accept-Language", "en").build())
    }
}

/**
 * Files the site serves to anyone (the animated emoji under `/emoji-anim/`): they carry no session token, and a redirect
 * is refused (a login page in front of the site must not be followed, nor read as a file).
 */
fun isPublicPath(url: okhttp3.HttpUrl): Boolean = url.pathSegments.contains("emoji-anim")

/** A redirect that must not be followed: to the caller, no server (a public file is then missing for now). */
class RedirectRefusedException : java.io.IOException("Redirect refused")

/** Network interceptor: a redirect answer to a public file is an error, never followed. */
class PublicNoRedirectInterceptor : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val response = chain.proceed(chain.request())
        if (isPublicPath(chain.request().url) && response.isRedirect) {
            response.close()
            throw RedirectRefusedException()
        }
        return response
    }
}

/**
 * Network interceptor: a redirect stays on the server it came from. Another host (the sign-in page of a Wi-Fi, a proxy)
 * gets nothing of the request, neither its token nor its body, and what it would answer is not the server's. The same
 * host may move http to https, nothing else. A socket skips the network interceptors: see [PlimailHttp.socketClient].
 */
class SameHostRedirectInterceptor : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val response = chain.proceed(chain.request())
        if (!response.isRedirect) return response
        val from = chain.request().url
        val to = response.header("Location")?.let(from::resolve)
        if (to != null && staysHome(from, to)) return response
        response.close()
        throw RedirectRefusedException()
    }

    private fun staysHome(from: okhttp3.HttpUrl, to: okhttp3.HttpUrl): Boolean =
        to.host == from.host && ((to.scheme == from.scheme && to.port == from.port) || (from.scheme == "http" && to.scheme == "https"))
}

/**
 * A `POST` is written once: OkHttp sends a request again by itself when the connection drops before the answer, even one the
 * server already acted on, and each time makes another draft, event, contact, account. The caller sees the failure
 * instead, and looks before it asks again where that matters. What may be sent twice for the same result still is
 * ([repeats]). `PUT`, `PATCH` and `DELETE` say what is to be, not what to add: they are left alone.
 *
 * Written once, it must not go out on a connection that a router or a proxy forgot while it slept: nothing says so before
 * the request is lost on it. After [SLEPT_MS] without an answer it takes a new one ([connections]). By the clock of the
 * day ([now]): the one OkHttp ages its connections by stands still while the phone sleeps.
 */
class SentOnceInterceptor(private val connections: ConnectionPool, private val now: () -> Long) : Interceptor {
    private val lastAnswer = AtomicLong(0)

    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val body = request.body
        if (request.method != "POST" || body == null || repeats(request)) return answered(chain, request)
        // Only connections nobody uses at this moment are closed.
        if (now() - lastAnswer.get() !in 0..SLEPT_MS) connections.evictAll()
        return answered(chain, if (body.isOneShot()) request else request.newBuilder().post(OnceBody(body)).build())
    }

    private fun answered(chain: Interceptor.Chain, request: okhttp3.Request): Response =
        chain.proceed(request).also { lastAnswer.set(now()) }

    /** Sent again only to where a redirect of the server points: it did nothing with it then ([Redirected]). */
    private class OnceBody(private val body: RequestBody) : RequestBody() {
        @Volatile
        var redirected = false

        override fun contentType() = body.contentType()
        override fun contentLength() = body.contentLength()
        override fun writeTo(sink: BufferedSink) = body.writeTo(sink)
        override fun isOneShot() = !redirected
    }

    /** The network side of [SentOnceInterceptor]: whether the last answer was a redirect. */
    object Redirected : Interceptor {
        override fun intercept(chain: Interceptor.Chain): Response {
            val body = chain.request().body as? OnceBody
            body?.redirected = false
            return chain.proceed(chain.request()).also { body?.redirected = it.isRedirect }
        }
    }

    private fun repeats(request: okhttp3.Request) =
        REPEATED.any { request.url.encodedPath.endsWith(it) } ||
            (request.header("X-Idempotency-Key") != null && request.url.encodedPath.endsWith(KEYED))

    private companion object {
        const val SLEPT_MS = 5_000L

        /**
         * Its key is known to every server. Not so the key of a creation (event, contact), which an older one ignores: only
         * [CreateOnce] sends those again, after it asked the server.
         */
        const val KEYED = "/api/mail/send"

        val REPEATED = listOf(
            // Its body has a key of its own (`clientKey`).
            "/api/mail/scheduled",
            // They set a state, or only ask.
            "/api/mail/messages/bulk-read", "/api/mail/messages/bulk-star", "/api/mail/mark-all-read",
            "/api/accounts/autodiscover", "/api/accounts/test",
        )
    }
}

/** `Authorization: Bearer <device token>` once the device is signed in. Never a cookie (spec: Device tokens). */
class BearerInterceptor(private val current: CurrentServer) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        if (isPublicPath(chain.request().url)) return chain.proceed(chain.request())
        val token = current.bearer ?: return chain.proceed(chain.request())
        val request = chain.request().newBuilder().header("Authorization", "Bearer $token").build()
        return chain.proceed(request)
    }
}

/**
 * A `401` of the API on the session ([isInvalidToken], specs/api/auth.md#device-tokens: revoked, past its lifetime, a
 * replaced token reused) tells [CurrentServer.onInvalidToken] which token was refused: it may no longer be the current
 * one, replaced while the request was on its way. The API always says it in its JSON body: the header alone may come from
 * a proxy.
 */
class InvalidTokenInterceptor(private val current: CurrentServer) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val response = chain.proceed(request)
        if (response.code != 401) return response
        val sent = request.header("Authorization")?.removePrefix("Bearer ")?.takeIf { it.startsWith("plmd_") } ?: return response
        val payload = runCatching { errorPayload(response.peekBody(4096).string()) }.getOrNull()
        if (payload.isInvalidToken) current.onInvalidToken?.invoke(sent)
        return response
    }
}
