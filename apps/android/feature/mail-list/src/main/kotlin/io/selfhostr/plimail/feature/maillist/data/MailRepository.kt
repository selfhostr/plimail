package io.selfhostr.plimail.feature.maillist.data

import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.MailApi
import io.selfhostr.plimail.api.models.AccountWithAliases
import io.selfhostr.plimail.api.models.MailBulkDeleteRequest
import io.selfhostr.plimail.api.models.MailBulkReadRequest
import io.selfhostr.plimail.api.models.MailBulkStarRequest
import io.selfhostr.plimail.api.models.MailFolder
import io.selfhostr.plimail.api.models.MailSyncFolderRequest
import io.selfhostr.plimail.api.models.MailSyncNowRequest
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.IOException
import java.util.concurrent.atomic.AtomicBoolean
import javax.inject.Inject
import javax.inject.Singleton

/** The pages of one list read so far, in server order. */
data class MailPage(val rows: List<MailRow>, val nextCursor: String?, val total: Int) {
    val endReached: Boolean get() = nextCursor == null
}

enum class MailAction { Read, Unread, Star, Unstar, Archive, Delete }

/** Why an action did not happen, worded by the screen (the web's `actionError`). */
enum class FailReason { Network, NoArchiveFolder, NoTrash, Changed, NotFound, Other }

/** Something the user must be told about, after the screen already moved on (an action failed). */
data class MailFailure(val action: MailAction, val reason: FailReason, val count: Int)

/** A trash held back for its « Annuler » window. */
interface PendingTrash {
    val ids: List<String>

    /** Puts the messages back if the trash was not sent yet; true when it was undone. */
    fun undo(): Boolean
}

/**
 * The mail lists, accounts and folders, kept in memory for the life of the app (the offline store comes
 * later). Every action is optimistic: the cache changes at once and a failure puts back what did not happen
 * and is reported on [failures]. Archive and trash hide their rows ([hidden]) until the server answered; a
 * trash waits [undoWindowMs] first, on [scope], so leaving the screen does not cancel it.
 */
