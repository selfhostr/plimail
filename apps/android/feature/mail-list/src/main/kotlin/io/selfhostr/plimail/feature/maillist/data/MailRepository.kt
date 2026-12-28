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
import io.selfhostr.plimail.core.network.MailNews
import io.selfhostr.plimail.core.network.NetworkMonitor
import io.selfhostr.plimail.core.network.PictureCache
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.network.bodyOrThrow
import io.selfhostr.plimail.core.network.meansNoServer
import io.selfhostr.plimail.core.ui.ToastText
import io.selfhostr.plimail.core.ui.UndoCenter
import io.selfhostr.plimail.core.ui.forToast
import io.selfhostr.plimail.feature.maillist.messageRes
import io.selfhostr.plimail.feature.maillist.offline.OfflineMail
import io.selfhostr.plimail.feature.maillist.offline.epochMs
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.builtins.ListSerializer
import java.io.IOException
import java.util.concurrent.atomic.AtomicInteger
import javax.inject.Inject
import javax.inject.Singleton

/**
 * The pages of one list read so far, in server order. [phone]: the ids of the rows at the end that only the phone gave,
 * below what the server was asked: they go when the server gives that part.
 *
 * [starts]: where each page after the first began, to read it again alone. [unchecked]: the rows further down that were not
 * read again since the first page was; one of them may have left the folder. [owed]: how many rows fewer than before the
 * server counts, that no page read since explains: while it is not 0, some row further down is not there any more.
 */
data class MailPage(
    val rows: List<MailRow>,
    val nextCursor: String?,
    val total: Int,
    val phone: Set<String> = emptySet(),
    val starts: List<PageStart> = emptyList(),
    val unchecked: Set<String> = emptySet(),
    val owed: Int = 0,
) {
    val endReached: Boolean get() = nextCursor == null
}

/** The page the server gives for [cursor]: what comes after the row [afterId], of [afterDate], which may have left since. */
data class PageStart(val cursor: String, val afterId: String, val afterDate: String?)

enum class MailAction { Read, Unread, Star, Unstar, Archive, Delete, Junk, NotSpam, Label, Move, MarkAllRead }

/**
 * Why an action did not happen, worded by the screen (the web's `actionError`). [Offline]: the phone has no
 * network, the action was not even tried.
 */
enum class FailReason { Network, Offline, NoArchiveFolder, NoTrash, NoJunkFolder, Changed, NotFound, Other }

/**
 * Something the user must be told about, after the screen already moved on (an action failed). [subject]: of the mail,
 * when it was one, for the telling after the person left the screen or the app.
 */
