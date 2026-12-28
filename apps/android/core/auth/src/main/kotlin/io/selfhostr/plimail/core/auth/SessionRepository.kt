package io.selfhostr.plimail.core.auth

import io.selfhostr.plimail.core.network.CurrentServer
import io.selfhostr.plimail.core.network.ServerUrl
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.time.Clock
import javax.inject.Inject
import javax.inject.Singleton

/** Signed in or not, for the whole app. The navigation reads [state]; sign-in and sign-out write it. */
sealed interface AuthState {
    data object SignedOut : AuthState

    /** A session is stored but the Keystore cannot open it now (busy, not ready): kept, tried again. */
    data object Unavailable : AuthState
    data class SignedIn(val session: StoredSession) : AuthState
}

@Singleton
class SessionRepository @Inject constructor(
    private val store: SessionStore,
    private val current: CurrentServer,
    private val clock: Clock = Clock.systemUTC(),
    private val notice: EndedNotice = InMemoryEndedNotice(),
) {
    private val _state = MutableStateFlow<AuthState>(AuthState.SignedOut)
    val state: StateFlow<AuthState> = _state.asStateFlow()
    private val lock = Any()

    init {
        current.onInvalidToken = ::refused
    }

    private val _ended = MutableStateFlow(notice.ended)

    /** The server ended the last session, not the user: the sign-in screen says why it is there, until the next sign-in. */
    val ended: StateFlow<Boolean> = _ended.asStateFlow()

    private var renewing = false

    /** Asks the server again with the token kept now ([DeviceTokenRefresher]), when a refusal may not be of it. */
    @Volatile
    internal var askAgain: (() -> Unit)? = null

    /**
     * The API refused the session to a request that carried [token], on the screen or in the background (a worker, a push,
     * a widget, a share): the session ends, and its mail is erased with it. But when the token is being renewed, or was
     * since that request left, the refusal may be of the old one only: the kept one is asked about first.
     */
    private fun refused(token: String) {
        val sure = synchronized(lock) {
            val now = session ?: return
            (now.token == token && !renewing).also { if (it) end() }
        }
        if (!sure) askAgain?.invoke()
    }

    /** The refused session goes, and the user will be told. */
    internal fun end(): Unit = synchronized(lock) {
        if (session == null) return
        tell(true)
        signOut()
    }

    /** The user's own sign-out: there is nothing to explain, even if the server's refusal came first. */
    internal fun endedByUser() = tell(false)

    private fun tell(ended: Boolean) {
        notice.ended = ended
        _ended.value = ended
    }

    /** The token is being replaced while [block] runs: see [refused]. */
    internal suspend fun <T> whileRenewing(block: suspend () -> T): T {
        synchronized(lock) { renewing = true }
        try {
            return block()
        } finally {
            synchronized(lock) { renewing = false }
        }
    }

    val session: StoredSession? get() = (_state.value as? AuthState.SignedIn)?.session

    /** Reads the stored session at start-up and points the API client at it. */
    fun restore(): Unit = synchronized(lock) {
        val session = try {
            store.read()
        } catch (e: SessionUnavailableException) {
            _state.value = AuthState.Unavailable
            return@synchronized
        }
        val url = session?.let { ServerUrl.parse(it.serverUrl) }
        if (session == null || url == null) {
            _state.value = AuthState.SignedOut
        } else {
            current.set(url, session.token)
            _state.value = AuthState.SignedIn(session)
        }
    }

    fun signedIn(session: StoredSession): Unit = synchronized(lock) {
        val dated = if (session.refreshedAt == null) session.copy(refreshedAt = clock.millis()) else session
        store.write(dated)
        ServerUrl.parse(dated.serverUrl)?.let { current.set(it, dated.token) }
        tell(false)
        _state.value = AuthState.SignedIn(dated)
    }

    /**
     * The token of an `auth.deviceRefresh` answer replaces [old]'s: written to the encrypted store first, then
     * sent by the client. False (nothing changed) when the session moved on meanwhile (signed out, another
     * sign-in): that answer's token is not ours to keep.
     */
    fun tokenRefreshed(old: StoredSession, token: String, expiresAt: String?, at: Long): Boolean = synchronized(lock) {
        if (session != old) return@synchronized false
        val next = old.copy(token = token, expiresAt = expiresAt, refreshedAt = at)
        store.write(next)
        ServerUrl.parse(next.serverUrl)?.let { current.set(it, next.token) }
        _state.value = AuthState.SignedIn(next)
        true
    }

    /** Reads the store again after [AuthState.Unavailable] (coming back to the foreground, "Réessayer"). */
    fun retryIfUnavailable(): Unit = synchronized(lock) {
        if (_state.value is AuthState.Unavailable) restore()
    }

    /** Forgets the token locally. Revoking it on the server (`auth.logout`) is the caller's job, first. */
    fun signOut(): Unit = synchronized(lock) {
        store.clear()
        current.clear()
        _state.value = AuthState.SignedOut
    }
}
