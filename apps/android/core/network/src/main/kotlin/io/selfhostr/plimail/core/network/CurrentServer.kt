package io.selfhostr.plimail.core.network

import java.util.concurrent.atomic.AtomicReference
import javax.inject.Inject
import javax.inject.Singleton

/** The server the API calls go to and the device token they carry; set at sign-in, cleared at sign-out. */
@Singleton
class CurrentServer @Inject constructor() {
    private val server = AtomicReference<ServerUrl?>(null)
    private val token = AtomicReference<String?>(null)

    val url: ServerUrl? get() = server.get()
    val bearer: String? get() = token.get()

    fun set(url: ServerUrl, bearer: String?) {
        server.set(url)
        token.set(bearer)
    }

    /**
     * Called (on an OkHttp thread) when the API refused the session (`401`, [isInvalidToken]) to a request that
     * carried this token, the current one or one replaced since. Set by the session, which decides.
     */
    @Volatile
    var onInvalidToken: ((token: String) -> Unit)? = null

    fun clear() {
        server.set(null)
        token.set(null)
    }
}
