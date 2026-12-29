package io.selfhostr.plimail.feature.maillist

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.models.MailFolder
import io.selfhostr.plimail.core.designsystem.LabelOption
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.feature.maillist.data.FolderKind
import io.selfhostr.plimail.feature.maillist.data.FolderRules
import io.selfhostr.plimail.feature.maillist.data.MailRepository
import io.selfhostr.plimail.feature.maillist.data.Mailbox
import io.selfhostr.plimail.feature.maillist.data.NewslettersRepository
import io.selfhostr.plimail.feature.maillist.data.PromotionsRepository
import kotlinx.coroutines.flow.flowOf
import io.selfhostr.plimail.feature.maillist.data.depth
import io.selfhostr.plimail.feature.maillist.data.FolderNode
import io.selfhostr.plimail.feature.maillist.data.TreeEntry
import io.selfhostr.plimail.feature.maillist.data.chainTo
import io.selfhostr.plimail.feature.maillist.data.folderTree
import io.selfhostr.plimail.feature.maillist.data.inboxPrefix
import io.selfhostr.plimail.feature.maillist.data.openFolder
import io.selfhostr.plimail.feature.maillist.data.revealFolder
import io.selfhostr.plimail.feature.maillist.data.toggleFolder
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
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
import java.io.IOException
import javax.inject.Inject

data class FolderItem(
    val path: String,
    val kind: FolderKind,
    /** Unread messages; 0 shows nothing. */
    val unread: Int,
    val depth: Int,
    /** `\Noselect`: a parent that holds no mail, drawn but not openable. */
    val selectable: Boolean,
    val delimiter: String? = "/",
) {
    /** Not INBOX or special: the only folders that can be renamed, moved or deleted. */
    val own: Boolean get() = kind is FolderKind.Other

    /** The folder's last level, what « Renommer » starts from. */
    val leaf: String get() = FolderRules.leaf(path, delimiter)
}

/** A place a folder can be moved to: under [parentPath] (its [kind] names it), or the top of the account when null. */
data class MoveChoice(val parentPath: String?, val kind: FolderKind?, val depth: Int)

/** What the folder menus ask, one at a time (iOS `naming`, `deleting`, `moving`). */
sealed interface FolderManage {
    /** « Nouveau dossier » ([parent] null: the top of the account), « Nouveau sous-dossier » or « Renommer » ([rename]). */
    data class Name(
        val accountId: String,
        val parent: FolderItem? = null,
        val rename: FolderItem? = null,
        val error: FolderNameError? = null,
    ) : FolderManage

    data class Delete(val accountId: String, val folder: FolderItem, val subfolders: Int) : FolderManage

    data class Move(val accountId: String, val email: String, val folder: FolderItem, val choices: List<MoveChoice>) : FolderManage
}

/** Why the name dialog stays open: the name breaks a rule, or a folder of that name is already there. */
enum class FolderNameError { Empty, TooLong, Invalid, Exists }

/** Why a folder change did not happen, in the words of iOS `failureText`. */
enum class FolderFailure { Create, Rename, Delete, Move, Protected, IntoItself, Exists, NoHierarchy, NotFound, Network, Offline }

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
    /** The mailbox is open: its folders show under its row. */
    val open: Boolean = true,
    /** The paths of the folders opened in it. */
    val openFolders: Set<String> = emptySet(),
    val tree: List<FolderNode<FolderItem>> = folderTree(folders.map { it.entry() }),
    val hiddenTree: List<FolderNode<FolderItem>> = folderTree(hidden.map { it.entry() }),
) {
    /** What the closed mailbox says: the unread of its inbox. */
    val inboxUnread: Int get() = folders.firstOrNull { it.kind == FolderKind.Inbox }?.unread ?: 0
}

private fun FolderItem.entry() = TreeEntry(path, delimiter, unread, special = !own, value = this)

/** An account's folders, sorted and made into trees once per change of the list. */
private class AccountFolderTree(all: List<MailFolder>) {
    val folders: List<FolderItem>
    val hidden: List<FolderItem>
    val tree: List<FolderNode<FolderItem>>
    val hiddenTree: List<FolderNode<FolderItem>>