data class MailFailure(val action: MailAction, val reason: FailReason, val count: Int, val subject: String? = null)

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
    /** Keeps the recent mail on the phone after each list read; none in most tests. */
    private val offline: OfflineMail? = null,
    /** The pictures kept on the phone, erased with the mail. */
    private val pictures: PictureCache? = null,
    /** Where a refusal goes that nobody on screen would see: told at the next opening. */
    private val undo: UndoCenter? = null,
    /** Which accounts file their promotions; its state goes with the rest at sign-out. */
    private val promotions: PromotionsRepository? = null,
    private val newsletters: NewslettersRepository? = null,
) {
    init {
        if (pictures != null) cache.onGone = pictures::forgetThumbnails
    }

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

    /** The scheduled mails that wait to leave, or for the person. */
    private val _scheduledCount = MutableStateFlow(0)
    val scheduledCount: StateFlow<Int> = _scheduledCount.asStateFlow()

    private val _failures = MutableSharedFlow<MailFailure>(extraBufferCapacity = 8)
    val failures: SharedFlow<MailFailure> = _failures.asSharedFlow()

    /** One page load at a time per list, so a scroll and a pull never append the same page twice. */
    private val loading = Mutex()

    /** Moves on at each change made here: a page asked before it is older than the list. */
    private val edits = AtomicInteger()

    /** When mail was last moved from here (`System.nanoTime`): the server tells it back. */
    @Volatile
    var movedHereAt = System.nanoTime() - 3_600_000_000_000L
        private set

    private val _rowChanges = MutableSharedFlow<(List<MailRow>) -> List<MailRow>>(extraBufferCapacity = 64)

    /** What was done to the rows of the lists, for the rows kept elsewhere (the answers of a search). */
    val rowChanges: SharedFlow<(List<MailRow>) -> List<MailRow>> = _rowChanges.asSharedFlow()

    /** Moves on at each sign-out: an answer to the one who left is not shown to the next one. */
    @Volatile
    private var session = 0

    fun select(mailbox: Mailbox) {
        _current.value = mailbox
    }

    /**
     * Forgets everything, on the phone too: on sign-out, so another user never sees this one's mail. The one erase of the
     * app, whatever ended the session. What is still being downloaded is not written, and an erase cut short by the end of
     * the process is finished at the next start, before anything is read ([MailCache.clear]).
     */
    suspend fun clear() {
        session++
        _current.value = Mailbox.Unified
        _pages.value = emptyMap()
        _hidden.value = emptySet()
        _accounts.value = null
        _folders.value = emptyMap()
        _labels.value = emptyList()
        _unreadTotal.value = null
        _scheduledCount.value = 0
        offline?.stop()
        promotions?.clear()
        newsletters?.clear()
        // To its end once begun, whoever asked for it.
        withContext(NonCancellable) {
            // Before the mail: whose mail this is goes with it, and says at the next start whether an erase is still due.
            try {
                withContext(Dispatchers.IO) { pictures?.clear() }
            } catch (e: Exception) {
                Log.e(TAG, "the pictures kept on the phone could not all be deleted at sign-out", e)
            }
            try {
                cache.clear()
            } catch (e: Exception) {
                Log.e(TAG, "the mail kept on the phone could not be deleted at sign-out", e)
            }
        }
    }

    /** Signed in as [owner]: mail kept for someone else (their erase failed) goes. */
    suspend fun belongsTo(owner: String) {
        val kept = read { cache.value(OWNER) }
        if (kept == owner) return
        if (kept != null) clear()
        keep(cache.generation) { cache.putValue(OWNER, null, owner) }
    }

    /** The accounts, and the folders of each, as kept, when nothing was read yet; then from the server. */
    suspend fun refreshAccounts() {
        if (_accounts.value == null) read { restoreAccounts() }
        val gen = cache.generation
        val asked = session
        val list = accountsApi.accountsList().bodyOrThrow().filter { it.enabled != false }
        if (asked != session) return
        _accounts.value = list
        keep(gen) {
            cache.putValue(ACCOUNTS, null, PlimailHttp.json.encodeToString(ListSerializer(AccountWithAliases.serializer()), list))
            // An account removed (or turned off) on the server: its mail leaves the phone.
            cache.keepAccounts(list.mapTo(HashSet()) { it.id })
        }
    }

    private suspend fun restoreAccounts() {
        val asked = session
        val kept = cache.value(ACCOUNTS)?.let { decodeOrNull { PlimailHttp.json.decodeFromString(ListSerializer(AccountWithAliases.serializer()), it) } } ?: return
        val folders = kept.mapNotNull { a ->
            cache.value(foldersKey(a.id))?.let { decodeOrNull { PlimailHttp.json.decodeFromString(ListSerializer(MailFolder.serializer()), it) } }?.let { a.id to it }
        }
        if (asked != session) return
        if (_accounts.value == null) _accounts.value = kept
        _folders.update { known -> folders.toMap() + known }
    }

    suspend fun refreshFolders(accountId: String) {
        val gen = cache.generation
        val asked = session
        val list = mail.mailListFolders(accountId).bodyOrThrow()
        if (asked != session) return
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
        val counts = mail.mailUnreadCounts().bodyOrThrow()
        _unreadTotal.value = counts.total
        _scheduledCount.value = (counts.scheduled.pending + counts.scheduled.attention).toInt()
    }

    /**
     * Reads the first page again and replaces what was cached: new mail on top, removed mail gone. What the phone kept
     * shows at once, whatever another list waits for: the whole of a list not in memory, the mail that came since for one
     * that is. When the server does not answer, everything kept of the list is there to scroll.
     *
     * [keepOlder]: a quiet read, that the user did not ask for: the next pages read before stay under the first one, so the
     * list keeps its length and its place ([mergeFirst]).
     */
    suspend fun loadFirst(mailbox: Mailbox, keepOlder: Boolean = false) {
        read { showKept(mailbox, all = false) }
        loading.withLock {
            val gen = cache.generation
            val asked = session
            val readAt = System.currentTimeMillis()
            val grouped = grouping.grouped.value
            val page = try {
                fetch(mailbox, cursor = null)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (e.meansNoServer()) read { showKept(mailbox, all = true) }
                throw e
            }
            if (asked != session) return
            withContext(Dispatchers.Default) {
                _pages.update { pages ->
                    val known = pages[mailbox].takeIf { keepOlder && grouped == grouping.grouped.value }
                    if (asked != session) pages else pages + (mailbox to (known?.let { mergeFirst(it, page, grouped) } ?: page))
                }
            }
            keep(gen) {
                cache.replaceList(mailbox.key, mailbox.accountId, page.rows.map { it.toCached() }, page.total)
                // One mail per row: a kept one missing from this page left the folder. A conversation hides its mails.
                if (!grouped && !grouping.grouped.value) {
                    val from = if (page.endReached) 1 else page.rows.minOfOrNull { epochMs(it.date) }?.plus(1)
                    val seen = page.rows.mapTo(HashSet()) { it.id }
                    // Of every inbox, only those the page shows: one taken out of « Toutes » on the web has none there either.
                    val answered = page.rows.mapTo(HashSet()) { it.accountId }
                    folder(mailbox)?.let { (accounts, path) ->
                        if (from != null) accounts.filter { mailbox != Mailbox.Unified || it in answered }.forEach { cache.leftFolder(it, path, seen, from, readAt) }
                    }
                }
            }
            offline?.listRefreshed(page.rows)
        }
    }

    /**
     * Adds to the list what the phone keeps: a list not in memory starts from the one last read. [all]: also the mail
     * older than the rows of a list that has a next page (the server does not give it now).
     */
    private suspend fun showKept(mailbox: Mailbox, all: Boolean) {
        val asked = session
        val gen = cache.generation
        val inMemory = _pages.value[mailbox]
        val base = inMemory ?: cache.list(mailbox.key)?.let { kept -> MailPage(kept.rows.map { it.toRow() }, nextCursor = null, kept.total) }
        val kept = folder(mailbox)?.let { (accounts, path) -> cache.folderRows(accounts, path) }.orEmpty()
        if (base == null && kept.isEmpty()) return
        // Not from the server: the whole of it goes when the server answers.
        val before = (base ?: MailPage(emptyList(), null, 0)).let { b -> if (inMemory == null) b.copy(phone = b.rows.mapTo(HashSet()) { it.id }) else b }
        val served = before.rows.filter { it.id !in before.phone }.mapTo(HashSet()) { it.id }
        val merged = withContext(Dispatchers.Default) {
            val rows = withKept(before.rows, kept.map { it.toRow() }, grouped = grouping.grouped.value, older = all || served.isEmpty())
            val phone = rows.drop(rows.indexOfLast { it.id in served } + 1).mapTo(HashSet()) { it.id }
            before.copy(rows = rows, total = maxOf(before.total, rows.size), phone = phone)
        }
        _pages.update { pages ->
            // Read from the server meanwhile: that is newer. Signed out meanwhile: it is not for the next one.
            if (asked != session || gen != cache.generation || pages[mailbox] !== inMemory) pages else pages + (mailbox to merged)
        }
    }

    /** The folder a list shows, and the accounts it is taken from; null for a label. */
    private suspend fun folder(mailbox: Mailbox): Pair<List<String>, String>? = when (mailbox) {
        is Mailbox.Folder -> listOf(mailbox.accountId) to mailbox.path
        is Mailbox.Label, Mailbox.Promotions -> null
        Mailbox.Unified -> {
            if (_accounts.value == null) read { restoreAccounts() }
            _accounts.value.orEmpty().filter { it.includeInUnifiedInbox }.map { it.id } to "INBOX"
        }
    }

    /** Appends the next page, if there is one. */
    suspend fun loadMore(mailbox: Mailbox) = loading.withLock {
        val before = _pages.value[mailbox] ?: return@withLock
        val cursor = before.nextCursor ?: return@withLock
        val gen = cache.generation
        val next = try {
            fetch(mailbox, cursor)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (e.meansNoServer()) read { showKept(mailbox, all = true) }
            throw e
        }
        keep(gen) { cache.appendList(mailbox.key, mailbox.accountId, next.rows.map { it.toCached() }, next.total) }
        _pages.update { pages ->
            val now = pages[mailbox] ?: return@update pages
            val served = now.rows.filter { it.id !in now.phone }
            val known = served.mapTo(HashSet()) { it.id }
            val start = served.lastOrNull()?.let { PageStart(cursor, it.id, it.date) }
            pages + (mailbox to now.copy(
                rows = served + next.rows.filter { it.id !in known }, nextCursor = next.nextCursor, total = next.total, phone = emptySet(),
                starts = now.starts + listOfNotNull(start),
                // Only what was not read yet moved the count.
                owed = if (now.unchecked.isEmpty()) 0 else now.owed + now.total - next.total,
            ))
        }
    }

    /** Whether [checkNear] has something to read for a screen that shows the rows from [first] to [last]. */
    fun toCheck(mailbox: Mailbox, first: String, last: String): Boolean = _pages.value[mailbox]?.toCheck(first, last) != null

    /**
     * Reads again one page further down than the first, for a screen that shows the rows from [first] to [last]: the one in
     * view, else, when the server's count says that a row is missing somewhere, the nearest not read yet. What left the
     * folder goes, what changed changes, every other row stays where it is. [settled] is waited for before the rows change.
     * False when nothing came of it (nothing to read, or the list changed meanwhile).
     */
    suspend fun checkNear(mailbox: Mailbox, first: String, last: String, settled: suspend () -> Unit = {}): Boolean {
        val gen = cache.generation
        val asked = session
        val grouped = grouping.grouped.value
        val (start, fresh, before) = loading.withLock {
            val start = _pages.value[mailbox]?.toCheck(first, last) ?: return false
            val before = edits.get()
            Triple(start, fetch(mailbox, start.cursor), before)
        }
        settled()
        var gone = emptyList<MailRow>()
        var done = false
        withContext(Dispatchers.Default) {
            _pages.update { pages ->
                val now = pages[mailbox]
                done = now != null && asked == session && grouped == grouping.grouped.value && before == edits.get() && start in now.starts
                if (now == null || !done) return@update pages
                val merged = mergePage(now, start, fresh, grouped)
                val ids = merged.rows.mapTo(HashSet()) { it.id }
                gone = now.rows.filter { it.id !in ids }
                pages + (mailbox to merged)
            }
        }
        // The phone's copy too, or it would bring them back; as at the first page, not from a conversation nor a label.
        if (done && !grouped && mailbox !is Mailbox.Label) {
            val answered = fresh.rows.mapTo(HashSet()) { it.accountId }
            val left = gone.filter { mailbox is Mailbox.Folder || it.accountId in answered }.map { it.id }
            if (left.isNotEmpty()) keep(gen) { cache.remove(left) }
        }
        return done
    }

    /** What the server says some messages are now ([MailNews.Flagged]), without a request. */
    fun flagged(changes: List<MailNews.Flags>) {
        val byId = changes.associateBy { it.id }
        val different = _pages.value.values.any { page -> page.rows.any { row -> byId[row.id]?.let { row.flagged(it) != row } == true } }
        if (different) editRows(byId.keys) { row -> byId[row.id]?.let { row.flagged(it) } ?: row }
    }

    private fun MailRow.flagged(f: MailNews.Flags) =
        (f.read?.let { withRead(it) } ?: this).let { it.copy(isStarred = f.starred ?: it.isStarred, labels = f.labels ?: it.labels) }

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
            // The view that joins the Promotions folders of the accounts: a folder name and no account.
            folder = if (mailbox == Mailbox.Promotions) "Promotions" else folder?.path,
            label = (mailbox as? Mailbox.Label)?.id,
            limit = PAGE_SIZE,
            threaded = if (grouping.grouped.value && !flat(folder)) "true" else null,
            cursor = cursor,
        ).bodyOrThrow()
        return withContext(Dispatchers.Default) { MailPage(res.rows(), res.nextCursor, res.total) }
    }

    /** Asks the server to sync now (`mail.syncNow` or `mail.syncFolder`); 429 past 20 a minute, as the web. */
    suspend fun sync(mailbox: Mailbox) {
        when (mailbox) {
            Mailbox.Unified, Mailbox.Promotions, is Mailbox.Label -> mail.mailSyncNow(MailSyncNowRequest()).bodyOrThrow()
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
            fail(if (starred) MailAction.Star else MailAction.Unstar, e, ids.size, subjectOf(before, ids))
        }
    }

    /** The reader marks a message read on the server when it opens it: the list shows it read meanwhile. */
    fun markReadLocally(id: String) = editRows(listOf(id)) { it.withRead(true) }

    /** The row of a mail in the lists read so far: what the reader shows while it reads the message. */
    fun row(id: String): MailRow? = _pages.value.values.firstNotNullOfOrNull { page -> page.rows.firstOrNull { it.id == id } }

    /**
     * What the reader changed on the server: only the first page of a list is read again on the way back, so a row further
     * down learns it here.
     */
    fun changedInReader(id: String, read: Boolean? = null, starred: Boolean? = null, labels: List<String>? = null) =
        editRows(listOf(id)) { row ->
            (if (read != null) row.withRead(read) else row).let { it.copy(isStarred = starred ?: it.isStarred, labels = labels ?: it.labels) }
        }

    /** As [changedInReader]: these left their folder, or the server no longer has them. */
    suspend fun goneInReader(ids: List<String>) = dropRows(ids)

    /**
     * Archives now: the rows leave the list, and come back if the server refused. A conversation row takes
     * every mail of the conversation in its folder (`mail.archiveThreads`), a plain row its message.
     */
    suspend fun archive(ids: List<String>) {
        movedHereAt = System.nanoTime()
        _hidden.update { it + ids }
        val rows = snapshot(ids)
        val subject = subjectOf(rows, ids)
        try {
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
                if (error != null) fail(MailAction.Archive, error, failed, subject)
                else report(MailFailure(MailAction.Archive, if (noFolder) FailReason.NoArchiveFolder else FailReason.Other, failed, subject))
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            fail(MailAction.Archive, e, ids.size, subject)
        } finally {
            _hidden.update { it - ids.toSet() }
        }
    }

    /**
     * Sends to the trash now; the rows stay hidden until the server answered. A conversation row goes with all
     * its mails (`mail.trashThreads`): a move, never an expunge.
     */
    suspend fun trash(ids: List<String>) {
        movedHereAt = System.nanoTime()
        _hidden.update { it + ids }
        val rows = snapshot(ids)
        val subject = subjectOf(rows, ids)
        try {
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
                if (error != null) fail(MailAction.Delete, error, failed, subject)
                else report(MailFailure(MailAction.Delete, reason ?: FailReason.Other, failed, subject))
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            fail(MailAction.Delete, e, ids.size, subject)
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
        movedHereAt = System.nanoTime()
        _hidden.update { it + ids }
        val rows = snapshot(ids)
        val subject = subjectOf(rows, ids)
        try {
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
                if (error != null) fail(MailAction.Move, error, failed, subject) else report(MailFailure(MailAction.Move, FailReason.Other, failed, subject))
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
        movedHereAt = System.nanoTime()
        _hidden.update { it + ids }
        val subject = subjectOf(snapshot(ids), ids)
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
                other != null -> fail(action, other, failed, subject)
                failed > 0 -> report(MailFailure(action, FailReason.NoJunkFolder, failed, subject))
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
                report(MailFailure(MailAction.Label, FailReason.Other, failed.size))
            }
            (current.value as? Mailbox.Label)?.let { runCatching { loadFirst(it) } }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            restore(before)
            fail(MailAction.Label, e, ids.size)
        }
    }

    /**
     * A refusal: the list on screen says it. When the person is not looking at the app, or no list listens, it is told at
     * their next opening instead, with the subject of the mail, once.
     */
    private suspend fun report(failure: MailFailure) {
        val listening = _failures.subscriptionCount.value > 0
        val away = undo?.visible?.invoke() == false
        if (undo != null && (away || !listening)) undo.tellLater(ToastText(failure.messageRes(), subject = failure.subject.forToast()))
        else _failures.emit(failure)
    }

    /** The subject of the mail, when the action was on one only: what a refusal told later says to name it. */
    private fun subjectOf(rows: Map<String, MailRow>, ids: List<String>): String? = ids.singleOrNull()?.let { rows[it]?.subject }

    private suspend fun fail(action: MailAction, e: Exception, count: Int, subject: String? = null) {
        val reason = when {
            e is IOException -> FailReason.Network
            e is ApiException && e.status == 404 -> FailReason.NotFound
            e is ApiException && e.status == 422 && action == MailAction.Delete -> FailReason.NoTrash
            else -> FailReason.Other
        }
        report(MailFailure(action, reason, count, subject))
    }

    private fun snapshot(ids: List<String>): Map<String, MailRow> {
        val wanted = ids.toSet()
        return _pages.value.values.flatMap { it.rows }.filter { it.id in wanted }.associateBy { it.id }
    }

    private fun restore(rows: Map<String, MailRow>) = editRows(rows.keys) { rows[it.id] ?: it }

    private fun editRows(ids: Collection<String>, edit: (MailRow) -> MailRow) {
        val wanted = ids.toSet()
        val change = { rows: List<MailRow> -> rows.map { if (it.id in wanted) edit(it) else it } }
        edits.incrementAndGet()
        _pages.update { pages -> pages.mapValues { (_, page) -> page.copy(rows = change(page.rows)) } }
        _rowChanges.tryEmit(change)
    }

    private suspend fun dropRows(ids: Collection<String>) {
        if (ids.isEmpty()) return
        val gen = cache.generation
        keep(gen) { cache.remove(ids) }
        val gone = ids.toSet()
        movedHereAt = System.nanoTime()
        edits.incrementAndGet()
        _rowChanges.tryEmit { rows -> rows.filter { it.id !in gone } }
        _pages.update { pages ->
            pages.mapValues { (_, page) ->
                val rows = page.rows.filter { it.id !in gone }
                page.copy(rows = rows, total = (page.total - (page.rows.size - rows.size)).coerceAtLeast(0))
            }
        }
    }

    /** The flags the server just took, on the rows kept too. */
    private suspend fun keepFlags(ids: List<String>) {
        val gen = cache.generation
        val rows = snapshot(ids).values.map { it.toCached() }
        keep(gen) { cache.updateFlags(rows) }
    }

    /**
     * Writes to the phone, unless a sign-out came since [gen] was read. A failed write is dropped: the cache
     * is a convenience, and the server still has the mail.
     */
    private suspend fun keep(gen: Int, write: suspend () -> Unit) {
        try {
            cache.guarded(gen, write)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "mail cache write failed", e)
        }
    }

    /** The kept mail that holds every word of [query], in an account or a folder of it, or everywhere. */
    suspend fun searchKept(query: String, accountId: String?, folder: String?): List<MailRow> =
        read { cache.search(query, accountId, folder, SearchRepository.PAGE_SIZE) }.orEmpty().map { it.toRow() }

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
        private const val ACCOUNTS = MailCacheKeys.ACCOUNTS
        private const val OWNER = "owner"

        private fun foldersKey(accountId: String) = MailCacheKeys.folders(accountId)
    }
}

