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

    private val refused = AtomicReference<String?>(null)

    /**
     * The server refused the current token while the app was not on the screen: the session stays, and the work of the
     * background stops asking until the app is opened, which sorts it out.
     */
    val waitsForApp: Boolean get() = token.get().let { it != null && it == refused.get() }

    fun refusedInBackground(bearer: String) {
        refused.set(bearer)
    }

    fun set(url: ServerUrl, bearer: String?) {
        server.set(url)
        token.set(bearer)
    }

    /**
     * Called (on an OkHttp thread) when the server answered `401 invalid_token` to a request that carried
     * [bearer]: the token is dead (revoked, expired, reused), the app must sign in again. Set by the session.
     */
    @Volatile
    var onInvalidToken: ((token: String) -> Unit)? = null

    fun clear() {
        server.set(null)
        token.set(null)
    }
}