    init {
        val items = all.sortedForDisplay().map {
            FolderItem(it.path, it.kind(), it.unread, it.depth, selectable = !it.noSelect, delimiter = it.delimiter)
        }
        val hiddenPaths = all.filter { it.synced == false }.mapTo(HashSet()) { it.path }
        val (out, shown) = items.partition { it.path in hiddenPaths }
        folders = shown
        hidden = out
        // Courier's prefix is read from every folder, so that hiding the inbox does not nest the others under it.
        val prefix = inboxPrefix(items.map { it.entry() })
        tree = folderTree(shown.map { it.entry() }, prefix)
        hiddenTree = folderTree(out.map { it.entry() }, prefix)
    }
}

/** A folder whose « Tout marquer comme lu » waits for its confirmation. */
data class MarkAllFolder(val accountId: String, val path: String, val kind: FolderKind)

/** What the page says at its bottom after a folder action (iOS `MailboxesSheet.Notice`). */
sealed interface MailboxesNotice {
    data class MarkedRead(val kind: FolderKind) : MailboxesNotice
    data object MarkReadFailed : MailboxesNotice
    data class FolderCreated(val name: String) : MailboxesNotice
    data class FolderDeleted(val kind: FolderKind) : MailboxesNotice

    /** « « Projets » déplacé. » with « Annuler », which moves it back where it was. */
    data class FolderMoved(val kind: FolderKind, val undo: () -> Unit) : MailboxesNotice
    data class FolderFailed(val failure: FolderFailure) : MailboxesNotice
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
    /** « Programmés »: the mails waiting to leave. */
    val scheduled: Int = 0,
    val markingRead: MarkAllFolder? = null,
    val manage: FolderManage? = null,
    val notice: MailboxesNotice? = null,
    /** « Promotions »: its unread mail, or null while no account files them (no entry). */
    val promotions: Int? = null,
    /** « Newsletters »: offered once the server answered that it has the page. */
    val newsletters: Boolean = false,
)

interface MailboxesActions {
    fun done() {}
    fun showUnified() {}
    fun showScheduled() {}
    fun showPromotions() {}
    fun showNewsletters() {}
    fun showFolder(accountId: String, path: String) {}
    fun showLabel(id: String, name: String) {}

    fun toggleHidden(accountId: String) {}
    fun toggleAccount(accountId: String) {}
    fun toggleFolder(accountId: String, path: String) {}
    fun retry() {}
    fun askMarkAllRead(accountId: String, folder: FolderItem) {}
    fun confirmMarkAllRead() {}
    fun dismissMarkAllRead() {}

    fun newFolder(accountId: String, parent: FolderItem?) {}
    fun askRename(accountId: String, folder: FolderItem) {}
    fun askMove(accountId: String, folder: FolderItem) {}
    fun askDelete(accountId: String, folder: FolderItem) {}
    fun submitName(name: String) {}
    fun clearNameError() {}
    fun moveTo(parentPath: String?) {}
    fun confirmDelete() {}
    fun dismissManage() {}
    fun undoNotice() {}
}

