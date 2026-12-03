package io.selfhostr.plimail.core.auth

import io.selfhostr.plimail.core.network.CurrentServer
import io.selfhostr.plimail.core.network.ServerUrl
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import javax.inject.Inject
import javax.inject.Singleton

/** Signed in or not, for the whole app. The navigation reads [state]; sign-in and sign-out write it. */
sealed interface AuthState {
    data object SignedOut : AuthState
    data class SignedIn(val session: StoredSession) : AuthState
}

@Singleton
class SessionRepository @Inject constructor(
    private val store: SessionStore,
    private val current: CurrentServer,
) {
    private val _state = MutableStateFlow<AuthState>(AuthState.SignedOut)
    val state: StateFlow<AuthState> = _state.asStateFlow()

    /** Reads the stored session at start-up and points the API client at it. */
    fun restore() {
        val session = store.read()
        val url = session?.let { ServerUrl.parse(it.serverUrl) }
        if (session == null || url == null) {
            _state.value = AuthState.SignedOut
            return
        }
        current.set(url, session.token)
        _state.value = AuthState.SignedIn(session)
    }

    fun signedIn(session: StoredSession) {
        store.write(session)
        ServerUrl.parse(session.serverUrl)?.let { current.set(it, session.token) }
        _state.value = AuthState.SignedIn(session)
    }

    /** Forgets the token locally. Revoking it on the server (`auth.logout`) is the caller's job, first. */
    fun signOut() {
        store.clear()
        current.clear()
        _state.value = AuthState.SignedOut
    }
}
