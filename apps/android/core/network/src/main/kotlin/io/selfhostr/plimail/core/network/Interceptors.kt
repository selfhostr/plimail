package io.selfhostr.plimail.core.network

import okhttp3.Interceptor
import okhttp3.RequestBody
import okhttp3.Response
import okio.BufferedSink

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
 * Files the site serves to anyone (the animated emoji under `/emoji-anim/`): they carry no session token, and a redirect
 * is refused (a login page in front of the site must not be followed, nor read as a file).
 */
fun isPublicPath(url: okhttp3.HttpUrl): Boolean = url.pathSegments.contains("emoji-anim")

/** A redirect on a public file: refused, the file is then missing for now. */
class RedirectRefusedException : java.io.IOException("Redirect refused for a public file")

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
 * `accounts.create` is sent once: OkHttp sends a request again by itself when a kept connection drops before the answer,
 * even one the server already acted on, and the server takes the same address twice. The caller sees the failure instead.
 */
class SentOnceInterceptor : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val body = request.body
        if (request.method != "POST" || body == null || !request.url.encodedPath.endsWith("/api/accounts")) return chain.proceed(request)
        val once = object : RequestBody() {
            override fun contentType() = body.contentType()
            override fun contentLength() = body.contentLength()
            override fun writeTo(sink: BufferedSink) = body.writeTo(sink)
            override fun isOneShot() = true
        }
        return chain.proceed(request.newBuilder().post(once).build())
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
 * A `401 invalid_token` (specs/api/auth.md#device-tokens: revoked, past its lifetime, a replaced token reused)
 * to a request sent with the current token tells [CurrentServer.onInvalidToken]. An answer to an older token
 * (one replaced by a refresh, still in flight) says nothing about the current one and is ignored.
 */
class InvalidTokenInterceptor(private val current: CurrentServer) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val response = chain.proceed(request)
        if (response.code != 401) return response
        val sent = request.header("Authorization")?.removePrefix("Bearer ")?.takeIf { it.startsWith("plmd_") } ?: return response
        if (sent != current.bearer) return response
        val invalid = response.header("WWW-Authenticate")?.contains("invalid_token") == true ||
            runCatching { response.peekBody(4096).string().contains("\"invalid_token\"") }.getOrDefault(false)
        if (invalid) current.onInvalidToken?.invoke(sent)
        return response
    }
}
