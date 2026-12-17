package io.selfhostr.plimail.feature.maillist.data

import android.util.Log
import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.LabelsApi
import io.selfhostr.plimail.api.endpoints.MailApi
import io.selfhostr.plimail.api.models.AccountWithAliases
import io.selfhostr.plimail.api.models.MailArchiveThreadsRequest
import io.selfhostr.plimail.api.models.MailBulkDeleteRequest
import io.selfhostr.plimail.api.models.MailBulkMoveRequest
import io.selfhostr.plimail.api.models.MailBulkMoveToAccountRequest
import io.selfhostr.plimail.api.models.MailBulkReadRequest
import io.selfhostr.plimail.api.models.MailBulkStarRequest
import io.selfhostr.plimail.api.models.MailCreateFolderRequest
import io.selfhostr.plimail.api.models.MailDeleteFolderRequest
import io.selfhostr.plimail.api.models.MailFolder
import io.selfhostr.plimail.api.models.MailLabel
import io.selfhostr.plimail.api.models.MailLabelApplyBody
import io.selfhostr.plimail.api.models.MailMarkAllReadRequest
import io.selfhostr.plimail.api.models.MailMoveFolderRequest
import io.selfhostr.plimail.api.models.MailRenameFolderRequest
import io.selfhostr.plimail.api.models.MailSyncFolderRequest
import io.selfhostr.plimail.api.models.MailSyncNowRequest
import io.selfhostr.plimail.api.models.MailThreadInFolder
import io.selfhostr.plimail.core.auth.ConversationGrouping
import io.selfhostr.plimail.core.database.MailCache
import io.selfhostr.plimail.core.designsystem.withLabels
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.NetworkMonitor
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.builtins.ListSerializer
import java.io.IOException
import javax.inject.Inject
import javax.inject.Singleton

/** The pages of one list read so far, in server order. */
data class MailPage(val rows: List<MailRow>, val nextCursor: String?, val total: Int) {
    val endReached: Boolean get() = nextCursor == null
}

enum class MailAction { Read, Unread, Star, Unstar, Archive, Delete, Junk, NotSpam, Label, Move, MarkAllRead }

/**
 * Why an action did not happen, worded by the screen (the web's `actionError`). [Offline]: the phone has no
 * network, the action was not even tried.
 */
enum class FailReason { Network, Offline, NoArchiveFolder, NoTrash, NoJunkFolder, Changed, NotFound, Other }

/** Something the user must be told about, after the screen already moved on (an action failed). */
data class MailFailure(val action: MailAction, val reason: FailReason, val count: Int)

/**
 * The mail lists, accounts and folders, kept in memory for the life of the app and on the phone ([cache]) for
 * the next start and for when there is no network. A list not in memory yet shows what the phone kept, then
 * what the server answers replaces it. Every action is optimistic: the lists change at once and a failure puts
 * back what did not happen and is reported on [failures]. Archive and trash hide their rows ([hidden]) until
 * the server answered; the « Annuler » window before them is the app's `UndoCenter`.
 */