@Singleton
class MailRepository internal constructor(
    private val mail: MailApi,
    private val accountsApi: AccountsApi,
    private val scope: CoroutineScope,
    val undoWindowMs: Long,
) {
    @Inject
    constructor(mail: MailApi, accountsApi: AccountsApi) :
        this(mail, accountsApi, CoroutineScope(SupervisorJob() + Dispatchers.IO), UNDO_WINDOW_MS)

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

    private val _unreadTotal = MutableStateFlow<Int?>(null)
    val unreadTotal: StateFlow<Int?> = _unreadTotal.asStateFlow()

    private val _failures = MutableSharedFlow<MailFailure>(extraBufferCapacity = 8)
    val failures: SharedFlow<MailFailure> = _failures.asSharedFlow()

    /** One page load at a time per list, so a scroll and a pull never append the same page twice. */
    private val loading = Mutex()

    fun select(mailbox: Mailbox) {
        _current.value = mailbox
    }

    /** Forgets everything: on sign-out, so another user never sees this one's mail. */
    fun clear() {
        _current.value = Mailbox.Unified
        _pages.value = emptyMap()
        _hidden.value = emptySet()
        _accounts.value = null
        _folders.value = emptyMap()
        _unreadTotal.value = null
    }

    suspend fun refreshAccounts() {
        _accounts.value = accountsApi.accountsList().bodyOrThrow().filter { it.enabled != false }
    }

    suspend fun refreshFolders(accountId: String) {
        val list = mail.mailListFolders(accountId).bodyOrThrow()
        _folders.update { it + (accountId to list) }
    }

    suspend fun refreshUnread() {
        _unreadTotal.value = mail.mailUnreadCounts().bodyOrThrow().total
    }

    /** Reads the first page again and replaces what was cached: new mail on top, removed mail gone. */
    suspend fun loadFirst(mailbox: Mailbox) = loading.withLock {
        val page = fetch(mailbox, cursor = null)
        _pages.update { it + (mailbox to page) }
    }

    /** Appends the next page, if there is one. */
    suspend fun loadMore(mailbox: Mailbox) = loading.withLock {
        val before = _pages.value[mailbox] ?: return@withLock
        val cursor = before.nextCursor ?: return@withLock
        val next = fetch(mailbox, cursor)
        _pages.update { pages ->
            val now = pages[mailbox] ?: return@update pages
            val known = now.rows.mapTo(HashSet()) { it.id }
            pages + (mailbox to MailPage(now.rows + next.rows.filter { it.id !in known }, next.nextCursor, next.total))
        }
    }

    private suspend fun fetch(mailbox: Mailbox, cursor: String?): MailPage {
        val folder = mailbox as? Mailbox.Folder
        val res = mail.mailListMessages(
            accountId = folder?.accountId,
            folder = folder?.path,
            limit = PAGE_SIZE.toString(),
            threaded = "true",
            cursor = cursor,
        ).bodyOrThrow()
        return MailPage(res.rows(), res.nextCursor, res.total ?: 0)
    }

    /** Asks the server to sync now (`mail.syncNow` or `mail.syncFolder`); 429 past 20 a minute, as the web. */
    suspend fun sync(mailbox: Mailbox) {
        when (mailbox) {
            Mailbox.Unified -> mail.mailSyncNow(MailSyncNowRequest()).bodyOrThrow()
            is Mailbox.Folder -> mail.mailSyncFolder(MailSyncFolderRequest(mailbox.accountId, mailbox.path)).bodyOrThrow()
        }
    }

    suspend fun setRead(ids: List<String>, read: Boolean) {
        val before = snapshot(ids)
        editRows(ids) { it.withRead(read) }
        try {
            mail.mailBulkRead(MailBulkReadRequest(ids, read)).bodyOrThrow()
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
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            restore(before)
            fail(if (starred) MailAction.Star else MailAction.Unstar, e, ids.size)
        }
    }

    /** The reader marks a message read on the server when it opens it: the list shows it read meanwhile. */
    fun markReadLocally(id: String) = editRows(listOf(id)) { it.withRead(true) }

    /** Archives at once (no undo, as the web): the rows leave the list, and come back if the server refused. */
    suspend fun archive(ids: List<String>) {
        _hidden.update { it + ids }
        try {
            val res = mail.mailBulkArchive(MailBulkDeleteRequest(ids)).bodyOrThrow()
            dropRows(res.archived)
            val failed = ids - res.archived.toSet()
            if (failed.isNotEmpty()) {
                val reason = if (res.noArchiveFolder.isNotEmpty()) FailReason.NoArchiveFolder else FailReason.Other
                _failures.emit(MailFailure(MailAction.Archive, reason, failed.size))
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            fail(MailAction.Archive, e, ids.size)
        } finally {
            _hidden.update { it - ids.toSet() }
        }
    }

    /** Hides the rows now and sends the trash after the undo window, unless [PendingTrash.undo] came first. */
    fun trash(ids: List<String>): PendingTrash {
        _hidden.update { it + ids }
        // Set once, by whichever comes first: the end of the window (send) or « Annuler » (put back).
        val decided = AtomicBoolean(false)
        val job: Job = scope.launch {
            delay(undoWindowMs)
            if (decided.compareAndSet(false, true)) sendTrash(ids)
        }
        return object : PendingTrash {
            override val ids = ids

            override fun undo(): Boolean {
                if (!decided.compareAndSet(false, true)) return false
                job.cancel()
                _hidden.update { it - ids.toSet() }
                return true
            }
        }
    }

    private suspend fun sendTrash(ids: List<String>) {
        try {
            val res = mail.mailBulkDelete(MailBulkDeleteRequest(ids)).bodyOrThrow()
            dropRows(res.deleted)
            if (res.failed.isNotEmpty()) {
                val reason = when (res.failed.first().reason.value) {
                    "no_trash" -> FailReason.NoTrash
                    "changed" -> FailReason.Changed
                    "not_found" -> FailReason.NotFound
                    else -> FailReason.Other
                }
                _failures.emit(MailFailure(MailAction.Delete, reason, res.failed.size))
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            fail(MailAction.Delete, e, ids.size)
        } finally {
            _hidden.update { it - ids.toSet() }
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

    private fun dropRows(ids: Collection<String>) {
        if (ids.isEmpty()) return
        val gone = ids.toSet()
        _pages.update { pages ->
            pages.mapValues { (_, page) ->
                val rows = page.rows.filter { it.id !in gone }
                page.copy(rows = rows, total = (page.total - (page.rows.size - rows.size)).coerceAtLeast(0))
            }
        }
    }

    companion object {
        const val PAGE_SIZE = 50

        /** How long « Annuler » stays offered after a trash; the screen shows its toast as long. */
        const val UNDO_WINDOW_MS = 5_000L
    }
}
