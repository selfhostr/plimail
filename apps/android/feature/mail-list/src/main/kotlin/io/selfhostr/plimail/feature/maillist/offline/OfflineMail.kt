package io.selfhostr.plimail.feature.maillist.offline

import android.util.Log
import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.MailApi
import io.selfhostr.plimail.api.models.AccountWithAliases
import io.selfhostr.plimail.api.models.MailFolder
import io.selfhostr.plimail.api.models.MessageBody
import io.selfhostr.plimail.api.models.MessageListItem
import io.selfhostr.plimail.api.models.MessageListResponse
import io.selfhostr.plimail.core.database.KeptAttachment
import io.selfhostr.plimail.core.database.KeptMail
import io.selfhostr.plimail.core.database.MailCache
import io.selfhostr.plimail.core.network.Background
import io.selfhostr.plimail.core.network.CurrentServer
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.network.UserRequests
import io.selfhostr.plimail.core.network.bodyOrThrow
import io.selfhostr.plimail.feature.maillist.data.FolderKind
import io.selfhostr.plimail.feature.maillist.data.MailCacheKeys
import io.selfhostr.plimail.feature.maillist.data.MailRow
import io.selfhostr.plimail.feature.maillist.data.kind
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.builtins.ListSerializer
import retrofit2.Response
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.time.Clock
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import javax.inject.Inject
import javax.inject.Singleton

/** Reads the state of the phone; a fake in the tests. */
fun interface DeviceConditions {
    fun now(): Conditions
}

/**
 * Keeps the recent mail on the phone (specs/mobile-offline.md) without the user doing anything: the mail of the last 30
 * days of the inboxes and sent folders and their starred mail, with bodies and attachments, within [OfflineRules].
 *
 * One pass at a time ([pass]): what is too old goes, the folders are listed, what is missing is downloaded in the order
 * of [DownloadQueue]. A pass never loops: an account that says « later » is left for a next pass, and anything that is
 * not our server ends it. It asks nothing while a request of the user waits, never marks read, and writes nothing once
 * the mail was erased ([KeptMail.guarded]).
 */
