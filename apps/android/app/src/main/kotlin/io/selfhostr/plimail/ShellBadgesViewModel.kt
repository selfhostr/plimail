package io.selfhostr.plimail

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.CalendarApi
import io.selfhostr.plimail.core.network.bodyOrThrow
import io.selfhostr.plimail.feature.maillist.data.MailRepository
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.ZoneId
import javax.inject.Inject

/**
 * The badges of the bottom bar (iOS `MainView.refreshBadges`): Courrier counts the unread messages of the inboxes
 * (`mail.unreadCounts`, which the mail list also refreshes), Agenda today's events.
 */
@HiltViewModel
class ShellBadgesViewModel @Inject constructor(
    private val mail: MailRepository,
    private val calendar: CalendarApi,
) : ViewModel() {
    val unread: StateFlow<Int?> = mail.unreadTotal

    private val _todayEvents = MutableStateFlow(0)
    val todayEvents: StateFlow<Int> = _todayEvents.asStateFlow()

    fun refresh() {
        viewModelScope.launch {
            quietly { mail.refreshUnread() }
            quietly {
                val zone = ZoneId.systemDefault()
                val today = LocalDate.now(zone)
                val from = today.atStartOfDay(zone).toInstant()
                val to = today.plusDays(1).atStartOfDay(zone).toInstant()
                val events = calendar.calendarListEvents(from.toString(), to.toString(), zone.id).bodyOrThrow().events
                _todayEvents.value = events.size
            }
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
}