@Singleton
class MailRepository @Inject constructor(
    private val mail: MailApi,
    private val accountsApi: AccountsApi,
    private val labelsApi: LabelsApi,
    private val cache: MailCache,
    network: NetworkMonitor,
    private val grouping: ConversationGrouping,
) {
    /** The phone has a network: without one, the screens refuse the actions rather than queue them. */
    val online: StateFlow<Boolean> = network.online

    /**
     * « Regrouper les mails par conversation » (Réglages): off by default, a row per mail as on the web; on, a
     * row per conversation (`threaded=true`).
     */
    val grouped: StateFlow<Boolean> = grouping.grouped

    private val _current = MutableStateFlow<Mailbox>(Mailbox.Unified)
    val current: StateFlow<Mailbox> = _current.asStateFlow()

    private val _pages = MutableStateFlow<Map<Mailbox, MailPage>>(emptyMap())
    val pages: StateFlow<Map<Mailbox, MailPage>> = _pages.asStateFlow()

    private val _hidden = MutableStateFlow<Set<String>>(emptySet())
    val hidden: StateFlow<Set<String>> = _hidden.asStateFlow()

    private val _accounts = MutableStateFlow<List<AccountWithAliases>?>(null)
    val accounts: StateFlow<List<AccountWithAliases>?> = _accounts.asStateFlow()

    private val _folders = MutableStateFlow<Map<String, List<MailFolder>>>(emptyMap())
    val folders: StateFlow<Map<String, List<MailFolder>>> = _folders.asStateFlow()

    private val _labels = MutableStateFlow<List<MailLabel>>(emptyList())

    /** The user's labels (`labels.list`); empty until the server answered. */
    val labels: StateFlow<List<MailLabel>> = _labels.asStateFlow()

    private val _unreadTotal = MutableStateFlow<Int?>(null)
    val unreadTotal: StateFlow<Int?> = _unreadTotal.asStateFlow()

    private val _failures = MutableSharedFlow<MailFailure>(extraBufferCapacity = 8)
    val failures: SharedFlow<MailFailure> = _failures.asSharedFlow()

    /** One page load at a time per list, so a scroll and a pull never append the same page twice. */
    private val loading = Mutex()

    /**
     * Writes to [cache] and [clear] one at a time; [clear] moves [generation] on, so an answer that arrives
     * after a sign-out is not written for the next user.
     */
    private val caching = Mutex()

    @Volatile
    private var generation = 0

    fun select(mailbox: Mailbox) {
        _current.value = mailbox
    }

    /** Forgets everything, on the phone too: on sign-out, so another user never sees this one's mail. */
    suspend fun clear() {
        _current.value = Mailbox.Unified
        _pages.value = emptyMap()
        _hidden.value = emptySet()
        _accounts.value = null
        _folders.value = emptyMap()
        _labels.value = emptyList()
        _unreadTotal.value = null
        caching.withLock {
            generation++
            try {
                cache.clear()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.e(TAG, "the mail kept on the phone could not be deleted at sign-out", e)
            }
        }
    }

    /** The accounts, and the folders of each, as kept, when nothing was read yet; then from the server. */
    suspend fun refreshAccounts() {
        if (_accounts.value == null) read { restoreAccounts() }
        val gen = generation
        val list = accountsApi.accountsList().bodyOrThrow().filter { it.enabled != false }
        _accounts.value = list
        keep(gen) {
            cache.putValue(ACCOUNTS, null, PlimailHttp.json.encodeToString(ListSerializer(AccountWithAliases.serializer()), list))
            // An account removed (or turned off) on the server: its mail leaves the phone.
            cache.keepAccounts(list.mapTo(HashSet()) { it.id })
        }
    }

    private suspend fun restoreAccounts() {
        val kept = cache.value(ACCOUNTS)?.let { decodeOrNull { PlimailHttp.json.decodeFromString(ListSerializer(AccountWithAliases.serializer()), it) } } ?: return
        val folders = kept.mapNotNull { a ->
            cache.value(foldersKey(a.id))?.let { decodeOrNull { PlimailHttp.json.decodeFromString(ListSerializer(MailFolder.serializer()), it) } }?.let { a.id to it }
        }
        if (_accounts.value == null) _accounts.value = kept
        _folders.update { known -> folders.toMap() + known }
    }

    suspend fun refreshFolders(accountId: String) {
        val gen = generation
        val list = mail.mailListFolders(accountId).bodyOrThrow()
        _folders.update { it + (accountId to list) }
        keep(gen) { cache.putValue(foldersKey(accountId), accountId, PlimailHttp.json.encodeToString(ListSerializer(MailFolder.serializer()), list)) }
    }

    /** Creates [name] under [parentPath] (the top of the account when null); answers the server's real path. */
    suspend fun createFolder(accountId: String, name: String, parentPath: String?): String =
        mail.mailCreateFolder(MailCreateFolderRequest(accountId = accountId, name = name, parentPath = parentPath)).bodyOrThrow().path
            .also { refreshFoldersQuietly(accountId) }

    /** Renames the folder's last level to [newName]; answers its new path. */
    suspend fun renameFolder(accountId: String, path: String, newName: String): String =
        mail.mailRenameFolder(MailRenameFolderRequest(accountId = accountId, oldPath = path, newName = newName)).bodyOrThrow().newPath
            .also { refreshFoldersQuietly(accountId) }

    /**
     * Moves the folder (and its subfolders) under [parentPath], to the top when null; answers its new path. A refusal
     * carries the server's `code`: `protected`, `into_itself`, `no_hierarchy`, `exists`, `not_found`.
     */
    suspend fun moveFolder(accountId: String, path: String, parentPath: String?): String =
        mail.mailMoveFolder(MailMoveFolderRequest(accountId = accountId, path = path, parentPath = parentPath)).bodyOrThrow().newPath
            .also { refreshFoldersQuietly(accountId) }

    /** Deletes the folder and its mail from the server; its subfolders stay. */
    suspend fun deleteFolder(accountId: String, path: String) {
        mail.mailDeleteFolder(MailDeleteFolderRequest(accountId = accountId, path = path)).bodyOrThrow()
        refreshFoldersQuietly(accountId)
    }

    /** After a folder change that the server made: a failed reload must not read as a failed change. */
    suspend fun refreshFoldersQuietly(accountId: String) {
        try {
            refreshFolders(accountId)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
        }
    }

    /**
     * The rows that stand for a whole conversation: only while the list is grouped. One mail per row (the
     * default), an action takes that mail alone, by its id, even on a row kept from a grouped list.
     */
    private fun conversationRows(ids: List<String>, rows: Map<String, MailRow>): List<String> =
        if (!grouping.grouped.value) emptyList() else ids.filter { rows[it]?.isConversation == true }

    /** The grouping as the server has it, once it is a server preference (see [ConversationGrouping]). */
    suspend fun refreshGrouping() = grouping.refresh()

    /**
     * The grouping changed: the lists read before have the other kind of rows. They are dropped from memory but
     * [mailbox], which stays on screen until it is read again.
     */
    fun keepOnlyPage(mailbox: Mailbox) = _pages.update { pages -> pages.filterKeys { it == mailbox } }

    suspend fun refreshLabels() {
        _labels.value = labelsApi.labelsList().bodyOrThrow().labels
    }

    suspend fun refreshUnread() {
        _unreadTotal.value = mail.mailUnreadCounts().bodyOrThrow().total
    }

    /**
     * Reads the first page again and replaces what was cached: new mail on top, removed mail gone. A list not
     * in memory shows what the phone kept of it meanwhile (without a next page: that waits for the server).
     */
    suspend fun loadFirst(mailbox: Mailbox) = loading.withLock {
        if (mailbox !in _pages.value) {
            read { cache.list(mailbox.key) }?.let { kept ->
                val page = MailPage(kept.rows.map { it.toRow() }, nextCursor = null, kept.total)
                _pages.update { if (mailbox in it) it else it + (mailbox to page) }
            }
        }
        val gen = generation
        val page = fetch(mailbox, cursor = null)
        _pages.update { it + (mailbox to page) }
        keep(gen) { cache.replaceList(mailbox.key, mailbox.accountId, page.rows.map { it.toCached() }, page.total) }
    }

    /** Appends the next page, if there is one. */
    suspend fun loadMore(mailbox: Mailbox) = loading.withLock {
        val before = _pages.value[mailbox] ?: return@withLock
        val cursor = before.nextCursor ?: return@withLock
        val gen = generation
        val next = fetch(mailbox, cursor)
        keep(gen) { cache.appendList(mailbox.key, mailbox.accountId, next.rows.map { it.toCached() }, next.total) }
        _pages.update { pages ->
            val now = pages[mailbox] ?: return@update pages
            val known = now.rows.mapTo(HashSet()) { it.id }
            pages + (mailbox to MailPage(now.rows + next.rows.filter { it.id !in known }, next.nextCursor, next.total))
        }
    }

    /**
     * Trash and Drafts list one row per message, as on the web: a delete there is permanent and acts on one
     * message at a time, so a conversation row would hide what it deletes. The folder kinds are read first when
     * the account's folders are not known yet.
     */
    private suspend fun flat(folder: Mailbox.Folder?): Boolean {
        if (folder == null) return false
        if (_folders.value[folder.accountId] == null) {
            try {
                refreshFolders(folder.accountId)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                return false
            }
        }
        val kind = _folders.value[folder.accountId]?.firstOrNull { it.path == folder.path }?.kind()
        return kind == FolderKind.Trash || kind == FolderKind.Drafts
    }

    private suspend fun fetch(mailbox: Mailbox, cursor: String?): MailPage {
        val folder = mailbox as? Mailbox.Folder
        val res = mail.mailListMessages(
            accountId = folder?.accountId,
            folder = folder?.path,
            label = (mailbox as? Mailbox.Label)?.id,
            limit = PAGE_SIZE,
            threaded = if (grouping.grouped.value && !flat(folder)) "true" else null,
            cursor = cursor,
        ).bodyOrThrow()
        return MailPage(res.rows(), res.nextCursor, res.total)
    }

    /** Asks the server to sync now (`mail.syncNow` or `mail.syncFolder`); 429 past 20 a minute, as the web. */
    suspend fun sync(mailbox: Mailbox) {
        when (mailbox) {
            Mailbox.Unified, is Mailbox.Label -> mail.mailSyncNow(MailSyncNowRequest()).bodyOrThrow()
            is Mailbox.Folder -> mail.mailSyncFolder(MailSyncFolderRequest(mailbox.accountId, mailbox.path)).bodyOrThrow()
        }
    }

    suspend fun setRead(ids: List<String>, read: Boolean) {
        val before = snapshot(ids)
        editRows(ids) { it.withRead(read) }
        try {
            mail.mailBulkRead(MailBulkReadRequest(ids, read)).bodyOrThrow()
            keepFlags(ids)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            restore(before)
            fail(if (read) MailAction.Read else MailAction.Unread, e, ids.size)
        }
    }

    suspend fun setStarred(ids: List<String>, starred: Boolean) {
        val before = snapshot(ids)
        editRows(ids) { it.copy(isStarred = starred) }
        try {
            mail.mailBulkStar(MailBulkStarRequest(ids, starred)).bodyOrThrow()
            keepFlags(ids)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            restore(before)
            fail(if (starred) MailAction.Star else MailAction.Unstar, e, ids.size)
        }
    }

    /** The reader marks a message read on the server when it opens it: the list shows it read meanwhile. */
    fun markReadLocally(id: String) = editRows(listOf(id)) { it.withRead(true) }

    /**
     * Archives now: the rows leave the list, and come back if the server refused. A conversation row takes
     * every mail of the conversation in its folder (`mail.archiveThreads`), a plain row its message.
     */
    suspend fun archive(ids: List<String>) {
        _hidden.update { it + ids }
        try {
            val rows = snapshot(ids)
            val conversations = conversationRows(ids, rows)
            val plain = ids - conversations.toSet()
            val done = HashSet<String>()
            var noFolder = false
            var error: Exception? = null
            if (plain.isNotEmpty()) {
                try {
                    val res = mail.mailBulkArchive(MailBulkDeleteRequest(plain)).bodyOrThrow()
                    done += res.archived
                    noFolder = res.noArchiveFolder.isNotEmpty()
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    error = e
                }
            }
            val threads = moveThreads(conversations.map { rows.getValue(it) }, archive = true)
            done += threads.done
            noFolder = noFolder || threads.noArchiveFolder
            error = error ?: threads.error
            dropRows(done)
            val failed = ids.size - done.size
            if (failed > 0) {
                if (error != null) fail(MailAction.Archive, error, failed)
                else _failures.emit(MailFailure(MailAction.Archive, if (noFolder) FailReason.NoArchiveFolder else FailReason.Other, failed))
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            fail(MailAction.Archive, e, ids.size)
        } finally {
            _hidden.update { it - ids.toSet() }
        }
    }

    /**
     * Sends to the trash now; the rows stay hidden until the server answered. A conversation row goes with all
     * its mails (`mail.trashThreads`): a move, never an expunge.
     */
    suspend fun trash(ids: List<String>) {
        _hidden.update { it + ids }
        try {
            val rows = snapshot(ids)
            val conversations = conversationRows(ids, rows)
            val plain = ids - conversations.toSet()
            val done = HashSet<String>()
            var reason: FailReason? = null
            var error: Exception? = null
            if (plain.isNotEmpty()) {
                try {
                    val res = mail.mailBulkDelete(MailBulkDeleteRequest(plain)).bodyOrThrow()
                    done += res.deleted
                    if (res.failed.isNotEmpty()) {
                        reason = when (res.failed.first().reason.value) {
                            "no_trash" -> FailReason.NoTrash
                            "changed" -> FailReason.Changed
                            "not_found" -> FailReason.NotFound
                            else -> FailReason.Other
                        }
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    error = e
                }
            }
            val threads = moveThreads(conversations.map { rows.getValue(it) }, archive = false)
            done += threads.done
            error = error ?: threads.error
            dropRows(done)
            val failed = ids.size - done.size
            if (failed > 0) {
                if (error != null) fail(MailAction.Delete, error, failed)
                else _failures.emit(MailFailure(MailAction.Delete, reason ?: FailReason.Other, failed))
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            fail(MailAction.Delete, e, ids.size)
        } finally {
            _hidden.update { it - ids.toSet() }
        }
    }

    private class ThreadsOutcome(val done: Set<String>, val noArchiveFolder: Boolean, val error: Exception?)

    /**
     * Archives or trashes conversation rows, 100 a request (the server's cap). A row is done when every mail
     * of its conversation moved; the answers come in the order of the request.
     */
    private suspend fun moveThreads(rows: List<MailRow>, archive: Boolean): ThreadsOutcome {
        val done = HashSet<String>()
        var noFolder = false
        var error: Exception? = null
        for (chunk in rows.chunked(THREADS_PER_REQUEST)) {
            val threads = chunk.map { MailThreadInFolder(threadId = it.threadId.orEmpty(), folder = it.folder, accountId = it.accountId) }
            try {
                val moved = if (archive) {
                    val res = mail.mailArchiveThreads(MailArchiveThreadsRequest(threads)).bodyOrThrow()
                    noFolder = noFolder || res.noArchiveFolder.isNotEmpty()
                    res.threads
                } else {
                    mail.mailTrashThreads(MailArchiveThreadsRequest(threads)).bodyOrThrow().threads
                }
                chunk.forEachIndexed { n, row ->
                    val answer = moved.getOrNull(n) ?: return@forEachIndexed
                    if (answer.moved.size >= answer.ids.size) done += row.id
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                error = e
            }
        }
        return ThreadsOutcome(done, noFolder, error)
    }

    /**
     * « Tout marquer comme lu » (`mail.markAllRead`), on whole folders ([targets]: account and path), not only the
     * rows loaded: those of [mailbox] turn read at once, and come back unread if no call took. Returns whether one did.
     */
    suspend fun markAllRead(mailbox: Mailbox?, targets: List<Pair<String, String>>): Boolean {
        val ids = mailbox?.let { _pages.value[it] }?.rows.orEmpty().filter { it.unread }.map { it.id }
        val before = snapshot(ids)
        editRows(ids) { it.copy(isRead = true, unreadCount = it.unreadCount?.let { 0 }) }
        var done = 0
        var error: Exception? = null
        for ((accountId, path) in targets) {
            try {
                mail.mailMarkAllRead(MailMarkAllReadRequest(accountId, path)).bodyOrThrow()
                done++
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                error = e
            }
        }
        if (done == 0) restore(before) else keepFlags(ids)
        error?.let { fail(MailAction.MarkAllRead, it, maxOf(1, ids.size)) }
        // The folders' counts and the badge follow.
        try {
            refreshUnread()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // The next read brings them.
        }
        _folders.update { all ->
            all.mapValues { (accountId, list) ->
                if (done == 0) list else list.map { f -> if (targets.any { it.first == accountId && it.second == f.path }) f.copy(unreadCount = 0, cachedUnreadCount = 0) else f }
            }
        }
        return done > 0
    }

    /**
     * Moves to the folder [path] of [accountId] (iOS `PlimailClient.move(rows:to:)`): the rows of that account by a
     * plain move (`mail.bulkMove`), the others to another account five at a time (`mail.bulkMoveToAccount`, where the
     * server copies, checks the copy, then removes the original), stopping at the first request that fails. The rows
     * stay hidden until the server answered; those it did not move come back.
     */
    suspend fun move(ids: List<String>, accountId: String, path: String) {
        _hidden.update { it + ids }
        try {
            val rows = snapshot(ids)
            val same = ids.filter { (rows[it]?.accountId ?: accountId) == accountId }
            val other = ids - same.toSet()
            val done = HashSet<String>()
            var error: Exception? = null
            if (same.isNotEmpty()) {
                try {
                    done += mail.mailBulkMove(MailBulkMoveRequest(same, path)).bodyOrThrow().moved
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    error = e
                }
            }
            for (chunk in other.chunked(CROSS_MOVE_CHUNK)) {
                try {
                    done += mail.mailBulkMoveToAccount(MailBulkMoveToAccountRequest(chunk, accountId, path)).bodyOrThrow().moved
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    error = error ?: e
                    break
                }
            }
            dropRows(done)
            val failed = ids.count { it !in done }
            if (failed > 0) {
                if (error != null) fail(MailAction.Move, error, failed) else _failures.emit(MailFailure(MailAction.Move, FailReason.Other, failed))
            }
        } finally {
            _hidden.update { it - ids.toSet() }
        }
    }

    /**
     * « Indésirable » (`mail.markSpam`, one call per message: the server picks the junk folder of the message's
     * account). Like archive, the rows stay hidden until the server answered; an account without a junk folder
     * (422) leaves its rows where they were and says so.
     */
    suspend fun junk(ids: List<String>) = moveToSpamState(ids, MailAction.Junk) { mail.mailMarkSpam(it).bodyOrThrow() }

    /** « Pas un spam » (`mail.markHam`): the server puts the messages back in the inbox of their account. */
    suspend fun notSpam(ids: List<String>) = moveToSpamState(ids, MailAction.NotSpam) { mail.mailMarkHam(it).bodyOrThrow() }

    private suspend fun moveToSpamState(ids: List<String>, action: MailAction, send: suspend (String) -> Unit) {
        _hidden.update { it + ids }
        try {
            val moved = ArrayList<String>()
            var noFolder = 0
            var other: Exception? = null
            for (id in ids) {
                try {
                    send(id)
                    moved += id
                } catch (e: CancellationException) {
                    throw e
                } catch (e: ApiException) {
                    if (e.status == 422) noFolder++ else {
                        other = e
                        break
                    }
                } catch (e: Exception) {
                    other = e
                    break
                }
            }
            dropRows(moved)
            val failed = ids.size - moved.size
            when {
                other != null -> fail(action, other, failed)
                failed > 0 -> _failures.emit(MailFailure(action, FailReason.NoJunkFolder, failed))
            }
        } finally {
            _hidden.update { it - ids.toSet() }
        }
    }

    /**
     * Puts and takes labels (`labels.apply`): the rows change at once, the ones the server refused (or all of them
     * on a failed call) go back. A list of one label is read again, as a message that lost the label leaves it.
     */
    suspend fun applyLabels(ids: List<String>, add: List<String>, remove: List<String>) {
        if (add.isEmpty() && remove.isEmpty()) return
        val before = snapshot(ids)
        editRows(ids) { it.copy(labels = withLabels(it.labels, add, remove)) }
        try {
            val res = labelsApi.labelsApply(MailLabelApplyBody(ids = ids, add = add.ifEmpty { null }, remove = remove.ifEmpty { null })).bodyOrThrow()
            val failed = res.failed.map { it.id }
            if (failed.isNotEmpty()) {
                restore(before.filterKeys { it in failed })
                _failures.emit(MailFailure(MailAction.Label, FailReason.Other, failed.size))
            }
            (current.value as? Mailbox.Label)?.let { runCatching { loadFirst(it) } }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            restore(before)
            fail(MailAction.Label, e, ids.size)
        }
    }

    private suspend fun fail(action: MailAction, e: Exception, count: Int) {
        val reason = when {
            e is IOException -> FailReason.Network
            e is ApiException && e.status == 404 -> FailReason.NotFound
            e is ApiException && e.status == 422 && action == MailAction.Delete -> FailReason.NoTrash
            else -> FailReason.Other
        }
        _failures.emit(MailFailure(action, reason, count))
    }

    private fun snapshot(ids: List<String>): Map<String, MailRow> {
        val wanted = ids.toSet()
        return _pages.value.values.flatMap { it.rows }.filter { it.id in wanted }.associateBy { it.id }
    }

    private fun restore(rows: Map<String, MailRow>) = editRows(rows.keys) { rows[it.id] ?: it }

    private fun editRows(ids: Collection<String>, edit: (MailRow) -> MailRow) {
        val wanted = ids.toSet()
        _pages.update { pages ->
            pages.mapValues { (_, page) -> page.copy(rows = page.rows.map { if (it.id in wanted) edit(it) else it }) }
        }
    }

    private suspend fun dropRows(ids: Collection<String>) {
        if (ids.isEmpty()) return
        val gen = generation
        keep(gen) { cache.remove(ids) }
        val gone = ids.toSet()
        _pages.update { pages ->
            pages.mapValues { (_, page) ->
                val rows = page.rows.filter { it.id !in gone }
                page.copy(rows = rows, total = (page.total - (page.rows.size - rows.size)).coerceAtLeast(0))
            }
        }
    }

    /** The flags the server just took, on the rows kept too. */
    private suspend fun keepFlags(ids: List<String>) {
        val gen = generation
        val rows = snapshot(ids).values.map { it.toCached() }
        keep(gen) { cache.updateFlags(rows) }
    }

    /**
     * Writes to the phone, unless a sign-out came since [gen] was read. A failed write is dropped: the cache
     * is a convenience, and the server still has the mail.
     */
    private suspend fun keep(gen: Int, write: suspend () -> Unit) = caching.withLock {
        if (gen != generation) return@withLock
        try {
            write()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "mail cache write failed", e)
        }
    }

    /** Reads from the phone; a failure is as if nothing was kept (the server is still asked). */
    private suspend fun <T> read(block: suspend () -> T): T? = try {
        block()
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Log.w(TAG, "mail cache read failed", e)
        null
    }

    companion object {
        const val PAGE_SIZE = 50

        /** Messages per request of a move to another account: the server copies them one by one. */
        private const val CROSS_MOVE_CHUNK = 5

        /** The server's cap on conversations per request. */
        private const val THREADS_PER_REQUEST = 100
        private const val TAG = "MailRepository"
        private const val ACCOUNTS = "accounts"

        private fun foldersKey(accountId: String) = "folders:$accountId"
    }
}

/** The user's own addresses, lower case: every account's address and its aliases (iOS `MailStore.ownAddresses`). */
fun ownAddresses(accounts: List<AccountWithAliases>?): Set<String> =
    accounts.orEmpty().flatMapTo(HashSet()) { a -> listOf(a.emailAddress.lowercase()) + a.aliases.map { it.email.lowercase() } }

/** A list's name in the cache. */
internal val Mailbox.key: String
    get() = when (this) {
        Mailbox.Unified -> "unified"
        is Mailbox.Folder -> "folder:$accountId:$path"
        is Mailbox.Label -> "label:$id"
    }

/** The account a list belongs to; null for the unified inbox, which mixes them. */
internal val Mailbox.accountId: String?
    get() = (this as? Mailbox.Folder)?.accountId

/** A kept value written by an older version may not read anymore: then it is as if nothing was kept. */
private inline fun <T> decodeOrNull(decode: () -> T): T? = try {
    decode()
} catch (_: IllegalArgumentException) {
    null
}