@Singleton
class OfflineMail @Inject constructor(
    @Background private val mail: MailApi,
    @Background private val accounts: AccountsApi,
    private val files: AttachmentFetcher,
    private val store: KeptMail,
    private val cache: MailCache,
    private val current: CurrentServer,
    private val user: UserRequests,
    private val device: DeviceConditions,
    private val clock: Clock,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val running = Mutex()
    private val asked = AtomicInteger()
    private var done = 0

    @Volatile
    private var relist = false

    /** New mail came since the folders were last listed. */
    val newMailWaits: Boolean get() = relist

    /** A push said so; the pass that lists it is the caller's to ask. */
    fun newMail() {
        relist = true
    }

    /** The last pass left something to download. */
    @Volatile
    var unfinished = false
        private set

    // Of this process only: a new one lists everything and tries every account again.
    private var listedAt = 0L
    private val listedWhole = ConcurrentHashMap<String, Long>()
    private val pausedUntil = ConcurrentHashMap<String, Long>()
    private var sweptAt = 0L

    /** A list was read from the server while the app is used; [rows] are the ones it gave. */
    fun listRefreshed(rows: List<MailRow>) {
        scope.launch {
            try {
                val recent = clock.millis() - OfflineRules.KEPT_MS
                val inbox = rows.filter { it.folder.equals("INBOX", ignoreCase = true) && epochMs(it.date) > recent }
                val new = inbox.isNotEmpty() && store.messages().mapTo(HashSet()) { it.id }.let { known -> inbox.any { it.id !in known } }
                pass(relist = new)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "offline: the mail could not be kept (${e.javaClass.simpleName})")
            }
        }
    }

    /** Stops what [listRefreshed] started; a pass of a worker ends by itself at the erase that follows. */
    fun stop() {
        scope.coroutineContext.cancelChildren()
        listedAt = 0
        listedWhole.clear()
        pausedUntil.clear()
    }

    /** Asks for a pass and waits for it. Several asked while one runs are served by the next one. [relist]: new mail came. */
    suspend fun pass(relist: Boolean = false) {
        if (relist) this.relist = true
        val mine = asked.incrementAndGet()
        running.withLock {
            if (done >= mine) return
            done = asked.get()
            if (noSession()) return
            // An account that left moves the generation on too: the rest goes on, once.
            if (!Pass().run() && !noSession()) Pass().run()
        }
    }

    /** Signed out, or the server refused the token and only the app on the screen can do something about it. */
    private fun noSession() = current.bearer == null || current.waitsForApp

    /** Ends the pass: not our server, no session, or an erase ([Erased]). */
    private open class Ended : Exception()

    private class Erased : Ended()

    /** The file is kept already, whole: [bytes]. */
    private class Here(val bytes: Long) : Exception()

    private inner class Pass {
        private val generation = store.generation
        private val now = clock.millis()
        private val cutoff = now - OfflineRules.KEPT_MS

        @Volatile
        private var stopped = false

        /** Our server answered something in this pass: a silence that follows may be the message's fault. */
        @Volatile
        private var answered = false
        private val repairs = AtomicInteger()

        /** False when the mail was erased meanwhile. */
        suspend fun run(): Boolean {
            try {
                write {
                    store.forgetOlder(cutoff)
                    if (now - sweptAt > OfflineRules.DAY_MS) {
                        store.sweepFiles(now)
                        sweptAt = now
                    }
                    store.fit(OfflineRules.MAX_BYTES, now + OfflineRules.DAY_MS)
                }
                unfinished = true
                if (!allowance().bodies) return true
                if (relist || now - listedAt > OfflineRules.LIST_EVERY_MS) {
                    relist = false
                    list()
                    listedAt = now
                }
                download()
            } catch (_: Erased) {
                return false
            } catch (_: Ended) {
                // The next pass goes on.
            }
            return true
        }

        private fun allowance() = Allowance.of(device.now())

        private suspend fun write(block: suspend () -> Unit) {
            if (!store.guarded(generation, block)) throw Erased()
        }

        private fun paused(accountId: String) = (pausedUntil[accountId] ?: 0) > clock.millis()

        private fun paused(): Set<String> = pausedUntil.filterValues { it > clock.millis() }.keys

        private fun pause(accountId: String, retryAfter: String? = null) {
            val wait = (retryAfter?.trim()?.toLongOrNull() ?: 0).coerceAtLeast(0).coerceAtMost(OfflineRules.MAX_PAUSE_MS / 1000) * 1000
            pausedUntil[accountId] = clock.millis() + maxOf(OfflineRules.PAUSE_MS, wait)
        }

        /** The answer to [call], asked when no request of the user waits, again when one came in between. */
        private suspend fun <T : Any> quiet(call: suspend () -> T): T {
            while (true) {
                if (stopped || noSession() || !allowance().bodies) throw Ended()
                user.whileQuiet(call)?.let { return it }
            }
        }

        // ---- The folders ------------------------------------------------------------------------------------

        private suspend fun list() {
            val all = try {
                quiet { accounts.accountsList() }.bodyOrThrow().filter { it.enabled != false }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Ended) {
                throw e
            } catch (_: Exception) {
                throw Ended()
            }
            answered = true
            write {
                cache.putValue(MailCacheKeys.ACCOUNTS, null, PlimailHttp.json.encodeToString(ListSerializer(AccountWithAliases.serializer()), all))
                cache.keepAccounts(all.mapTo(HashSet()) { it.id })
            }
            for (account in all) {
                if (paused(account.id)) continue
                try {
                    folders(account.id).forEach { list(account.id, it) }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Ended) {
                    throw e
                } catch (e: Exception) {
                    when (Failure.of(e)) {
                        Failure.Stop -> throw Ended()
                        Failure.Later -> pause(account.id)
                        else -> Unit
                    }
                }
            }
        }

        /** The inbox and the sent folder of the account: from its folders as last read, asked again with a whole listing. */
        private suspend fun folders(accountId: String): List<String> {
            val key = MailCacheKeys.folders(accountId)
            val serializer = ListSerializer(MailFolder.serializer())
            val known = store.value(key)?.takeIf { !due(accountId, "INBOX") }
                ?.let { runCatching { PlimailHttp.json.decodeFromString(serializer, it) }.getOrNull() }
            val folders = known ?: quiet { mail.mailListFolders(accountId) }.bodyOrThrow().also {
                write { cache.putValue(key, accountId, PlimailHttp.json.encodeToString(serializer, it)) }
            }
            return folders.filter { it.synced != false && !it.noSelect && (it.kind() == FolderKind.Inbox || it.kind() == FolderKind.Sent) }.map { it.path }
        }

        private fun due(accountId: String, path: String) =
            now - (listedWhole["$accountId/$path"] ?: 0) > OfflineRules.LIST_WHOLE_EVERY_MS

        /**
         * The mail of the last 30 days of a folder: to the end every hour, else until a page that says nothing new. What the
         * phone has in that stretch and the server does not is gone.
         */
        private suspend fun list(accountId: String, path: String) {
            val whole = due(accountId, path)
            val readAt = clock.millis()
            val seen = HashSet<String>()
            var cursor: String? = null
            var from = cutoff
            for (n in 1..MAX_PAGES) {
                val page = page(accountId, path, cursor) ?: return
                val rows = page.first
                val recent = rows.filter { epochMs(it.date) >= cutoff }
                rows.mapTo(seen) { it.id }
                var changed = 0
                write { changed = store.keepHeaders(recent.map { it.toKeptHeader() }) }
                cursor = page.second
                val oldest = rows.mapNotNull { r -> epochMs(r.date).takeIf { it > 0 } }.minOrNull()
                if (cursor == null || (oldest != null && oldest < cutoff)) break
                // The rest was not read: nothing is concluded for it, nor for the millisecond where the page ends.
                if ((!whole && changed == 0) || n == MAX_PAGES) {
                    from = (oldest ?: return) + 1
                    break
                }
            }
            write { store.leftFolder(accountId, path, seen, from, readAt) }
            if (!whole) return
            starred(accountId, path)
            listedWhole["$accountId/$path"] = now
        }

        /** The starred mail of the folder older than 30 days; what is no longer among it is no longer kept. */
        private suspend fun starred(accountId: String, path: String) {
            val seen = HashSet<String>()
            var cursor: String? = null
            for (n in 1..MAX_PAGES) {
                val page = page(accountId, path, cursor, starred = true) ?: return
                // A server that does not know the filter answers the whole folder.
                if (page.first.any { !it.isStarred }) return
                page.first.mapTo(seen) { it.id }
                write { store.keepHeaders(page.first.filter { epochMs(it.date) in 1 until cutoff }.map { it.toKeptHeader() }) }
                cursor = page.second ?: break
                if (n == MAX_PAGES) return
            }
            write { store.keepOldOnly(accountId, path, cutoff, seen) }
        }

        /** A page of one mail per row; null when the answer is not about this folder (an account just turned off). */
        private suspend fun page(accountId: String, path: String, cursor: String?, starred: Boolean = false): Pair<List<MessageListItem>, String?>? {
            val answer = quiet {
                mail.mailListMessages(accountId = accountId, folder = path, limit = PAGE, starredOnly = if (starred) "true" else null, cursor = cursor)
            }.bodyOrThrow()
            val list = (answer as? MessageListResponse.FlatMessageListValue)?.value ?: return null
            return if (list.messages.all { it.accountId == accountId && it.folder == path }) list.messages to list.nextCursor else null
        }

        // ---- Bodies and attachments --------------------------------------------------------------------------

        private suspend fun download() {
            val queue = DownloadQueue(store.messages(), store.attachments(), now)
            val choosing = Mutex()
            coroutineScope {
                repeat(OfflineRules.PARALLEL) {
                    launch {
                        while (!stopped) {
                            val next = choosing.withLock { queue.next(allowance(), paused()) } ?: break
                            try {
                                when (next) {
                                    is Download.Body -> {
                                        val got = if (next.repair) repair(next) else body(next) { choosing.withLock { queue.toRepair(next) } }
                                        got?.let { (bytes, parts) -> choosing.withLock { queue.arrived(next, bytes, parts) } }
                                    }
                                    is Download.File -> file(next)?.let { choosing.withLock { queue.arrived(next, it) } }
                                }
                            } catch (_: Erased) {
                                stopped = true
                            } catch (_: Ended) {
                                stopped = true
                            }
                            if (choosing.withLock { queue.total } > OfflineRules.MAX_BYTES) fit()
                        }
                    }
                }
            }
            if (store.generation != generation) throw Erased()
            if (stopped) return
            unfinished = paused().isNotEmpty()
        }

        private suspend fun fit() {
            store.guarded(generation) { store.fit(OfflineRules.MAX_BYTES, now + OfflineRules.DAY_MS) }
        }

        /** The body as a prefetch: the server gives it the lowest priority, and may say no. The size and the attachments. */
        private suspend fun body(job: Download.Body, toRepair: suspend () -> Unit): Pair<Long, List<KeptAttachment>>? {
            val answer = ask(job) { mail.mailGetBody(job.messageId, prefetch = "1") } ?: return null
            if (answer.code() == 204) {
                when {
                    answer.headers()["X-Prefetch"] != "repair" -> pause(job.accountId)
                    // Asked enough: tomorrow the server may have repaired it for someone else, no need to ask at each pass.
                    job.plainReads >= OfflineRules.REPAIRS_PER_MESSAGE ->
                        write { store.failed(job.messageId, null, job.attempts, now + OfflineRules.DAY_MS) }
                    repairs.incrementAndGet() <= OfflineRules.REPAIRS_PER_PASS -> toRepair()
                }
                return null
            }
            return keep(job, answer)
        }

        private suspend fun keep(job: Download.Body, answer: Response<MessageBody>): Pair<Long, List<KeptAttachment>>? {
            val body = answer.body() ?: return null
            val json = PlimailHttp.json.encodeToString(MessageBody.serializer(), body)
            write { store.putBody(job.messageId, json, body.searchText(), body.parts()) }
            return json.length.toLong() to body.parts().map { KeptAttachment(job.messageId, it.part, it.filename, it.type, it.size, null, 0, 0) }
        }

        /**
         * A stored body the server must repair (an image not found the first time) is refused to every prefetch, so it would
         * never be on the phone. It is asked once as a read, with the documents of its days (it is often a bar code), and
         * once more the next day: this never marks the mail read. To delete, with `KeptMessage.plainReads`, once the server
         * repairs by itself.
         */
        private suspend fun repair(job: Download.Body): Pair<Long, List<KeptAttachment>>? {
            // Counted before it is asked: a failure, or the end of the process, does not ask again at each pass.
            write { store.plainRead(job.messageId, now + OfflineRules.DAY_MS) }
            return ask(job, count = false) { mail.mailGetBody(job.messageId) }?.let { keep(job, it) }
        }

        private suspend fun file(job: Download.File): Long? {
            val partial = store.partial(job.messageId, job.part)
            val got = ask(job) {
                // Looked at again each time a request of the user came in between: the Wi-Fi may be left, and the user may
                // have downloaded this very file.
                val max = allowance().attachment
                val here = here(job)
                when {
                    here != null -> Fetched.Done(here)
                    max == 0L || job.size > max -> Fetched.NotNow
                    else -> try {
                        files.fetch(job, max, partial) { from -> open(job, partial.data, from) }
                    } catch (e: Here) {
                        Fetched.Done(e.bytes)
                    }
                }
            }
            when (got) {
                is Fetched.Done -> {
                    var kept = false
                    write { kept = store.keepAttachment(job.messageId, job.part) }
                    return got.bytes.takeIf { kept }
                }
                is Fetched.TooLarge -> write { store.setSize(job.messageId, job.part, got.bytes) }
                Fetched.NotNow, null -> Unit
            }
            return null
        }

        /** The size of the kept file, when the user's own download was kept meanwhile. */
        private suspend fun here(job: Download.File): Long? = cache.attachment(job.messageId, job.part)?.length()

        /** Opened as a write: after an erase no file is made, and one already open is no longer in any folder. */
        private suspend fun open(job: Download.File, file: File, from: Long): FileOutputStream {
            var output: FileOutputStream? = null
            write {
                here(job)?.let { throw Here(it) }
                // The rest of a file whose start went away is not the file.
                if (from > 0 && file.length() != from) throw IOException("the part kept is gone")
                output = FileOutputStream(file, from > 0)
            }
            return checkNotNull(output)
        }

        /** The answer, or null when it failed: written down, and what it says of the next requests is done. */
        private suspend fun <T : Any> ask(job: Download, count: Boolean = true, call: suspend () -> T): T? {
            val failure: Failure
            var retryAfter: String? = null
            try {
                val answer = quiet(call)
                if (answer is Response<*> && !answer.isSuccessful) {
                    retryAfter = answer.headers()["Retry-After"]
                    answer.bodyOrThrow()
                }
                answered = true
                return answer
            } catch (e: CancellationException) {
                throw e
            } catch (e: Ended) {
                throw e
            } catch (e: Exception) {
                failure = Failure.of(e)
            }
            when (failure) {
                Failure.Gone -> write { if (job is Download.Body) store.remove(listOf(job.messageId)) else failed(job, refused = true) }
                Failure.TooLarge -> write { store.failed(job.messageId, null, OfflineRules.GIVEN_UP, 0) }
                Failure.Refused -> if (count) write { failed(job, refused = true) }
                Failure.Later -> {
                    pause(job.accountId, retryAfter)
                    if (count) write { failed(job, refused = false) }
                }
                Failure.Stop -> {
                    stopped = true
                    if (count && answered) write { failed(job, refused = false) }
                }
            }
            return null
        }

        private suspend fun failed(job: Download, refused: Boolean) =
            store.failed(job.messageId, (job as? Download.File)?.part, job.attempts + 1, retryAt(now, job.attempts + 1, refused))
    }

    private companion object {
        const val TAG = "OfflineMail"
        const val PAGE = 100
        const val MAX_PAGES = 50
    }
}
