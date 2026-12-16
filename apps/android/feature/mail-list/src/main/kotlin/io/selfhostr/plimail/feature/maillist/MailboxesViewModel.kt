package io.selfhostr.plimail.feature.maillist

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.core.designsystem.LabelOption
import io.selfhostr.plimail.feature.maillist.data.FolderKind
import io.selfhostr.plimail.feature.maillist.data.MailRepository
import io.selfhostr.plimail.feature.maillist.data.Mailbox
import io.selfhostr.plimail.feature.maillist.data.depth
import io.selfhostr.plimail.feature.maillist.data.kind
import io.selfhostr.plimail.feature.maillist.data.sortedForDisplay
import io.selfhostr.plimail.feature.maillist.data.unread
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

data class FolderItem(
    val path: String,
    val kind: FolderKind,
    /** Unread messages; 0 shows nothing. */
    val unread: Int,
    val depth: Int,
    /** `\Noselect`: a parent that holds no mail, drawn but not openable. */
    val selectable: Boolean,
)

data class AccountSection(
    val chip: AccountChip,
    val email: String,
    /** The account's last sync failed: the red dot, nothing else (Mailboxes.dc.html). */
    val error: Boolean,
    val folders: List<FolderItem>,
    /** Folders left out of the sync (`synced: false`), under « Dossiers masqués (n) ». */
    val hidden: List<FolderItem>,
    val showHidden: Boolean,
    val loading: Boolean,
)

/** A folder whose « Tout marquer comme lu » waits for its confirmation. */
data class MarkAllFolder(val accountId: String, val path: String, val kind: FolderKind)

/** What the page says at its bottom after a folder action (iOS `MailboxesSheet.Notice`). */
sealed interface MailboxesNotice {
    data class MarkedRead(val kind: FolderKind) : MailboxesNotice
    data object MarkReadFailed : MailboxesNotice
}

data class MailboxesUiState(
    /** « Toutes les boîtes »: the unread of every account's inbox. */
    val unreadTotal: Int? = null,
    val sections: List<AccountSection> = emptyList(),
    val current: Mailbox = Mailbox.Unified,
    val loading: Boolean = true,
    val failed: Boolean = false,
    /** The user's labels: each opens the messages that hold it, in every account. */
    val labels: List<LabelOption> = emptyList(),
    val markingRead: MarkAllFolder? = null,
    val notice: MailboxesNotice? = null,
)

interface MailboxesActions {
    fun done() {}
    fun showUnified() {}
    fun showFolder(accountId: String, path: String) {}
    fun showLabel(id: String, name: String) {}

    fun toggleHidden(accountId: String) {}
    fun retry() {}
    fun settings() {}
    fun askMarkAllRead(accountId: String, folder: FolderItem) {}
    fun confirmMarkAllRead() {}
    fun dismissMarkAllRead() {}
}

@HiltViewModel
class MailboxesViewModel @Inject constructor(private val repo: MailRepository) : ViewModel() {
    private val expanded = MutableStateFlow<Set<String>>(emptySet())
    private val status = MutableStateFlow(Status())
    private var noticeJob: Job? = null

    private data class Status(
        val loading: Boolean = true,
        val failed: Boolean = false,
        val markingRead: MarkAllFolder? = null,
        val notice: MailboxesNotice? = null,
    )

    val state: StateFlow<MailboxesUiState> = combine(
        repo.accounts,
        repo.folders,
        repo.unreadTotal,
        combine(repo.current, expanded, repo.labels, ::Triple),
        status,
    ) { accounts, folders, unread, (current, open, labels), st ->
        val inboxes = accounts.orEmpty().mapNotNull { a -> folders[a.id]?.find { it.kind() == FolderKind.Inbox }?.unread }
        MailboxesUiState(
            unreadTotal = if (inboxes.isEmpty()) unread else inboxes.sum(),
            sections = accounts.orEmpty().map { a ->
                val all = folders[a.id]?.sortedForDisplay()
                val items = all.orEmpty().map {
                    FolderItem(it.path, it.kind(), it.unread, it.depth, selectable = !it.noSelect)
                }
                val hiddenPaths = all.orEmpty().filter { it.synced == false }.mapTo(HashSet()) { it.path }
                AccountSection(
                    chip = a.toChip(),
                    email = a.emailAddress,
                    error = !a.syncError.isNullOrBlank(),
                    folders = items.filter { it.path !in hiddenPaths },
                    hidden = items.filter { it.path in hiddenPaths },
                    showHidden = a.id in open,
                    loading = all == null,
                )
            },
            current = current,
            loading = st.loading && accounts == null,
            failed = st.failed && accounts == null,
            labels = labels.map { it.toOption() },
            markingRead = st.markingRead,
            notice = st.notice,
        )
    }.stateIn(viewModelScope, SharingStarted.Eagerly, MailboxesUiState())

    init {
        refresh()
    }

    fun refresh() {
        viewModelScope.launch {
            status.update { it.copy(loading = true, failed = false) }
            try {
                launch { runCatching { repo.refreshUnread() } }
                launch { runCatching { repo.refreshLabels() } }
                repo.refreshAccounts()
                repo.accounts.value.orEmpty().map { a -> async { runCatching { repo.refreshFolders(a.id) } } }.awaitAll()
                status.update { it.copy(loading = false) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                status.update { it.copy(loading = false, failed = true) }
            }
        }
    }

    fun showUnified() = repo.select(Mailbox.Unified)

    fun showFolder(accountId: String, path: String) = repo.select(Mailbox.Folder(accountId, path))

    fun showLabel(id: String, name: String) = repo.select(Mailbox.Label(id, name))

    fun toggleHidden(accountId: String) = expanded.update { if (accountId in it) it - accountId else it + accountId }

    /** A long press on a folder: « Tout marquer comme lu… », confirmed first (iOS `markingRead`). */
    fun askMarkAllRead(accountId: String, folder: FolderItem) =
        status.update { it.copy(markingRead = MarkAllFolder(accountId, folder.path, folder.kind)) }

    fun dismissMarkAllRead() = status.update { it.copy(markingRead = null) }

    /** `mail.markAllRead` on the folder; its count goes to 0 and the open list reads again on return. */
    fun confirmMarkAllRead() {
        val folder = status.value.markingRead ?: return
        status.update { it.copy(markingRead = null) }
        viewModelScope.launch {
            val done = repo.online.value &&
                repo.markAllRead(Mailbox.Folder(folder.accountId, folder.path), listOf(folder.accountId to folder.path))
            show(if (done) MailboxesNotice.MarkedRead(folder.kind) else MailboxesNotice.MarkReadFailed)
        }
    }

    private fun show(notice: MailboxesNotice) {
        noticeJob?.cancel()
        status.update { it.copy(notice = notice) }
        noticeJob = viewModelScope.launch {
            delay(4_000)
            status.update { if (it.notice === notice) it.copy(notice = null) else it }
        }
    }
}
