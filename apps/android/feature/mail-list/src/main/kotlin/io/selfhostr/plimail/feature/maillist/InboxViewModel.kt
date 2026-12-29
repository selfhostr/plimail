package io.selfhostr.plimail.feature.maillist

import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.models.AccountWithAliases
import io.selfhostr.plimail.api.models.MailFolder
import io.selfhostr.plimail.api.models.MailLabel
import io.selfhostr.plimail.core.designsystem.LabelOption
import io.selfhostr.plimail.core.designsystem.parseLabelColor
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.LiveMail
import io.selfhostr.plimail.core.network.MailNews
import io.selfhostr.plimail.core.network.PushedMail
import io.selfhostr.plimail.core.network.isEncryptedSnippet
import io.selfhostr.plimail.core.ui.ToastText
import io.selfhostr.plimail.core.ui.UndoCenter
import io.selfhostr.plimail.feature.maillist.data.FailReason
import io.selfhostr.plimail.feature.maillist.data.FaviconCache
import io.selfhostr.plimail.feature.maillist.data.FaviconSource
import io.selfhostr.plimail.feature.maillist.data.FolderKind
import io.selfhostr.plimail.feature.maillist.data.MailAction
import io.selfhostr.plimail.feature.maillist.data.MailFailure
import io.selfhostr.plimail.feature.maillist.data.MailPage
import io.selfhostr.plimail.feature.maillist.data.MailRepository
import io.selfhostr.plimail.feature.maillist.data.MailRow
import io.selfhostr.plimail.feature.maillist.data.Mailbox
import io.selfhostr.plimail.feature.maillist.data.PromotionsRepository
import io.selfhostr.plimail.feature.maillist.data.faviconDomain
import io.selfhostr.plimail.feature.maillist.data.kind
import io.selfhostr.plimail.feature.maillist.data.ownAddresses
import io.selfhostr.plimail.feature.maillist.data.sortedForDisplay
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.ZonedDateTime
import javax.inject.Inject

/** The time the list is drawn at: « Aujourd'hui », the hour or the day of each row. */
fun interface MailClock {
    fun now(): ZonedDateTime
}

/** What the list shows, in small under the search (iOS `InboxView.title`). */
sealed interface InboxTitle {
    data object Unified : InboxTitle

    data object Promotions : InboxTitle

    /** One account's inbox: its name. */
    data class Account(val name: String) : InboxTitle
    data class Folder(val kind: FolderKind) : InboxTitle

    /** The messages of one label, in every account. */
    data class Label(val name: String) : InboxTitle
}

/** An account of the header's chips (its name) and of the mailboxes (its two letters on its colour). */
data class AccountChip(val id: String, val initials: String, val color: Long, val name: String = initials)

/** A row of the list, ready to draw. */
@Immutable
data class MessageItem(
    val id: String,
    val threadId: String?,
    val sender: String,
    val subject: String?,
    val preview: String?,
    val time: ListTime,
    val today: Boolean,
    val unread: Boolean,
    val starred: Boolean,
    val attachments: Boolean,
    /** Messages of the thread, 1 for a single mail. */
    val count: Int,
    /** The account's colour, in the unified list only (where rows of several accounts mix). */
    val accountColor: Long?,
    /** The ids of the labels the message holds. */
    val labelIds: List<String> = emptyList(),
    /** Those of them the user still has, to draw as chips. */
    val labels: List<LabelOption> = emptyList(),
    /** What the row names: the sender, or who the user's own mail went to (iOS `listName`). */
    val name: String = sender,
    /** The row names the recipients: « À : … » and the first one's icon. */
    val toRecipients: Boolean = false,
    /** The domain whose icon the avatar shows; null draws the initial. */
    val faviconDomain: String? = null,
    val accountId: String = "",
    /** An OpenPGP message the phone holds no key for: the row says « Message chiffré », never the armor line. */
    val encrypted: Boolean = false,
) {
    val initial: String get() = name.trim().firstOrNull { it.isLetterOrDigit() }?.uppercase() ?: "?"
}

/** A folder the selection can move to. */
data class MoveTarget(val accountId: String, val path: String, val kind: FolderKind, val delimiter: String? = "/")

/** The folders of one account in the move picker; [header] names the account when several are listed. */
data class MoveSection(val accountId: String, val header: String?, val targets: List<MoveTarget>)

/** « Déplacer vers » (iOS `MoveSheet`): the selection's account first, then the user's other accounts. */
data class MovePicker(val sections: List<MoveSection>, val loading: Boolean)

/** A toast at the bottom of the list. */
/** What the list says on its own (« Annuler » after an action is the app's `UndoCenter`). */
sealed interface Notice {
    data class Failed(val failure: MailFailure) : Notice

    /** `mail.syncNow` answered 429: 20 syncs a minute at most, as on the web. */
    data object SyncLimited : Notice

    /** The list could not be read; what is shown is what was cached. */
    data object Offline : Notice
}

