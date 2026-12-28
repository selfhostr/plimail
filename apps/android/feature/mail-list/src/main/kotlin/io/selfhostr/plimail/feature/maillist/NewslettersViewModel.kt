package io.selfhostr.plimail.feature.maillist

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.core.ui.ToastText
import io.selfhostr.plimail.core.ui.UndoCenter
import io.selfhostr.plimail.feature.maillist.data.FaviconCache
import io.selfhostr.plimail.feature.maillist.data.FaviconSource
import io.selfhostr.plimail.feature.maillist.data.LeaveOutcome
import io.selfhostr.plimail.feature.maillist.data.MailRepository
import io.selfhostr.plimail.feature.maillist.data.NewsSender
import io.selfhostr.plimail.feature.maillist.data.NewslettersRepository
import io.selfhostr.plimail.feature.maillist.data.OldMoved
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZonedDateTime
import java.time.temporal.ChronoUnit
import javax.inject.Inject

enum class NewsSection { Watch, Subscriptions, Left }

/** Where a sender stands (web `sectionOf`). */
fun sectionOf(s: NewsSender): NewsSection = when {
    s.blocked -> NewsSection.Left
    s.writesAgain != null -> NewsSection.Watch
    s.state == "done" -> NewsSection.Left
    s.state != null || s.doubtful -> NewsSection.Watch
    else -> NewsSection.Subscriptions
}

/** How often it writes, over the 90 days the server counts. */
sealed interface NewsRate {
    data class PerDay(val n: Int) : NewsRate
    data class PerWeek(val n: Int) : NewsRate
    data class PerMonth(val n: Int) : NewsRate
}

fun rateOf(count: Int): NewsRate {
    val weeks = 90.0 / 7
    return when {
        count >= 60 -> NewsRate.PerDay(maxOf(1, Math.round(count / 90.0).toInt()))
        count >= weeks -> NewsRate.PerWeek(Math.round(count / weeks).toInt())
        else -> NewsRate.PerMonth(maxOf(1, Math.round(count * 30 / 90.0).toInt()))
    }
}

/** Calendar days between [iso] and [now]; 0 when unknown. */
fun daysSince(iso: String?, now: ZonedDateTime): Int {
    val then = iso?.let { runCatching { Instant.parse(it) }.getOrNull() } ?: return 0
    return maxOf(0, ChronoUnit.DAYS.between(then.atZone(now.zone).toLocalDate(), now.toLocalDate()).toInt())
}

/** What becomes of the old mails of a sender one leaves: kept unless said otherwise. */
enum class OldMails { Keep, Archive, Trash }

data class NewsUiState(
    val loading: Boolean = true,
    val failed: Boolean = false,
    val offline: Boolean = false,
    /** The senders that match the search, in the server's order. */
    val senders: List<NewsSender> = emptyList(),
    /** Nothing at all, not only nothing that matches. */
    val empty: Boolean = false,
    val truncated: Boolean = false,
    val total: Int = 0,
    /** Null while the search is closed. */
    val query: String? = null,
    /** With several accounts, the colour and name of each: which one a sender writes to. */
    val accounts: Map<String, AccountChip> = emptyMap(),
    val now: ZonedDateTime = ZonedDateTime.now(),
    /** The question of « Se désabonner » is open for it. */
    val asked: NewsSender? = null,
    val old: OldMails = OldMails.Keep,
    val blocking: NewsSender? = null,
    /** Senders whose request is under way. */
    val busy: Set<String> = emptySet(),
)

sealed interface NewsEvent {
    data class OpenPage(val url: String) : NewsEvent
    data class PrepareMail(val mailto: String, val accountId: String, val recipients: List<String>) : NewsEvent
}

interface NewsActions {
    fun back() {}
    fun retry() {}
    fun openSearch() {}
    fun closeSearch() {}
    fun search(text: String) {}
    fun ask(sender: NewsSender) {}
    fun choose(old: OldMails) {}
    fun dismissQuestion() {}
    fun leave() {}
    fun again(sender: NewsSender) {}
    fun done(sender: NewsSender) {}
    fun askBlock(sender: NewsSender) {}
    fun dismissBlock() {}
    fun block() {}
}

