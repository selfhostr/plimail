package io.selfhostr.plimail

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.models.AuthLogoutRequest
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.KeptMoves
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.network.NetworkMonitor
import io.selfhostr.plimail.core.network.bodyOrThrow
import io.selfhostr.plimail.core.ui.TimeFormat
import io.selfhostr.plimail.core.ui.TimeFormatStore
import io.selfhostr.plimail.core.ui.share.ShareStore
import io.selfhostr.plimail.core.ui.share.SharedItem
import io.selfhostr.plimail.core.push.PushRegistrar
import io.selfhostr.plimail.feature.agenda.AgendaOpenRequests
import io.selfhostr.plimail.feature.agenda.EventToOpen
import io.selfhostr.plimail.core.auth.shareOwner
import io.selfhostr.plimail.feature.compose.MailtoLink
import io.selfhostr.plimail.feature.maillist.data.MailRepository
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import javax.inject.Inject

/** Signed in or not, read once at start from the encrypted store, then followed for the whole app. */
@HiltViewModel
class AppViewModel @Inject constructor(
    private val sessions: SessionRepository,
    private val authApi: AuthApi,
    private val mail: MailRepository,
    private val appLock: AppLock,
    private val push: PushRegistrar,
    network: NetworkMonitor,
    private val clock: TimeFormatStore,
    private val agendaRequests: AgendaOpenRequests,
    private val shares: ShareStore,
    private val moves: KeptMoves,
) : ViewModel() {
    val auth: StateFlow<AuthState> = sessions.state

    /** No network: the « Hors ligne » banner over the app, the lists show what the phone kept. */
    val online: StateFlow<Boolean> = network.online

    /** The lock screen covers the app (PlimailApplication locks it after `autoLockMinutes` away). */
    val locked: StateFlow<Boolean> = appLock.locked

    /** Réglages > Apparence > Format de l'heure: the clock of every time in Mail and Agenda. */
    val timeFormat: StateFlow<TimeFormat> = clock.format

    private val _starting = MutableStateFlow(sessions.state.value is AuthState.SignedIn)

    /**
     * Signed in at launch: the start-up screen (the splash's icon and a spinner) until the accounts are known,
     * from the phone's copy or the server, or [STARTUP_MAX_MS] at most (offline with nothing kept: the inbox says so).
     */
    val starting: StateFlow<Boolean> = _starting.asStateFlow()

    init {
        if (_starting.value) {
            viewModelScope.launch {
                withTimeoutOrNull(STARTUP_MAX_MS) { combine(auth, mail.accounts) { a, accounts -> a !is AuthState.SignedIn || accounts != null }.first { it } }
                _starting.value = false
            }
        }
    }

    init {
        // The session was read in PlimailApplication.onCreate, before the first frame.
        // What a sign-out erases is in ForgetPerson, with or without a screen.
        viewModelScope.launch {
            auth.collect {
                // Not on Unavailable: the session is still there, only unreadable for now.
                // The account's clock, as iOS reads it with the accounts; unreadable, the one kept stays.
                if (it is AuthState.SignedIn) refreshTimeFormat()
            }
        }
    }

    private fun refreshTimeFormat() {
        viewModelScope.launch {
            try {
                clock.set(TimeFormat.of(authApi.authGetPreferences().bodyOrThrow().timeFormat?.value))
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
            }
        }
    }

    /** "Réessayer" on the unavailable screen: reads the store again, then the lock as on a return. */
    fun retrySession() {
        sessions.retryIfUnavailable()
        appLock.onForeground()
    }

    private val _movesAtStake = MutableStateFlow(0)

    /** « Se déconnecter » with the session unreadable would lose so many moves: the person decides. */
    val movesAtStake: StateFlow<Int> = _movesAtStake.asStateFlow()

    /** [signOut], unless something being moved would be lost: with the session unreadable, nothing can be sent to end it. */
    fun askSignOut() {
        viewModelScope.launch {
            val left = moves.countAtStake()
            if (left == 0) signOut() else _movesAtStake.value = left
        }
    }

    fun stay() {
        _movesAtStake.value = 0
    }

    /** `auth.logout` with the token revokes the device on the server; the local copy goes either way. */
    fun signOut() {
        stay()
        val owner = owner()
        shares.erase(owner)
        viewModelScope.launch {
            // Offline or already revoked: the token stays listed in Réglages > Sécurité until it idles out.
            // [last]: shared since, while the server answered.
            appLock.leave(PUSH_SIGN_OUT_MS + LOGOUT_MS, last = { shares.erase(owner) }) {
                // While the token still works; the logout would drop the install anyway, not the relay entry.
                withTimeoutOrNull(PUSH_SIGN_OUT_MS) { push.signOut() }
                authApi.authLogout(AuthLogoutRequest())
            }
        }
    }

    private val _openMessage = MutableStateFlow<String?>(null)

    /** A message to open, from a tapped notification; the NavHost opens it, then [messageOpened]. */
    val openMessage: StateFlow<String?> = _openMessage.asStateFlow()

    fun openMessage(id: String) {
        _openMessage.value = id
    }

    fun messageOpened() {
        _openMessage.value = null
    }

    private val _openChat = MutableStateFlow<ChatOpening?>(null)

    /** A conversation to open, from a tapped chat notification; the NavHost opens it, then [chatOpened]. */
    val openChat: StateFlow<ChatOpening?> = _openChat.asStateFlow()

    fun openChat(id: String, name: String) {
        _openChat.value = ChatOpening(id, name)
    }

    fun chatOpened() {
        _openChat.value = null
    }

    private val _openAgenda = MutableStateFlow(false)

    /** The Agenda to show, from a tapped widget; the NavHost opens the tab, then [agendaOpened]. */
    val openAgenda: StateFlow<Boolean> = _openAgenda.asStateFlow()

    fun openAgenda() {
        _openAgenda.value = true
    }

    /** A tapped reminder: the Agenda tab, which then shows the event. */
    fun openEvent(event: EventToOpen) {
        agendaRequests.open(event)
        _openAgenda.value = true
    }

    fun agendaOpened() {
        _openAgenda.value = false
    }

    private val _openCall = MutableStateFlow(false)

    /** A tap on the call's notification: the NavHost opens the call screen, then [callOpened]. */
    val openCall: StateFlow<Boolean> = _openCall.asStateFlow()

    fun openCall() {
        _openCall.value = true
    }

    fun callOpened() {
        _openCall.value = false
    }

    private val _pendingMailto = MutableStateFlow<MailtoLink?>(null)

    /**
     * A `mailto:` link the phone handed to the app: it waits here (through a rotation, the lock, the sign-in) until
     * the NavHost can show the composer, then [mailtoOpened]. It only ever opens the composer.
     */
    val pendingMailto: StateFlow<MailtoLink?> = _pendingMailto.asStateFlow()

    fun openMailto(link: MailtoLink) {
        _pendingMailto.value = link
    }

    fun mailtoOpened() {
        _pendingMailto.value = null
    }

    /**
     * What other apps shared, by id, whose screen is still to show: after the unlock or the sign-in, or again when it was
     * left unfinished. Read from the ShareStore, so also when the app is closed meanwhile (a day at most); signed in, only
     * the shares of this account. The NavHost opens the first one once [takeShare] says it may.
     */
    val pendingShares: StateFlow<List<String>> = combine(shares.items, auth) { items, state -> items.toOpen(state) }
        .stateIn(viewModelScope, SharingStarted.Eagerly, shares.items.value.toOpen(auth.value))

    /** Signed out: something waits for a sign-in. */
    val sharesWait: StateFlow<Boolean> = combine(shares.items, auth) { items, state -> state is AuthState.SignedOut && items.isNotEmpty() }
        .stateIn(viewModelScope, SharingStarted.Eagerly, false)

    /** The share screen is about to open on [id]: false when it is gone or belongs to someone else. */
    fun takeShare(id: String): Boolean = owner()?.let { shares.open(id, it) } == true

    /** Screens of shares that went away unfinished: they open again. */
    fun reopenShares(ids: List<String>) = shares.reopen(ids)

    private fun owner(): String? = auth.value.shareOwner

    private companion object {
        const val PUSH_SIGN_OUT_MS = 5_000L
        const val LOGOUT_MS = 5_000L

        /** The app opens within 3 seconds whatever the network does (specs/mobile-offline.md). */
        const val STARTUP_MAX_MS = 2_000L
    }
}

/** The ids of the shares to show to whoever [state] says is there. */
internal fun List<SharedItem>.toOpen(state: AuthState): List<String> =
    filter { it.toOpen && it.outgoing == null && (it.owner == null || it.owner == state.shareOwner) }.map { it.id }

/** The conversation a chat notification names; its kind is read from the server when the thread opens. */
data class ChatOpening(val id: String, val name: String)