data class InboxUiState(
    val title: InboxTitle = InboxTitle.Unified,
    /** The account whose pill is lit; null for « Toutes ». */
    val selectedAccount: String? = null,
    val accounts: List<AccountChip> = emptyList(),
    val rows: List<MessageItem> = emptyList(),
    /** First read of a list with nothing cached. */
    val loading: Boolean = false,
    val refreshing: Boolean = false,
    val loadingMore: Boolean = false,
    val endReached: Boolean = true,
    val selection: Set<String> = emptySet(),
    /** Selecting, maybe with nothing chosen (« Tout désélectionner » keeps the selection open, as on iOS). */
    val selectionMode: Boolean = false,
    val notice: Notice? = null,
    /** The phone has no network: the list is the one it kept. */
    val offline: Boolean = false,
    /** The server did not give a newer list: the one on screen is what was kept, or nothing. */
    val stale: Boolean = false,
    /** « Tout marquer comme lu » is offered: the list is one folder per account (not a label). */
    val canMarkAll: Boolean = false,
    /** The confirmation of « Tout marquer comme lu » is open. */
    val confirmMarkAll: Boolean = false,
    /** « Déplacer vers » is open. */
    val movePicker: MovePicker? = null,
    /** The user's labels, for the picker. */
    val allLabels: List<LabelOption> = emptyList(),
    /** The labels picker is open: the label ids of each selected message. */
    val labelPicker: List<List<String>>? = null,
    /** The folder shown is a junk folder: the selection bar offers « Pas un spam » instead of « Indésirable ». */
    val inJunk: Boolean = false,
    /** Mails that came in above the list since its top was last seen (see [Arrivals]); [newMailsMore]: at least that many. */
    val newMails: Int = 0,
    val newMailsMore: Boolean = false,
) {
    val selecting: Boolean get() = selectionMode || selection.isNotEmpty()

    /** Every row is selected: the header offers « Tout désélectionner ». */
    val allSelected: Boolean get() = rows.isNotEmpty() && rows.all { it.id in selection }

    /** « Déplacer » needs the selection in one account (its folders are listed first). */
    val selectionOneAccount: Boolean get() = rows.filter { it.id in selection }.map { it.accountId }.distinct().size == 1

    /** The selection bar marks as read while any selected row is unread, else as unread. */
    val selectionHasUnread: Boolean get() = rows.any { it.id in selection && it.unread }

    /** The selection bar follows while any selected row is not followed, else unfollows. */
    val selectionAllStarred: Boolean get() = rows.filter { it.id in selection }.let { s -> s.isNotEmpty() && s.all { it.starred } }
}

/** What the list screen can do; each defaults to nothing, for previews and screenshots. */
interface InboxActions {
    fun openMailboxes() {}
    fun showAll() {}
    fun showAccount(id: String) {}
    fun refresh() {}
    fun loadMore() {}
    fun open(item: MessageItem) {}
    fun toggleRead(id: String) {}
    fun toggleStar(id: String) {}
    fun archive(id: String) {}
    fun trash(id: String) {}
    fun junk(id: String) {}
    fun notSpam(id: String) {}
    fun select(id: String) {}
    fun toggleSelectAll() {}
    fun clearSelection() {}
    fun askMarkAllRead() {}
    fun confirmMarkAllRead() {}
    fun dismissMarkAllRead() {}
    fun moveSelection() {}
    fun moveTo(target: MoveTarget) {}
    fun closeMove() {}
    fun readSelection() {}
    fun starSelection() {}
    fun archiveSelection() {}
    fun trashSelection() {}
    fun junkSelection() {}
    fun notSpamSelection() {}
    fun labelSelection() {}
    fun applyLabels(add: List<String>, remove: List<String>) {}
    fun closeLabels() {}
    fun undo() {}
    fun dismissNotice() {}

    /** The top of the list is on screen: what came in above it is seen. */
    fun topSeen() {}

    /** The ids of the first and the last row on screen. */
    fun shown(first: String, last: String) {}

    /** A finger is on the list, or left it. */
    fun touched(down: Boolean) {}
    fun compose() {}
    fun search() {}
}

private data class Local(
    val loading: Boolean = false,
    val refreshing: Boolean = false,
    val loadingMore: Boolean = false,
    /** null: not selecting. */
    val selection: Set<String>? = null,
    val notice: Notice? = null,
    val labelPicker: Boolean = false,
    val stale: Boolean = false,
    val confirmMarkAll: Boolean = false,
    val moving: Boolean = false,
    /** New mails not seen yet, by mailbox: kept here so that leaving the screen does not lose them. */
    val arrived: Map<Mailbox, Arrived> = emptyMap(),
)

private data class Meta(
    val accounts: List<AccountWithAliases>?,
    val folders: Map<String, List<MailFolder>>,
    val labels: List<MailLabel>,
    val online: Boolean,
)

