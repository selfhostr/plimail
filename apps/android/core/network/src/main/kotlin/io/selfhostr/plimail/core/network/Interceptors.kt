package io.selfhostr.plimail.core.network

import okhttp3.Interceptor
import okhttp3.Response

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

/** `Authorization: Bearer <device token>` once the device is signed in. Never a cookie (spec: Device tokens). */
class BearerInterceptor(private val current: CurrentServer) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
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