/** The values kept for both the lists and [OfflineMail]. */
internal object MailCacheKeys {
    const val ACCOUNTS = "accounts"

    fun folders(accountId: String) = "folders:$accountId"
}

/**
 * [rows] as last read, with the [kept] mail they lack, newest first: what came since, and what is [older] than the last
 * row. In between only for a list of one mail per row: a conversation there may well hold the mail that seems missing.
 */
internal fun withKept(rows: List<MailRow>, kept: List<MailRow>, grouped: Boolean, older: Boolean): List<MailRow> {
    val known = rows.mapTo(HashSet()) { it.id }
    val rowDates = rows.map { epochMs(it.date) }
    val dates = rowDates.filter { it > 0 }
    val newest = dates.maxOrNull() ?: 0
    val oldest = dates.minOrNull() ?: 0
    // Each date is read once: there may be two thousand rows.
    val missing = kept.map { it to epochMs(it.date) }.filter { (row, date) ->
        row.id !in known && when {
            rows.isEmpty() || date > newest -> true
            date < oldest -> older
            else -> !grouped
        }
    }
    if (missing.isEmpty()) return rows
    // The server's order stays: each missing row goes before the first one older than it.
    val result = ArrayList<MailRow>(rows.size + missing.size)
    val waiting = ArrayDeque(missing.sortedByDescending { it.second })
    rows.forEachIndexed { n, row ->
        while (waiting.isNotEmpty() && waiting.first().second > rowDates[n]) result += waiting.removeFirst().first
        result += row
    }
    return result + waiting.map { it.first }
}

