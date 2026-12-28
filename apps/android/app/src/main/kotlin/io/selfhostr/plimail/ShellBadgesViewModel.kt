package io.selfhostr.plimail

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.CalendarApi
import io.selfhostr.plimail.api.models.PendingInvitation
import io.selfhostr.plimail.core.network.LiveMail
import io.selfhostr.plimail.core.network.MailNews
import io.selfhostr.plimail.core.network.PushedMail
import io.selfhostr.plimail.core.network.bodyOrThrow
import io.selfhostr.plimail.feature.chat.ChatBadge
import io.selfhostr.plimail.feature.maillist.data.MailRepository
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.launch
import javax.inject.Inject

/**
 * The badges of the bottom bar (iOS `MainView.refreshBadges`): Courrier counts the unread messages of the inboxes
 * (`mail.unreadCounts`, which the mail list also refreshes), Agenda the invitations waiting for an answer.
 */
@HiltViewModel
class ShellBadgesViewModel @Inject constructor(
    private val mail: MailRepository,
    private val calendar: CalendarApi,
    private val chat: ChatBadge,
    private val live: LiveMail,
    private val pushed: PushedMail,
) : ViewModel() {
    val unread: StateFlow<Int?> = mail.unreadTotal

    /** Agenda's badge (still `ShellChrome.todayEvents`): the invitations waiting for an answer. */
    private val _todayEvents = MutableStateFlow(0)
    val todayEvents: StateFlow<Int> = _todayEvents.asStateFlow()

    /** Messagerie's badge: the unread messages of every conversation, as the server counts them. */
    private val _chat = MutableStateFlow(0)
    val chatUnread: StateFlow<Int> = _chat.asStateFlow()

    fun refresh() {
        viewModelScope.launch {
            quietly { mail.refreshUnread() }
            quietly { _chat.value = chat.unreadTotal() }
            // As iOS 0.1.17: the invitations waiting for an answer, the number on the agenda's bell too.
            quietly {
                val invitations = calendar.calendarListInvitations().bodyOrThrow().invitations
                _todayEvents.value = invitations.count { it.status == PendingInvitation.Status.NEEDS_ACTION }
            }
        }
    }

    /**
     * While the app is in front: the server's socket stays open whatever screen shows (opened and closed with each of them,
     * it would connect again at every step), and Courrier's badge follows the mail that comes, one read for a burst.
     */
    suspend fun follow() = coroutineScope {
        val asked = Channel<Unit>(Channel.CONFLATED)
        launch { merge(live.news(), pushed.news).collect { if (it is MailNews.Arrived && it.inInbox) asked.trySend(Unit) } }
        for (ask in asked) {
            quietly { mail.refreshUnread() }
            delay(GAP_MS)
        }
    }

    // A badge that cannot be read keeps its last value: the screens report their own failures.
    private suspend fun quietly(block: suspend () -> Unit) {
        try {
            block()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
        }
    }

    private companion object {
        const val GAP_MS = 5_000L
    }
}
