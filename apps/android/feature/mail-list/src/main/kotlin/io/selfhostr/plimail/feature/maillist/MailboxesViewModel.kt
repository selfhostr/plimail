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

data class MailboxesUiState(
    val unreadTotal: Int? = null,
    val sections: List<AccountSection> = emptyList(),
    val current: Mailbox = Mailbox.Unified,
    val loading: Boolean = true,
    val failed: Boolean = false,
    /** The user's labels: each opens the messages that hold it, in every account. */
    val labels: List<LabelOption> = emptyList(),
)

interface MailboxesActions {
    fun done() {}
    fun showUnified() {}
    fun showFolder(accountId: String, path: String) {}
    fun showLabel(id: String, name: String) {}

    fun toggleHidden(accountId: String) {}
    fun retry() {}
}

@HiltViewModel
class MailboxesViewModel @Inject constructor(private val repo: MailRepository) : ViewModel() {
    private val expanded = MutableStateFlow<Set<String>>(emptySet())
    private val status = MutableStateFlow(Status())

    private data class Status(val loading: Boolean = true, val failed: Boolean = false)

    val state: StateFlow<MailboxesUiState> = combine(
        repo.accounts,
        repo.folders,
        repo.unreadTotal,
        combine(repo.current, expanded, repo.labels, ::Triple),
        status,
    ) { accounts, folders, unread, (current, open, labels), st ->
        MailboxesUiState(
            unreadTotal = unread,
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
        )
    }.stateIn(viewModelScope, SharingStarted.Eagerly, MailboxesUiState())

    init {
        refresh()
    }

    fun refresh() {
        viewModelScope.launch {
            status.value = Status(loading = true)
            try {
                launch { runCatching { repo.refreshUnread() } }
                launch { runCatching { repo.refreshLabels() } }
                repo.refreshAccounts()
                repo.accounts.value.orEmpty().map { a -> async { runCatching { repo.refreshFolders(a.id) } } }.awaitAll()
                status.value = Status(loading = false)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                status.value = Status(loading = false, failed = true)
            }
        }
    }

    fun showUnified() = repo.select(Mailbox.Unified)

    fun showFolder(accountId: String, path: String) = repo.select(Mailbox.Folder(accountId, path))

    fun showLabel(id: String, name: String) = repo.select(Mailbox.Label(id, name))

    fun toggleHidden(accountId: String) = expanded.update { if (accountId in it) it - accountId else it + accountId }
}
