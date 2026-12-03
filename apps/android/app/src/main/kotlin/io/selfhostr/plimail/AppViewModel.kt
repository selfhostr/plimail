package io.selfhostr.plimail

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.models.AuthLogoutRequest
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.SessionRepository
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

/** Signed in or not, read once at start from the encrypted store, then followed for the whole app. */
@HiltViewModel
class AppViewModel @Inject constructor(
    private val sessions: SessionRepository,
    private val authApi: AuthApi,
) : ViewModel() {
    val auth: StateFlow<AuthState> = sessions.state

    init {
        sessions.restore()
    }

    /** `auth.logout` with the token revokes the device on the server; the local copy goes either way. */
    fun signOut() {
        viewModelScope.launch {
            try {
                authApi.authLogout(AuthLogoutRequest())
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Offline or already revoked: the token stays listed in Réglages > Sécurité until it idles out.
            }
            sessions.signOut()
        }
    }
}
