package io.selfhostr.plimail.core.network

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * The address of a Plimail server as the user typed it, normalised: `https` when no scheme is given, no
 * query or fragment, no trailing slash. A path is kept (a server behind `https://host/plimail`).
 */
@JvmInline
value class ServerUrl private constructor(val url: HttpUrl) {
    override fun toString(): String = url.toString().trimEnd('/')

    companion object {
        /** Null when [input] is not an http(s) address. Plain `http` is accepted only for the local
         * addresses of a development server. */
        fun parse(input: String): ServerUrl? {
            val trimmed = input.trim()
            if (trimmed.isEmpty() || trimmed.any { it.isWhitespace() }) return null
            val withScheme = if ("://" in trimmed) trimmed else "https://$trimmed"
            val url = withScheme.toHttpUrlOrNull() ?: return null
            if (url.scheme == "http" && !isLocal(url.host)) return null
            val clean = url.newBuilder().query(null).fragment(null).username("").password("").build()
            return ServerUrl(clean)
        }

        /** The hosts `res/xml/network_security_config.xml` lets the app reach in clear text (dev, emulator). */
        private fun isLocal(host: String): Boolean = host == "localhost" || host == "10.0.2.2" || host == "127.0.0.1"
    }
}