/**
 * The first page just read ([fresh]) over the pages [known] before it. What it covers is the server's word: rows it lacks
 * there are gone. Below its last row, the known ones stay, with the place where the next page starts. Nothing of it known
 * (more than a page of new mail): how much lies between is not known either, so it takes the place of everything.
 */
internal fun mergeFirst(known: MailPage, fresh: MailPage, grouped: Boolean): MailPage = mergePage(known, null, fresh, grouped)

/**
 * The page [fresh], read at [start] (null: the first one, see [mergeFirst]), over the ones [known]: from there to its last
 * row it is the server's word, above and below every row stays.
 */
internal fun mergePage(known: MailPage, start: PageStart?, fresh: MailPage, grouped: Boolean): MailPage {
    val last = fresh.rows.lastOrNull()
    val served = known.rows.filter { it.id !in known.phone }
    val ids = fresh.rows.mapTo(HashSet()) { it.id }
    if (start == null && (last == null || fresh.endReached || served.none { it.id in ids })) return fresh
    val from = if (start == null) 0 else served.startOf(start)
    val rest = served.drop(from)
    val below = if (last == null || fresh.endReached) emptyList() else {
        // By its place when the last row did not move; mails of the same second have no other order here.
        val at = rest.indexOfLast { it.id == last.id && it.date == last.date }
        val end = epochMs(last.date)
        if (at >= 0) rest.drop(at + 1) else rest.filter { epochMs(it.date) <= end }
    }
    // A conversation that got a mail moved up, under the id of that mail.
    val threads = if (grouped) fresh.rows.mapNotNullTo(HashSet()) { it.conversation } else emptySet()
    val stays = { row: MailRow -> row.id !in ids && (row.conversation == null || row.conversation !in threads) }
    val above = served.take(from).filter(stays)
    val older = below.filter(stays)
    if (start == null && older.isEmpty()) return fresh
    val starts = ArrayList<PageStart>()
    if (start != null) starts += known.starts.takeWhile { it != start } + start
    if (older.isNotEmpty() && last != null && fresh.nextCursor != null) {
        // The next page starts where this one ends now; the starts it went past are of no use.
        starts += PageStart(fresh.nextCursor, last.id, last.date)
        val end = epochMs(last.date)
        starts += (if (start == null) known.starts else known.starts.dropWhile { it != start }.drop(1)).filter { epochMs(it.afterDate) < end }
    }
    val unchecked = if (start == null) older.mapTo(HashSet()) { it.id } else (above + older).mapNotNullTo(HashSet()) { row -> row.id.takeIf { it in known.unchecked } }
    // Outside of what was just read, what the server counts less than the list did. The last page read again may go further
    // than the list did: those mails were outside of it, not new in it.
    val end = served.lastOrNull()?.let { epochMs(it.date) } ?: 0
    val further = if (below.isEmpty()) fresh.rows.count { epochMs(it.date) < end } else 0
    val owed = known.owed + (known.total - (rest.size - below.size)) - (fresh.total - (fresh.rows.size - further))
    return MailPage(
        rows = above + fresh.rows + older,
        nextCursor = if (older.isEmpty()) fresh.nextCursor else known.nextCursor,
        total = fresh.total,
        starts = starts,
        unchecked = unchecked,
        owed = if (unchecked.isEmpty()) 0 else owed,
    )
}

