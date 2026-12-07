package io.selfhostr.plimail.core.testing

import io.selfhostr.plimail.core.database.CachedList
import io.selfhostr.plimail.core.database.CachedMessage
import io.selfhostr.plimail.core.database.CachedRow
import io.selfhostr.plimail.core.database.MailCache

/**
 * A [MailCache] in maps, for the JVM tests of the screens; the bounds and the SQL of the real one
 * (`RoomMailCache`) are tested in core/database.
 */
class MemoryMailCache : MailCache {
    private class Kept(val accountId: String?, val rows: List<CachedRow>, val total: Int)

    private val lists = mutableMapOf<String, Kept>()
    private val values = mutableMapOf<String, Pair<String?, String>>()
    private val messages = linkedMapOf<String, CachedMessage>()
    private val lock = Any()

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
        gone.forEach { messages.remove(it) }
    }

    override suspend fun value(key: String): String? = synchronized(lock) { values[key]?.second }

    override suspend fun putValue(key: String, accountId: String?, json: String): Unit = synchronized(lock) {
        values[key] = accountId to json
    }

    override suspend fun message(id: String): CachedMessage? = synchronized(lock) { messages[id] }

    override suspend fun putMessage(id: String, accountId: String, detail: String): Unit = synchronized(lock) {
        val body = messages.remove(id)?.body
        messages[id] = CachedMessage(id, accountId, detail, body)
    }

    override suspend fun putBody(id: String, body: String): Unit = synchronized(lock) {
        messages[id]?.let { messages[id] = it.copy(body = body) }
    }

    override suspend fun keepAccounts(accountIds: Set<String>): Unit = synchronized(lock) {
        lists.entries.removeAll { it.value.accountId != null && it.value.accountId !in accountIds }
        lists.replaceAll { _, kept -> Kept(kept.accountId, kept.rows.filter { it.accountId in accountIds }, kept.total) }
        values.entries.removeAll { it.value.first != null && it.value.first !in accountIds }
        messages.entries.removeAll { it.value.accountId !in accountIds }
    }

    override suspend fun clear(): Unit = synchronized(lock) {
        lists.clear()
        values.clear()
        messages.clear()
    }
}
