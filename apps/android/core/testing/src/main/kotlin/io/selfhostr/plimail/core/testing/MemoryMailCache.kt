package io.selfhostr.plimail.core.testing

import io.selfhostr.plimail.core.database.CachedList
import io.selfhostr.plimail.core.database.CachedMessage
import io.selfhostr.plimail.core.database.CachedRow
import io.selfhostr.plimail.core.database.MailCache
import io.selfhostr.plimail.core.database.MailPart
import java.io.File

/**
 * A [MailCache] in maps, for the JVM tests of the screens; the bounds and the SQL of the real one
 * (`RoomMailCache`) are tested in core/database.
 */
class MemoryMailCache : MailCache {
    private class Kept(val accountId: String?, val rows: List<CachedRow>, val total: Int)

    private val lists = mutableMapOf<String, Kept>()
    private val values = mutableMapOf<String, Pair<String?, String>>()
    private val messages = linkedMapOf<String, CachedMessage>()
    private val rows = mutableMapOf<String, CachedRow>()
    private val attachments = mutableMapOf<Pair<String, String>, File>()
    private val lock = Any()

    override var generation = 0
        private set

    override suspend fun guarded(generation: Int, write: suspend () -> Unit): Boolean {
        if (generation != this.generation) return false
        write()
        return true
    }

    override suspend fun folderRows(accountIds: Collection<String>, folder: String): List<CachedRow> = synchronized(lock) {
        rows.values.filter { it.folder == folder && it.accountId in accountIds }.sortedByDescending { it.date }
    }

    override suspend fun search(query: String, accountId: String?, folder: String?, limit: Int): List<CachedRow> = synchronized(lock) {
        rows.values.filter { r ->
            (accountId == null || r.accountId == accountId) && (folder == null || r.folder == folder) &&
                query.split(' ').all { w -> listOf(r.fromName, r.subject, r.snippet).joinToString(" ").contains(w, ignoreCase = true) }
        }.sortedByDescending { it.date }.take(limit)
    }

    override suspend fun leftFolder(accountId: String, folder: String, seen: Set<String>, from: Long, readAt: Long) =
        remove(rows.values.filter { it.accountId == accountId && it.folder == folder && it.id !in seen && java.time.Instant.parse(it.date).toEpochMilli() >= from }.map { it.id })

    override suspend fun attachment(messageId: String, part: String): File? = synchronized(lock) { attachments[messageId to part] }

    override suspend fun adoptAttachment(messageId: String, part: String, file: File): Unit = synchronized(lock) {
        attachments[messageId to part] = file
    }

    override suspend fun list(key: String): CachedList? = synchronized(lock) { lists[key]?.let { CachedList(it.rows, it.total) } }

    override suspend fun replaceList(key: String, accountId: String?, rows: List<CachedRow>, total: Int): Unit = synchronized(lock) {
        lists[key] = Kept(accountId, rows, total)
    }

    override suspend fun appendList(key: String, accountId: String?, rows: List<CachedRow>, total: Int): Unit = synchronized(lock) {
        val kept = lists[key] ?: return
        val known = kept.rows.mapTo(HashSet()) { it.id }
        lists[key] = Kept(accountId, kept.rows + rows.filter { it.id !in known }, total)
    }

    override suspend fun updateFlags(rows: List<CachedRow>): Unit = synchronized(lock) {
        val byId = rows.associateBy { it.id }
        lists.replaceAll { _, kept ->
            Kept(kept.accountId, kept.rows.map { r -> byId[r.id]?.let { r.copy(isRead = it.isRead, isStarred = it.isStarred, unreadCount = it.unreadCount) } ?: r }, kept.total)
        }
    }

    override suspend fun remove(ids: Collection<String>): Unit = synchronized(lock) {
        val gone = ids.toSet()
        lists.replaceAll { _, kept -> Kept(kept.accountId, kept.rows.filter { it.id !in gone }, kept.total) }
        gone.forEach {
            messages.remove(it)
            rows.remove(it)
        }
    }

    override suspend fun value(key: String): String? = synchronized(lock) { values[key]?.second }

    override suspend fun putValue(key: String, accountId: String?, json: String): Unit = synchronized(lock) {
        values[key] = accountId to json
    }

    override suspend fun message(id: String): CachedMessage? = synchronized(lock) { messages[id] }

    override suspend fun putMessage(id: String, accountId: String, detail: String, row: CachedRow?, sentAt: Long): Unit = synchronized(lock) {
        row?.let { rows[id] = it }
        val body = messages.remove(id)?.body
        messages[id] = CachedMessage(id, accountId, detail, body)
    }

    override suspend fun putBody(id: String, body: String, text: String, parts: List<MailPart>): Unit = synchronized(lock) {
        messages[id]?.let { messages[id] = it.copy(body = body) }
    }

    override suspend fun keepAccounts(accountIds: Set<String>): Unit = synchronized(lock) {
        lists.entries.removeAll { it.value.accountId != null && it.value.accountId !in accountIds }
        lists.replaceAll { _, kept -> Kept(kept.accountId, kept.rows.filter { it.accountId in accountIds }, kept.total) }
        values.entries.removeAll { it.value.first != null && it.value.first !in accountIds }
        messages.entries.removeAll { it.value.accountId !in accountIds }
        rows.entries.removeAll { it.value.accountId !in accountIds }
    }

    override suspend fun clear(): Unit = synchronized(lock) {
        lists.clear()
        values.clear()
        messages.clear()
        rows.clear()
        attachments.clear()
        generation++
    }
}