@HiltViewModel
class MailboxesViewModel @Inject constructor(
    private val repo: MailRepository,
    private val promotions: PromotionsRepository? = null,
    private val newsletters: NewslettersRepository? = null,
    private val menu: FolderMenuMemory = FolderMenuMemory(),
) : ViewModel() {
    private val expanded = MutableStateFlow<Set<String>>(emptySet())
    private val status = MutableStateFlow(Status())
    private var noticeJob: Job? = null

    private data class Status(
        val loading: Boolean = true,
        val failed: Boolean = false,
        val markingRead: MarkAllFolder? = null,
        val manage: FolderManage? = null,
        val notice: MailboxesNotice? = null,
    )

    private val trees = repo.folders.map { folders -> folders.mapValues { AccountFolderTree(it.value) } }

    private val folderState = combine(
        repo.accounts,
        trees,
        combine(repo.unreadTotal, repo.scheduledCount, ::Pair),
        combine(repo.current, combine(expanded, menu.open, ::Pair), repo.labels, ::Triple),
        status,
    ) { accounts, folders, (unread, scheduled), (current, opened, labels), st ->
        val (showingHidden, open) = opened
        val inboxes = accounts.orEmpty().mapNotNull { a -> folders[a.id]?.folders?.find { it.kind == FolderKind.Inbox }?.unread }
        MailboxesUiState(
            unreadTotal = if (inboxes.isEmpty()) unread else inboxes.sum(),
            sections = accounts.orEmpty().map { a ->
                val of = folders[a.id]
                AccountSection(
                    chip = a.toChip(),
                    email = a.emailAddress,
                    error = !a.syncError.isNullOrBlank(),
                    folders = of?.folders.orEmpty(),
                    hidden = of?.hidden.orEmpty(),
                    showHidden = a.id in showingHidden,
                    loading = of == null,
                    open = open.account == a.id,
                    openFolders = open.folders[a.id].orEmpty(),
                    tree = of?.tree.orEmpty(),
                    hiddenTree = of?.hiddenTree.orEmpty(),
                )
            },
            current = current,
            loading = st.loading && accounts == null,
            failed = st.failed && accounts == null,
            labels = labels.map { it.toOption() },
            scheduled = scheduled,
            markingRead = st.markingRead,
            manage = st.manage,
            notice = st.notice,
        )
    }

    val state: StateFlow<MailboxesUiState> = combine(
        folderState,
        promotions?.state ?: flowOf(null),
        newsletters?.list ?: flowOf(null),
    ) { folders, promos, news ->
        folders.copy(promotions = promos?.takeIf { it.shown }?.unread, newsletters = news != null)
    }.stateIn(viewModelScope, SharingStarted.Eagerly, MailboxesUiState())

    init {
        refresh()
        arrive()
    }

    /** At each visit the mailbox of the folder shown in the list is open, down to that folder; so is a lone mailbox. */
    private fun arrive() {
        val shown = repo.current.value as? Mailbox.Folder
        viewModelScope.launch {
            val accounts = repo.accounts.filterNotNull().first { it.isNotEmpty() }
            val account = shown?.accountId ?: accounts.singleOrNull()?.id ?: return@launch
            menu.open.update { it.copy(account = account) }
            if (shown == null) return@launch
            val section = state.first { s -> s.sections.any { it.chip.id == account && !it.loading } }
                .sections.first { it.chip.id == account }
            val tree = if (chainTo(section.tree, shown.path).isEmpty()) section.hiddenTree else section.tree
            setFolders(account) { revealFolder(tree, it, shown.path) }
        }
    }

    private fun setFolders(accountId: String, change: (Set<String>) -> Set<String>) = menu.open.update {
        it.copy(folders = it.folders + (accountId to change(it.folders[accountId].orEmpty())))
    }

    /** Opening a mailbox closes the others. */
    fun toggleAccount(accountId: String) = menu.open.update { it.copy(account = accountId.takeIf { id -> id != it.account }) }

    fun toggleFolder(accountId: String, path: String) {
        val section = state.value.sections.firstOrNull { it.chip.id == accountId } ?: return
        val tree = if (chainTo(section.tree, path).isEmpty()) section.hiddenTree else section.tree
        setFolders(accountId) { toggleFolder(tree, it, path) }
    }

    fun refresh() {
        viewModelScope.launch {
            status.update { it.copy(loading = true, failed = false) }
            try {
                launch { runCatching { repo.refreshUnread() } }
                launch { runCatching { repo.refreshLabels() } }
                launch { promotions?.refresh() }
                launch { newsletters?.refresh() }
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

    fun showPromotions() = repo.select(Mailbox.Promotions)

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

    // ---- Folders: create, rename, move, delete (iOS `MailboxesSheet`) ------------------------------------------

    private fun list(accountId: String): List<MailFolder> = repo.folders.value[accountId].orEmpty()

    private fun setManage(manage: FolderManage?) = status.update { it.copy(manage = manage) }

    /** The « + » of an account ([parent] null) or « Nouveau sous-dossier » of a folder. */
    fun newFolder(accountId: String, parent: FolderItem?) = setManage(FolderManage.Name(accountId, parent = parent))

    /** « Renommer »: only a folder of the user's own, INBOX and the special ones keep their name. */
    fun askRename(accountId: String, folder: FolderItem) {
        if (folder.own) setManage(FolderManage.Name(accountId, rename = folder))
    }

    fun askDelete(accountId: String, folder: FolderItem) {
        if (!folder.own) return
        val all = list(accountId)
        val subfolders = all.firstOrNull { it.path == folder.path }?.let { FolderRules.subfolders(all, it) } ?: 0
        setManage(FolderManage.Delete(accountId, folder, subfolders))
    }

    /** « Déplacer vers… »: the top of the account and every folder the server would take it under. */
    fun askMove(accountId: String, folder: FolderItem) {
        if (!folder.own) return
        val all = list(accountId)
        val moved = all.firstOrNull { it.path == folder.path } ?: return
        val choices = buildList {
            if (FolderRules.check(all, moved, null) == FolderRules.Check.Ok) add(MoveChoice(null, null, 0))
            all.sortedForDisplay().forEach { target ->
                if (FolderRules.check(all, moved, target.path) == FolderRules.Check.Ok) {
                    add(MoveChoice(target.path, target.kind(), target.depth))
                }
            }
        }
        val email = repo.accounts.value.orEmpty().firstOrNull { it.id == accountId }?.emailAddress.orEmpty()
        setManage(FolderManage.Move(accountId, email, folder, choices))
    }

    fun dismissManage() = setManage(null)

    fun clearNameError() = status.update { st ->
        val name = st.manage as? FolderManage.Name
        if (name?.error != null) st.copy(manage = name.copy(error = null)) else st
    }

    /**
     * « Créer » or « Renommer »: the name is checked here first (the rules of the server, and no folder of that name
     * at that place, which the server would only answer with a bare 500), then sent.
     */
    fun submitName(text: String) {
        val m = status.value.manage as? FolderManage.Name ?: return
        val name = text.trim()
        val all = list(m.accountId)
        val rename = m.rename
        val error = when (FolderRules.nameError(name)) {
            FolderRules.NameError.Empty -> FolderNameError.Empty
            FolderRules.NameError.TooLong -> FolderNameError.TooLong
            FolderRules.NameError.Invalid -> FolderNameError.Invalid
            null -> null
        } ?: run {
            val folder = rename?.let { r -> all.firstOrNull { it.path == r.path } }
            when {
                rename != null && name == rename.leaf -> null
                folder != null && FolderRules.taken(all, FolderRules.renamedPath(folder, name)) -> FolderNameError.Exists
                rename == null && FolderRules.taken(all, FolderRules.createdPath(all, name, m.parent?.path)) -> FolderNameError.Exists
                else -> null
            }
        }
        if (error != null) {
            setManage(m.copy(error = error))
            return
        }
        setManage(null)
        // The same name: nothing to ask the server.
        if (rename != null && name == rename.leaf) return
        if (!online()) return
        viewModelScope.launch {
            try {
                if (rename == null) {
                    repo.createFolder(m.accountId, name, m.parent?.path)
                    // A new subfolder is shown: its parent opens.
                    m.parent?.let { parent ->
                        val tree = state.value.sections.firstOrNull { it.chip.id == m.accountId }?.tree.orEmpty()
                        setFolders(m.accountId) { openFolder(tree, revealFolder(tree, it, parent.path), parent.path) }
                    }
                    show(MailboxesNotice.FolderCreated(name))
                } else {
                    val newPath = repo.renameFolder(m.accountId, rename.path, name)
                    follow(m.accountId, rename.path, newPath, rename.delimiter)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                fail(m.accountId, e, if (rename == null) FolderFailure.Create else FolderFailure.Rename)
            }
        }
    }

    /** « Supprimer le dossier »: the list leaves it for « Toutes les boîtes » when it was the one open. */
    fun confirmDelete() {
        val m = status.value.manage as? FolderManage.Delete ?: return
        setManage(null)
        if (!online()) return
        viewModelScope.launch {
            try {
                repo.deleteFolder(m.accountId, m.folder.path)
                val shown = repo.current.value
                if (shown is Mailbox.Folder && shown.accountId == m.accountId && shown.path == m.folder.path) repo.select(Mailbox.Unified)
                show(MailboxesNotice.FolderDeleted(m.folder.kind))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                fail(m.accountId, e, FolderFailure.Delete)
            }
        }
    }

    /** Moves the folder under [parentPath] (null: the top); « Annuler » on the notice takes it back. */
    fun moveTo(parentPath: String?) {
        val m = status.value.manage as? FolderManage.Move ?: return
        setManage(null)
        val before = list(m.accountId)
        val folder = before.firstOrNull { it.path == m.folder.path } ?: return
        if (!online()) return
        viewModelScope.launch {
            try {
                val newPath = repo.moveFolder(m.accountId, folder.path, parentPath)
                follow(m.accountId, folder.path, newPath, folder.delimiter)
                if (newPath != folder.path) {
                    val back = FolderRules.currentParent(before, folder)
                    show(MailboxesNotice.FolderMoved(m.folder.kind) { moveBack(m.accountId, newPath, back, folder.delimiter) })
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                fail(m.accountId, e, FolderFailure.Move, reload = true)
            }
        }
    }

    /** « Annuler » of the notice. */
    fun undoNotice() {
        val notice = status.value.notice as? MailboxesNotice.FolderMoved ?: return
        noticeJob?.cancel()
        status.update { it.copy(notice = null) }
        notice.undo()
    }

    private fun moveBack(accountId: String, path: String, parent: String?, delimiter: String?) {
        viewModelScope.launch {
            try {
                val restored = repo.moveFolder(accountId, path, parent)
                follow(accountId, path, restored, delimiter)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                fail(accountId, e, FolderFailure.Move, reload = true)
            }
        }
    }

    /** The list follows the folder it shows when it, or a folder holding it, changes path. */
    private fun follow(accountId: String, oldPath: String, newPath: String, delimiter: String?) {
        val shown = repo.current.value as? Mailbox.Folder ?: return
        if (shown.accountId != accountId || oldPath == newPath) return
        when {
            shown.path == oldPath -> repo.select(Mailbox.Folder(accountId, newPath))
            !delimiter.isNullOrEmpty() && shown.path.startsWith(oldPath + delimiter) ->
                repo.select(Mailbox.Folder(accountId, newPath + shown.path.substring(oldPath.length)))
        }
    }

    /** Folder changes are refused rather than queued without a network. */
    private fun online(): Boolean {
        if (repo.online.value) return true
        show(MailboxesNotice.FolderFailed(FolderFailure.Offline))
        return false
    }

    /** The server's reason (`code` of `mail.moveFolder`), else [fallback]; a folder gone reloads the list. */
    private suspend fun fail(accountId: String, e: Exception, fallback: FolderFailure, reload: Boolean = false) {
        val code = (e as? ApiException)?.payload?.code
        val failure = when {
            e is IOException -> FolderFailure.Network
            code == "protected" -> FolderFailure.Protected
            code == "into_itself" -> FolderFailure.IntoItself
            code == "exists" || (e is ApiException && e.status == 409) -> FolderFailure.Exists
            code == "no_hierarchy" -> FolderFailure.NoHierarchy
            code == "not_found" -> FolderFailure.NotFound
            else -> fallback
        }
        if (reload || failure == FolderFailure.NotFound) repo.refreshFoldersQuietly(accountId)
        show(MailboxesNotice.FolderFailed(failure))
    }

    private fun show(notice: MailboxesNotice) {
        noticeJob?.cancel()
        status.update { it.copy(notice = notice) }
        noticeJob = viewModelScope.launch {
            delay(if (notice is MailboxesNotice.FolderMoved) 8_000 else 4_000)
            status.update { if (it.notice === notice) it.copy(notice = null) else it }
        }
    }
}