/** Where the page of [start] begins in these rows. */
private fun List<MailRow>.startOf(start: PageStart): Int {
    val at = indexOfFirst { it.id == start.afterId && it.date == start.afterDate }
    if (at >= 0) return at + 1
    val date = epochMs(start.afterDate)
    return indexOfFirst { epochMs(it.date) < date }.let { if (it < 0) size else it }
}

/** The page to read again for a screen that shows the rows from [first] to [last]; null when none is to be. */
internal fun MailPage.toCheck(first: String, last: String): PageStart? {
    if (unchecked.isEmpty() || starts.isEmpty()) return null
    val top = rows.indexOfFirst { it.id == first }
    val bottom = rows.indexOfFirst { it.id == last }
    if (top < 0 && bottom < 0) return null
    val seen = (if (top < 0) bottom else top)..(if (bottom < 0) top else bottom)
    val near = (seen.first - CHECK_AHEAD)..(seen.last + CHECK_AHEAD)
    var best = -1
    var away = Int.MAX_VALUE
    rows.forEachIndexed { n, row ->
        if (row.id !in unchecked) return@forEachIndexed
        val distance = if (n < seen.first) seen.first - n else if (n > seen.last) n - seen.last else 0
        if ((n in near || owed != 0) && distance < away) {
            best = n
            away = distance
        }
    }
    if (best < 0) return null
    return starts.lastOrNull { rows.startOf(it) <= best }
}

/** Rows above and below the screen that are read again with it. */
private const val CHECK_AHEAD = 15

private val MailRow.conversation: Pair<String, String>? get() = threadId?.let { accountId to it }

/** The user's own addresses, lower case: every account's address and its aliases (iOS `MailStore.ownAddresses`). */
fun ownAddresses(accounts: List<AccountWithAliases>?): Set<String> =
    accounts.orEmpty().flatMapTo(HashSet()) { a -> listOf(a.emailAddress.lowercase()) + a.aliases.map { it.email.lowercase() } }

/** A list's name in the cache. */
internal val Mailbox.key: String
    get() = when (this) {
        Mailbox.Unified -> "unified"
        is Mailbox.Folder -> "folder:$accountId:$path"
        is Mailbox.Label -> "label:$id"
        Mailbox.Promotions -> "promotions"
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