@HiltViewModel
class InboxViewModel @Inject constructor(
    private val repo: MailRepository,
    private val clock: MailClock,
    private val undoCenter: UndoCenter,
    favicons: FaviconCache? = null,
    private val live: LiveMail? = null,
    private val pushed: PushedMail? = null,
    private val promotions: PromotionsRepository? = null,
) : ViewModel() {
    /** Where the rows get their senders' icons. */
    val favicons: FaviconSource? = favicons
    private val local = MutableStateFlow(Local())
    private var noticeJob: Job? = null

    /** At least that long between two reads the server's news ask for. */
    internal var liveGapMs = 5_000L

    /** The same for the news that mail left or changed. */
    internal var changeGapMs = 15_000L

    /** When the list was last asked. */
    @Volatile
    private var readAt = System.nanoTime() - FRESH_NS

    /** What the server and the phone say of the list, its rows ready to draw. */
    private class Built(val mailbox: Mailbox, val page: MailPage?, val meta: Meta, val rows: List<MessageItem>, val ids: Set<String>)

    private val builder = RowBuilder()

    /** Built apart from the main thread (hundreds of rows, their dates), and again only when one of its sources changes. */
    private val built: StateFlow<Built> = combine(
        repo.current,
        repo.pages,
        combine(repo.hidden, undoCenter.hidden) { a, b -> a + b },
        combine(repo.accounts, repo.folders, repo.labels, repo.online, ::Meta),
        ::build,
    ).flowOn(Dispatchers.Default).stateIn(
        viewModelScope,
        SharingStarted.Eagerly,
        // The first value is made at once: a list in memory is there on the first frame.
        build(
            repo.current.value, repo.pages.value, repo.hidden.value + undoCenter.hidden.value,
            Meta(repo.accounts.value, repo.folders.value, repo.labels.value, repo.online.value),
        ),
    )

    private fun build(mailbox: Mailbox, pages: Map<Mailbox, MailPage>, hidden: Set<String>, meta: Meta): Built {
        val page = pages[mailbox]
        val how = RowBuilder.How(
            now = clock.now(),
            unified = mailbox !is Mailbox.Folder,
            labels = meta.labels,
            own = ownAddresses(meta.accounts),
            sentBox = sentBox(mailbox, meta.folders),
            grouped = repo.grouped.value,
        )
        val rows = builder.build(page?.rows.orEmpty().filter { it.id !in hidden }, how)
        return Built(mailbox, page, meta, rows, rows.mapTo(HashSet()) { it.id })
    }

    /** With the rows as last built, whichever of the two changed: the count of the new mails never comes before their rows. */
    val state: StateFlow<InboxUiState> = combine(built, local) { _, l -> draw(built.value, l) }
        .stateIn(viewModelScope, SharingStarted.Eagerly, draw(built.value, local.value))

    private fun draw(list: Built, l: Local): InboxUiState {
        val (accounts, folders, labels, online) = list.meta
        val mailbox = list.mailbox
        val page = list.page
        val rows = list.rows
        val selection = l.selection?.filterTo(HashSet()) { it in list.ids }
        return InboxUiState(
            title = titleOf(mailbox, folders, accounts),
            selectedAccount = (mailbox as? Mailbox.Folder)?.takeIf { it.isInbox }?.accountId,
            accounts = accounts.orEmpty().map { it.toChip() },
            rows = rows,
            loading = l.loading && page == null,
            refreshing = l.refreshing,
            loadingMore = l.loadingMore,
            endReached = page?.endReached ?: true,
            selection = selection.orEmpty(),
            selectionMode = selection != null,
            notice = l.notice,
            offline = !online,
            stale = l.stale,
            canMarkAll = mailbox !is Mailbox.Label,
            confirmMarkAll = l.confirmMarkAll,
            movePicker = if (l.moving && selection != null) movePicker(rows.filter { it.id in selection }, mailbox, accounts, folders) else null,
            allLabels = labels.map { it.toOption() },
            labelPicker = if (l.labelPicker) rows.filter { it.id in l.selection.orEmpty() }.map { it.labelIds } else null,
            inJunk = (mailbox as? Mailbox.Folder)?.let { f -> folders[f.accountId]?.find { it.path == f.path }?.kind() == FolderKind.Junk } == true,
            newMails = l.arrived[mailbox]?.count ?: 0,
            newMailsMore = l.arrived[mailbox]?.more ?: false,
        )
    }

    private val trackers = HashMap<Mailbox, Arrivals>()

    /** The top of the list was seen: what came in above it is not new any more. */
    fun topSeen() {
        val mailbox = repo.current.value
        local.update { if (mailbox in it.arrived) it.copy(arrived = it.arrived - mailbox) else it }
    }

    init {
        // The last account that filed its promotions stopped: the view has nothing to show.
        promotions?.let { source ->
            viewModelScope.launch {
                source.state.collect { if (it?.shown == false && repo.current.value == Mailbox.Promotions) repo.select(Mailbox.Unified) }
            }
        }
    }

    init {
        // What each list read adds above its first known row, kept apart from the screen (it may be away meanwhile).
        viewModelScope.launch {
            built.map { it.mailbox to it.page?.rows?.map { row -> row.id } }.distinctUntilChanged().collect { (mailbox, ids) ->
                if (ids == null) return@collect
                val arrived = trackers.getOrPut(mailbox) { Arrivals() }.observe(ids)
                if (arrived.count > 0) local.update { it.copy(arrived = it.arrived + (mailbox to ((it.arrived[mailbox] ?: Arrived.None) + arrived))) }
            }
        }
        viewModelScope.launch {
            repo.current.collectLatest { mailbox ->
                local.update { it.copy(selection = null, moving = false, confirmMarkAll = false, loading = true) }
                load { repo.loadFirst(mailbox, keepOlder = true) }
                local.update { it.copy(loading = false) }
            }
        }
        viewModelScope.launch { repo.failures.collect { show(Notice.Failed(it)) } }
        viewModelScope.launch { quietly { repo.refreshAccounts() } }
        viewModelScope.launch { quietly { repo.refreshLabels() } }
        viewModelScope.launch { quietly { repo.refreshGrouping() } }
        // « Regrouper les mails par conversation » changed in Réglages: the list is read again in the other kind.
        viewModelScope.launch {
            repo.grouped.drop(1).collect {
                // Rows of the other kind have other ids: nothing of before is known.
                trackers.clear()
                local.update { it.copy(arrived = emptyMap()) }
                val mailbox = repo.current.value
                repo.keepOnlyPage(mailbox)
                local.update { it.copy(selection = null) }
                load { repo.loadFirst(mailbox) }
            }
        }
        // The network is back: the list shown (maybe the one kept on the phone) is read again from the server.
        viewModelScope.launch {
            repo.online.drop(1).filter { it }.collect {
                val mailbox = repo.current.value
                load { repo.loadFirst(mailbox, keepOlder = true) }
                quietly { repo.refreshAccounts() }
                quietly { repo.refreshLabels() }
            }
        }
    }

    fun showAll() = repo.select(Mailbox.Unified)

    /** Opening a mail: the reader marks it read on the server, the row shows it at once. */
    fun opened(id: String) = repo.markReadLocally(id)

    /**
     * Back on the list (from the reader, which may have archived, deleted or moved the mail, or the app brought
     * back to the front): the first page and the accounts are read again, quietly, and the rows further down stay. The first
     * showing is the initial load's job.
     */
    fun resumed() {
        if (!shownOnce) {
            shownOnce = true
            return
        }
        // Two ways back (a screen left and this one again, the app brought to the front) can meet: one read only.
        if (resuming?.isActive == true) return
        val mailbox = repo.current.value
        resuming = viewModelScope.launch {
            launch { load { repo.loadFirst(mailbox, keepOlder = true) } }
            // An account may have been added or removed in Réglages, or on the web: the filters follow. The mailbox of an
            // account that is gone gives way to every inbox.
            launch {
                quietly {
                    repo.refreshAccounts()
                    val shown = (repo.current.value as? Mailbox.Folder)?.accountId
                    if (shown != null && repo.accounts.value?.none { it.id == shown } == true) repo.select(Mailbox.Unified)
                }
            }
        }
    }

    private var resuming: Job? = null

    /**
     * New mail, told by the server while the list is in front (the screen calls it then, and cancels it): the first page is
     * read again as at a return, so it comes above under the pill, without a pull. Never on a timer: nothing is asked while
     * nothing comes, one read serves a burst, and none is made for mail that is there already.
     */
    suspend fun follow() = coroutineScope {
        val told = ArrayList<MailNews>()
        val wake = Channel<Unit>(Channel.CONFLATED)
        val changed = ArrayList<Pair<String?, Long>>()
        val changes = Channel<Unit>(Channel.CONFLATED)
        launch {
            merge(live?.news() ?: emptyFlow(), pushed?.news ?: emptyFlow()).collect {
                when (it) {
                    is MailNews.Flagged -> repo.flagged(it.changes)
                    is MailNews.Changed -> {
                        changed += it.accountId to System.nanoTime()
                        changes.trySend(Unit)
                    }
                    else -> {
                        told += it
                        wake.trySend(Unit)
                    }
                }
            }
        }
        // Mail that left or changed: often said, and of less haste than new mail.
        launch {
            for (ask in changes) {
                delay(CHANGE_SETTLES_MS)
                local.first { !it.refreshing && !it.loading }
                resuming?.join()
                val mailbox = repo.current.value
                // Not what was read since, nor what was done from here and comes back.
                val news = changed.any { (account, at) -> at > readAt && at - repo.movedHereAt > FRESH_NS && account.concerns(mailbox) }
                changed.clear()
                if (!news || !repo.online.value) continue
                load { repo.loadFirst(mailbox, keepOlder = true) }
                delay(changeGapMs)
            }
        }
        launch { combine(repo.current, repo.pages, shown, repo.online) { _, _, _, _ -> }.conflate().collect { checkShown() } }
        for (ask in wake) {
            // A read on its way (a pull, the return to the list) may bring it already.
            local.first { !it.refreshing && !it.loading }
            resuming?.join()
            val news = told.toList()
            told.clear()
            val mailbox = repo.current.value
            if (news.none { it.changes(mailbox) }) continue
            load { repo.loadFirst(mailbox, keepOlder = true) }
            delay(liveGapMs)
        }
    }

    private fun String?.concerns(mailbox: Mailbox): Boolean = this == null || when (mailbox) {
        Mailbox.Unified -> repo.accounts.value?.firstOrNull { it.id == this }?.includeInUnifiedInbox != false
        Mailbox.Promotions -> promotions?.state?.value?.account(this)?.on == true
        is Mailbox.Folder -> mailbox.accountId == this
        is Mailbox.Label -> true
    }

    /** The first and the last row on screen; null until it says so. */
    private val shown = MutableStateFlow<Pair<String, String>?>(null)

    /** A finger is on the list: no row leaves under it. */
    private val touched = MutableStateFlow(false)

    fun shown(first: String, last: String) {
        shown.value = first to last
    }

    fun touched(down: Boolean) {
        touched.value = down
    }

    /**
     * The first page was read again: those further down may hold mail that left the folder since. The ones on screen are read
     * again too, one at a time, then the others only while the server counts fewer mails than the list holds. Each once,
     * and a page nobody looks at waits until it is scrolled to.
     */
    private suspend fun checkShown() {
        while (repo.online.value) {
            val mailbox = repo.current.value
            val (first, last) = shown.value ?: return
            if (!repo.toCheck(mailbox, first, last)) return
            local.first { !it.refreshing && !it.loading }
            resuming?.join()
            val done = try {
                repo.checkNear(mailbox, first, last) { touched.first { !it } }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Asked again at the next scroll or return.
                return delay(CHECK_RETRY_MS)
            }
            if (!done) delay(CHANGE_SETTLES_MS)
        }
    }

    private fun MailNews.changes(mailbox: Mailbox): Boolean = when (this) {
        is MailNews.Changed, is MailNews.Flagged -> false
        // Just read: the socket opens a moment after the list.
        MailNews.Connected -> System.nanoTime() - readAt > FRESH_NS
        is MailNews.Arrived -> when (mailbox) {
            Mailbox.Unified -> inInbox && repo.accounts.value?.firstOrNull { it.id == accountId }?.includeInUnifiedInbox != false
            is Mailbox.Folder -> mailbox.accountId == accountId && (mailbox.path == folder || (inInbox && mailbox.isInbox))
            Mailbox.Promotions -> promotions?.state?.value?.account(accountId)?.let { it.on && it.folder == folder } == true
            is Mailbox.Label -> false
        } && !(all && repo.pages.value[mailbox]?.rows.orEmpty().mapTo(HashSet()) { it.id }.containsAll(ids))
    }

    private var shownOnce = false

    fun showAccount(id: String) = repo.select(Mailbox.inbox(id))

    /** Pull to refresh and the sync button: ask the server to sync, then read the first page again. */
    fun refresh() {
        if (local.value.refreshing) return
        val mailbox = repo.current.value
        viewModelScope.launch {
            local.update { it.copy(refreshing = true) }
            try {
                repo.sync(mailbox)
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiException) {
                if (e.status == 429) show(Notice.SyncLimited)
            } catch (_: Exception) {
                // Unreachable: the list read below says so.
            }
            load { repo.loadFirst(mailbox) }
            local.update { it.copy(refreshing = false) }
        }
    }

    fun loadMore() {
        val s = state.value
        if (s.loadingMore || s.endReached || s.loading) return
        val mailbox = repo.current.value
        viewModelScope.launch {
            local.update { it.copy(loadingMore = true) }
            // A next page that does not come says so in a toast; the list on screen stays up to date.
            try {
                repo.loadMore(mailbox)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                if (repo.online.value) show(Notice.Offline)
            }
            local.update { it.copy(loadingMore = false) }
        }
    }

    fun toggleRead(id: String) {
        val row = state.value.rows.find { it.id == id } ?: return
        setRead(listOf(id), read = row.unread)
    }

    /** Sent at once; « Annuler » sends the opposite. */
    private fun setRead(ids: List<String>, read: Boolean) {
        if (refusedOffline(if (read) MailAction.Read else MailAction.Unread, ids.size)) return
        viewModelScope.launch { repo.setRead(ids, read) }
        val text = if (read) ToastText(R.string.mail_done_read_one, R.string.mail_done_read_many, ids.size)
        else ToastText(R.string.mail_done_unread_one, R.string.mail_done_unread_many, ids.size)
        undoCenter.offer(text) { viewModelScope.launch { repo.setRead(ids, !read) } }
    }

    /** The star of one row, at once; a refusal puts it back and says so. */
    fun toggleStar(id: String) {
        val row = state.value.rows.find { it.id == id } ?: return
        val starred = !row.starred
        if (refusedOffline(if (starred) MailAction.Star else MailAction.Unstar, 1)) return
        viewModelScope.launch { undoCenter.awaiting { repo.setStarred(listOf(id), starred) } }
    }

    fun archive(id: String) = archive(listOf(id))

    fun trash(id: String) = trash(listOf(id))

    fun junk(id: String) = junk(listOf(id))

    fun notSpam(id: String) {
        if (refusedOffline(MailAction.NotSpam, 1)) return
        undoCenter.hold(ToastText(R.string.mail_done_not_spam_one, R.string.mail_done_not_spam_many, 1), listOf(id)) { repo.notSpam(listOf(id)) }
    }

    /** A long press or a tap on an avatar starts the selection with the row; then a tap adds or takes it out. */
    fun select(id: String) = local.update {
        val now = it.selection
        it.copy(selection = when {
            now == null -> setOf(id)
            id in now -> now - id
            else -> now + id
        })
    }

    /** « Tout sélectionner », or « Tout désélectionner » when every row is: the selection stays open. */
    fun toggleSelectAll() {
        val s = state.value
        local.update { it.copy(selection = if (s.allSelected) emptySet() else s.rows.mapTo(HashSet()) { r -> r.id }) }
    }

    fun clearSelection() = local.update { it.copy(selection = null, labelPicker = false, moving = false) }

    fun askMarkAllRead() {
        if (state.value.canMarkAll) local.update { it.copy(confirmMarkAll = true) }
    }

    fun dismissMarkAllRead() = local.update { it.copy(confirmMarkAll = false) }

    /**
     * « Tout marquer comme lu » (iOS `markAllRead`): the whole folders the list shows, one per account, not only the
     * rows loaded. Those turn read at once and come back if no call took.
     */
    fun confirmMarkAllRead() {
        local.update { it.copy(confirmMarkAll = false) }
        if (refusedOffline(MailAction.MarkAllRead, 1)) return
        val mailbox = repo.current.value
        val targets = when (mailbox) {
            Mailbox.Unified -> repo.accounts.value.orEmpty().map { it.id to "INBOX" }
            is Mailbox.Folder -> listOf(mailbox.accountId to mailbox.path)
            Mailbox.Promotions -> promotions?.state?.value?.on.orEmpty().map { it.accountId to it.folder.orEmpty() }
            is Mailbox.Label -> return
        }
        local.update { it.copy(selection = null) }
        viewModelScope.launch {
            repo.markAllRead(mailbox, targets)
            load { repo.loadFirst(mailbox, keepOlder = true) }
        }
    }

    /** « Déplacer »: the picker lists the folders of the selection's account, then those of the other accounts. */
    fun moveSelection() {
        val s = state.value
        if (s.selection.isEmpty() || !s.selectionOneAccount || refusedOffline(MailAction.Move, s.selection.size)) return
        local.update { it.copy(moving = true) }
        viewModelScope.launch {
            repo.accounts.value.orEmpty().filter { it.id !in repo.folders.value }.forEach { a -> quietly { repo.refreshFolders(a.id) } }
        }
    }

    fun closeMove() = local.update { it.copy(moving = false) }

    /** Held for the undo window like an archive, then `mail.bulkMove` (or `bulkMoveToAccount` for another account). */
    fun moveTo(target: MoveTarget) {
        local.update { it.copy(moving = false) }
        val ids = takeSelection() ?: return
        if (refusedOffline(MailAction.Move, ids.size)) return
        undoCenter.hold(ToastText(R.string.mail_done_moved_one, R.string.mail_done_moved_many, ids.size), ids) {
            repo.move(ids, target.accountId, target.path)
        }
    }

    fun readSelection() {
        val ids = takeSelection() ?: return
        val read = state.value.let { s -> s.rows.any { it.id in ids && it.unread } }
        setRead(ids, read)
    }

    fun starSelection() {
        val ids = takeSelection() ?: return
        val starred = !state.value.rows.filter { it.id in ids }.all { it.starred }
        if (refusedOffline(if (starred) MailAction.Star else MailAction.Unstar, ids.size)) return
        val before = state.value.rows.filter { it.id in ids }.associate { it.id to it.starred }
        viewModelScope.launch { undoCenter.awaiting { repo.setStarred(ids, starred) } }
        val text = if (starred) ToastText(R.string.mail_done_starred_one, R.string.mail_done_starred_many, ids.size)
        else ToastText(R.string.mail_done_unstarred_one, R.string.mail_done_unstarred_many, ids.size)
        undoCenter.offer(text) {
            viewModelScope.launch { before.entries.groupBy({ it.value }, { it.key }).forEach { (was, of) -> repo.setStarred(of, was) } }
        }
    }

    fun archiveSelection() {
        archive(takeSelection() ?: return)
    }

    fun trashSelection() {
        trash(takeSelection() ?: return)
    }

    fun junkSelection() {
        junk(takeSelection() ?: return)
    }

    /** « Pas un spam », in a junk folder: the messages go back to their inbox. */
    fun notSpamSelection() {
        val ids = takeSelection() ?: return
        if (refusedOffline(MailAction.NotSpam, ids.size)) return
        undoCenter.hold(ToastText(R.string.mail_done_not_spam_one, R.string.mail_done_not_spam_many, ids.size), ids) { repo.notSpam(ids) }
    }

    /** « Étiquettes »: the picker opens on the selection, which stays until it is closed. */
    fun labelSelection() {
        val chosen = local.value.selection.orEmpty()
        if (chosen.isEmpty() || refusedOffline(MailAction.Label, chosen.size)) return
        viewModelScope.launch { quietly { repo.refreshLabels() } }
        local.update { it.copy(labelPicker = true) }
    }

    fun closeLabels() = local.update { it.copy(labelPicker = false) }

    fun applyLabels(add: List<String>, remove: List<String>) {
        val ids = takeSelection() ?: return
        if (add.isEmpty() && remove.isEmpty()) return
        viewModelScope.launch { repo.applyLabels(ids, add, remove) }
    }

    /** « Annuler »: the held archive or trash does not happen, a flag change is sent back. */
    fun undo() {
        undoCenter.undo()
    }

    fun dismissNotice() {
        noticeJob?.cancel()
        local.update { it.copy(notice = null) }
    }

    // Held for the undo window, then sent by the UndoCenter on the app's scope (leaving the list or the app
    // does not cancel them); a failure comes back on repo.failures.
    private fun archive(ids: List<String>) {
        if (refusedOffline(MailAction.Archive, ids.size)) return
        undoCenter.hold(ToastText(R.string.mail_done_archived_one, R.string.mail_done_archived_many, ids.size), ids) { repo.archive(ids) }
    }

    private fun junk(ids: List<String>) {
        if (refusedOffline(MailAction.Junk, ids.size)) return
        undoCenter.hold(ToastText(R.string.mail_done_junk_one, R.string.mail_done_junk_many, ids.size), ids) { repo.junk(ids) }
    }

    private fun trash(ids: List<String>) {
        if (refusedOffline(MailAction.Delete, ids.size)) return
        undoCenter.hold(ToastText(R.string.mail_done_trashed_one, R.string.mail_done_trashed_many, ids.size), ids) { repo.trash(ids) }
    }

    /** No network: nothing is queued for later, the action is refused at once and the toast says why. */
    private fun refusedOffline(action: MailAction, count: Int): Boolean {
        if (repo.online.value) return false
        show(Notice.Failed(MailFailure(action, FailReason.Offline, count)))
        return true
    }

    /** The selected ids in list order, and the selection cleared; null when nothing was selected. */
    private fun takeSelection(): List<String>? {
        // The selection as last set (not as last drawn), in list order.
        val selected = local.value.selection.orEmpty()
        val ids = state.value.rows.map { it.id }.filter { it in selected }
        clearSelection()
        return ids.ifEmpty { null }
    }

    private fun show(notice: Notice, forMs: Long = NOTICE_MS) {
        noticeJob?.cancel()
        local.update { it.copy(notice = notice) }
        noticeJob = viewModelScope.launch {
            delay(forMs)
            local.update { if (it.notice === notice) it.copy(notice = null) else it }
        }
    }

    /** A read that failed leaves what was kept on screen, under the banner that says it is not up to date. */
    private suspend fun load(block: suspend () -> Unit) {
        readAt = System.nanoTime()
        try {
            block()
            local.update { it.copy(stale = false) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            local.update { it.copy(stale = true) }
        }
    }

    /** Pull to refresh after a failure, and « Réessayer » of the empty list. */
    fun retry() = refresh()

    private suspend fun quietly(block: suspend () -> Unit) {
        try {
            block()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // The pills wait for the next try; the list does not need them.
        }
    }

    private companion object {
        const val NOTICE_MS = 4_000L
        const val FRESH_NS = 5_000_000_000L
        const val CHANGE_SETTLES_MS = 1_000L
        const val CHECK_RETRY_MS = 15_000L
    }
}

/** An account's INBOX stands for the account: its chip is lit and its name is the title, as iOS's `.account`. */
private val Mailbox.Folder.isInbox: Boolean get() = path.equals("INBOX", ignoreCase = true)

/** The list is a Sent or Drafts folder: every row names its recipients. */
private fun sentBox(mailbox: Mailbox, folders: Map<String, List<MailFolder>>): Boolean {
    val f = mailbox as? Mailbox.Folder ?: return false
    val kind = folders[f.accountId]?.find { it.path == f.path }?.kind()
    return kind == FolderKind.Sent || kind == FolderKind.Drafts
}

/** What the picker lists for [selected] (one account): its folders but the current one, then the other accounts'. */
private fun movePicker(
    selected: List<MessageItem>,
    mailbox: Mailbox,
    accounts: List<AccountWithAliases>?,
    folders: Map<String, List<MailFolder>>,
): MovePicker? {
    val own = selected.firstOrNull()?.accountId ?: return null
    val current = (mailbox as? Mailbox.Folder)?.path ?: "INBOX"
    fun targets(accountId: String, skip: String?) = folders[accountId].orEmpty().sortedForDisplay()
        .filter { it.synced != false && !it.noSelect && it.path != skip }
        .map { MoveTarget(accountId, it.path, it.kind(), it.delimiter) }
    val others = accounts.orEmpty().filter { it.id != own }.mapNotNull { a ->
        targets(a.id, null).takeIf { it.isNotEmpty() }?.let { MoveSection(a.id, a.header(), it) }
    }
    val ownAccount = accounts.orEmpty().find { it.id == own }
    val first = MoveSection(own, if (others.isNotEmpty()) ownAccount?.header() else null, targets(own, current))
    return MovePicker(listOf(first).filter { it.targets.isNotEmpty() } + others, loading = folders[own] == null)
}

private fun AccountWithAliases.header() = if (name.isBlank()) emailAddress else "$name · $emailAddress"

private fun titleOf(mailbox: Mailbox, folders: Map<String, List<MailFolder>>, accounts: List<AccountWithAliases>?): InboxTitle = when (mailbox) {
    Mailbox.Unified -> InboxTitle.Unified
    Mailbox.Promotions -> InboxTitle.Promotions
    is Mailbox.Label -> InboxTitle.Label(mailbox.name)
    is Mailbox.Folder -> accounts?.find { it.id == mailbox.accountId }?.takeIf { mailbox.isInbox }
        ?.let { InboxTitle.Account(it.name.ifBlank { it.emailAddress }) } ?: InboxTitle.Folder(
        folders[mailbox.accountId]?.find { it.path == mailbox.path }?.kind()
            ?: if (mailbox.path.equals("INBOX", ignoreCase = true)) FolderKind.Inbox else FolderKind.Other(mailbox.path),
    )
}

internal fun AccountWithAliases.toChip() =
    AccountChip(id, initialsOf(name.ifBlank { emailAddress }), parseColor(color) ?: DEFAULT_COLOR, name.ifBlank { emailAddress })

/** `Noé Rochat` gives `NR`, `hello@exemple.ch` gives `HE`. */
internal fun initialsOf(label: String): String {
    val words = label.substringBefore('@').split(' ', '.', '_', '-').filter { it.isNotBlank() }
    val letters = if (words.size >= 2) "${words[0].first()}${words[1].first()}" else words.firstOrNull()?.take(2).orEmpty()
    return letters.uppercase().ifEmpty { "?" }
}

/** `#7da9ff` as an opaque ARGB value; null when it is not a colour. */
internal fun parseColor(hex: String?): Long? = parseLabelColor(hex)

internal fun MailLabel.toOption() = LabelOption(id, name, parseLabelColor(color))

private const val DEFAULT_COLOR = 0xFF7DA9FFL

/** Far more than a line shows: a text is measured whole before it is cut, and a sender may write 100 KB of subject. */
private const val MAX_LINE = 400

private fun String.forOneLine(): String = if (length <= MAX_LINE) this else take(MAX_LINE)

/**
 * The rows of a list, ready to draw. A row that did not change is the same object as before, so that a star or a count
 * draws one row again and not the whole screen. Used by one thread at a time.
 */
internal class RowBuilder {
    /** What the rows are drawn with, besides themselves. */
    data class How(
        val now: ZonedDateTime,
        val unified: Boolean,
        val labels: List<MailLabel>,
        val own: Set<String>,
        val sentBox: Boolean,
        val grouped: Boolean,
    )

    private var how: How? = null
    private var made = HashMap<String, Pair<MailRow, MessageItem>>()

    fun build(rows: List<MailRow>, how: How): List<MessageItem> {
        // A row says the hour or the day of its mail: it holds until midnight, or another time zone.
        val day = how.copy(now = how.now.toLocalDate().atStartOfDay(how.now.zone))
        val before = if (day == this.how) made else HashMap()
        val byId = how.labels.associate { it.id to it.toOption() }
        val next = HashMap<String, Pair<MailRow, MessageItem>>(rows.size * 2)
        val items = rows.map { row ->
            val known = before[row.id]?.takeIf { it.first == row }
                ?: (row to row.toItem(how.now, how.unified, byId, how.own, how.sentBox, how.grouped))
            next[row.id] = known
            known.second
        }
        this.how = day
        made = next
        return items
    }
}

/**
 * A row ready to draw, at [now]; [unified] adds the account's colour (rows of several accounts mix). The user's own
 * mail ([own] addresses, or any row of a Sent or Drafts folder, [sentBox]) names its recipients.
 */
internal fun MailRow.toItem(
    now: ZonedDateTime,
    unified: Boolean,
    labelsById: Map<String, LabelOption> = emptyMap(),
    own: Set<String> = emptySet(),
    sentBox: Boolean = false,
    /**
     * The list groups by conversation. Off, a row is one mail: no thread, so the reader and its actions take
     * that mail alone, even for a row kept from a grouped list.
     */
    grouped: Boolean = true,
): MessageItem {
    val date = parseDate(date, now.zone)
    val recipients = listRecipients(own, sentBox)
    return MessageItem(
        id = id,
        threadId = threadId.takeIf { grouped },
        sender = (fromName?.takeIf { it.isNotBlank() } ?: fromEmail.orEmpty()).forOneLine(),
        subject = subject?.takeIf { it.isNotBlank() }?.forOneLine(),
        preview = snippet?.takeIf { it.isNotBlank() && !it.isEncryptedSnippet() }?.trim()?.forOneLine(),
        encrypted = snippet.isEncryptedSnippet(),
        time = listTime(date, now.toLocalDate()),
        today = date != null && !date.toLocalDate().isBefore(now.toLocalDate()),
        unread = unread,
        starred = starred,
        attachments = hasAttachments,
        count = if (grouped) count else 1,
        accountColor = if (unified) parseColor(accountColor) else null,
        labelIds = labels,
        labels = labels.mapNotNull { labelsById[it] },
        name = listName(own, sentBox).forOneLine(),
        toRecipients = recipients != null,
        faviconDomain = faviconDomain(if (recipients != null) recipients.firstOrNull()?.email else fromEmail),
        accountId = accountId,
    )
}