@HiltViewModel
class NewslettersViewModel @Inject constructor(
    private val news: NewslettersRepository,
    private val mail: MailRepository,
    private val clock: MailClock,
    private val undo: UndoCenter,
) : ViewModel() {
    private data class Local(
        val loading: Boolean = true,
        val failed: Boolean = false,
        val query: String? = null,
        val asked: NewsSender? = null,
        val old: OldMails = OldMails.Keep,
        val blocking: NewsSender? = null,
        val busy: Set<String> = emptySet(),
    )

    private val local = MutableStateFlow(Local())
    private val eventChannel = Channel<NewsEvent>(Channel.BUFFERED)
    val events: Flow<NewsEvent> = eventChannel.receiveAsFlow()

    val state: StateFlow<NewsUiState> = combine(news.list, mail.accounts, mail.online, local) { list, accounts, online, l ->
        val needle = l.query?.trim()?.lowercase().orEmpty()
        val all = list?.senders.orEmpty()
        NewsUiState(
            loading = list == null && l.loading,
            failed = list == null && !l.loading && l.failed,
            offline = !online,
            senders = if (needle.isEmpty()) all else all.filter { needle in "${it.name} ${it.address}".lowercase() },
            empty = list != null && all.isEmpty(),
            truncated = list?.truncated == true,
            total = all.size,
            query = l.query,
            accounts = accounts.orEmpty().takeIf { it.size > 1 }?.associate { it.id to it.toChip() }.orEmpty(),
            now = clock.now(),
            asked = l.asked,
            old = l.old,
            blocking = l.blocking,
            busy = l.busy,
        )
    }.stateIn(viewModelScope, SharingStarted.Eagerly, NewsUiState())

    fun refresh() {
        viewModelScope.launch {
            local.update { it.copy(loading = true, failed = false) }
            if (mail.accounts.value == null) runCatching { mail.refreshAccounts() }
            val ok = news.refresh()
            local.update { it.copy(loading = false, failed = !ok) }
        }
    }

    fun openSearch() = local.update { it.copy(query = it.query.orEmpty()) }
    fun closeSearch() = local.update { it.copy(query = null) }
    fun search(text: String) = local.update { it.copy(query = text) }

    fun ask(sender: NewsSender) {
        if (offline() || sender.lastMessageId == null) return
        local.update { it.copy(asked = sender, old = OldMails.Keep) }
    }

    fun choose(old: OldMails) = local.update { it.copy(old = old) }
    fun dismissQuestion() = local.update { it.copy(asked = null) }

    /** The one request, asked by the person: the old mails move only once it went through. */
    fun leave() {
        val sender = local.value.asked ?: return
        val old = local.value.old
        local.update { it.copy(asked = null) }
        request(sender, byHand = false, old)
    }

    /** « Rouvrir la page », « Préparer le mail »: the sender's own way, no one-click request. */
    fun again(sender: NewsSender) = request(sender, byHand = true, OldMails.Keep)

    private fun request(sender: NewsSender, byHand: Boolean, old: OldMails) {
        val id = sender.lastMessageId ?: return
        if (offline() || sender.key in local.value.busy) return
        busy(sender, true)
        viewModelScope.launch {
            val outcome = news.unsubscribe(id, byHand)
            val through = when (outcome) {
                LeaveOutcome.OneClick -> {
                    tell(R.string.news_one_click_done)
                    true
                }
                is LeaveOutcome.Page -> {
                    tell(R.string.news_page_toast)
                    eventChannel.send(NewsEvent.OpenPage(outcome.url))
                    true
                }
                is LeaveOutcome.Mail -> {
                    tell(R.string.news_mail_toast)
                    eventChannel.send(NewsEvent.PrepareMail(outcome.mailto, sender.accountId, sender.recipients))
                    true
                }
                LeaveOutcome.OneClickFailed -> false.also { tell(R.string.news_failed) }
                LeaveOutcome.Nothing -> false.also { tell(R.string.news_none) }
                LeaveOutcome.Failed -> false.also { tell(R.string.news_error) }
            }
            if (through && old != OldMails.Keep) moveOld(sender, archive = old == OldMails.Archive)
            news.refresh()
            busy(sender, false)
        }
    }

    /** The old mails leave after the « Annuler » window, as every removal of the app. */
    private suspend fun moveOld(sender: NewsSender, archive: Boolean) {
        val ids = try {
            news.oldMails(sender, archive)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            tell(R.string.news_move_failed)
            return
        }
        if (ids.isEmpty()) return
        // What runs after the window does not hold on to this screen.
        val news = news
        val mail = mail
        val undo = undo
        undo.hold(ToastText(if (archive) R.string.news_archiving else R.string.news_trashing), ids) {
            val problem = try {
                when (news.moveOld(sender, archive, ids) { mail.goneInReader(it) }) {
                    OldMoved.All -> null
                    OldMoved.Some -> R.string.news_move_failed
                    OldMoved.NoArchiveFolder -> R.string.news_no_archive
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                R.string.news_move_failed
            }
            problem?.let { undo.inform(ToastText(it)) }
            news.refresh()
        }
    }

    /** « C'est fait ». */
    fun done(sender: NewsSender) {
        val id = sender.lastMessageId ?: return
        if (offline() || sender.key in local.value.busy) return
        busy(sender, true)
        viewModelScope.launch {
            if (news.done(id)) news.refresh() else tell(R.string.news_done_error)
            busy(sender, false)
        }
    }

    fun askBlock(sender: NewsSender) {
        if (!offline()) local.update { it.copy(blocking = sender) }
    }

    fun dismissBlock() = local.update { it.copy(blocking = null) }

    fun block() {
        val sender = local.value.blocking ?: return
        local.update { it.copy(blocking = null) }
        if (offline()) return
        viewModelScope.launch {
            if (news.block(sender.address)) {
                undo.inform(ToastText(R.string.news_blocked_done, arg = sender.name))
                news.refresh()
            } else {
                tell(R.string.news_block_error)
            }
        }
    }

    private fun offline() = !mail.online.value
    private fun tell(res: Int) = undo.inform(ToastText(res))
    private fun busy(sender: NewsSender, on: Boolean) =
        local.update { it.copy(busy = if (on) it.busy + sender.key else it.busy - sender.key) }
}

/** The senders' icons, from the same session cache as the list's rows. */
@HiltViewModel
class FaviconHolder @Inject constructor(cache: FaviconCache) : ViewModel() {
    val source: FaviconSource = cache
}
