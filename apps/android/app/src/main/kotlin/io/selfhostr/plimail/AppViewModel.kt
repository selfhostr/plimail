package io.selfhostr.plimail

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.models.AuthLogoutRequest
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.feature.maillist.data.MailRepository
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

/** Signed in or not, read once at start from the encrypted store, then followed for the whole app. */
@HiltViewModel
class AppViewModel @Inject constructor(
    private val sessions: SessionRepository,
    private val authApi: AuthApi,
    private val mail: MailRepository,
    private val appLock: AppLock,
) : ViewModel() {
    val auth: StateFlow<AuthState> = sessions.state

    /** The lock screen covers the app (PlimailApplication locks it after `autoLockMinutes` away). */
    val locked: StateFlow<Boolean> = appLock.locked

    init {
        // The session was read in PlimailApplication.onCreate, before the first frame.
        // Signed out (here or elsewhere): the next user must not see this one's mail or lock, even for a frame.
        viewModelScope.launch {
            auth.collect {
                // Not on Unavailable: the session is still there, only unreadable for now.
                if (it is AuthState.SignedOut) {
                    mail.clear()
                    appLock.reset()
                }
            }
        }
    }

    /** "Réessayer" on the unavailable screen: reads the store again, then the lock as on a return. */
    fun retrySession() {
        sessions.retryIfUnavailable()
        appLock.onForeground()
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
