package io.selfhostr.plimail.core.database

import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class RoomMailCacheTest {
    private val context = RuntimeEnvironment.getApplication()
    private var cache = RoomMailCache.open(context, NAME)

    @After
    fun close() {
        cache.close()
        context.deleteDatabase(NAME)
    }

    private fun row(n: Int, account: String = A, read: Boolean = true) = CachedRow(
        id = "m$n", accountId = account, folder = "INBOX", subject = "Sujet $n", fromName = "Camille", isRead = read,
    )

    @Test
    fun `a list survives a restart, in server order`() = runBlocking {
        cache.replaceList(UNIFIED, null, listOf(row(1), row(2, B), row(3)), total = 120)
        cache.putValue("accounts", null, """[{"id":"$A"}]""")
        cache.close()

        cache = RoomMailCache.open(context, NAME)
        val list = cache.list(UNIFIED)!!
        assertEquals(listOf("m1", "m2", "m3"), list.rows.map { it.id })
        assertEquals(120, list.total)
        assertEquals("Camille", list.rows[0].fromName)
        assertEquals("""[{"id":"$A"}]""", cache.value("accounts"))
        assertNull(cache.list("folder:$A:INBOX"))
    }

    @Test
    fun `a first page replaces the list, next pages append, past 500 rows the last go`() = runBlocking {
        cache.replaceList(UNIFIED, null, (1..3).map { row(it) }, total = 3)
        cache.replaceList(UNIFIED, null, listOf(row(9)), total = 1)
        assertEquals(listOf("m9"), cache.list(UNIFIED)!!.rows.map { it.id })

        cache.replaceList(UNIFIED, null, (1..300).map { row(it) }, total = 900)
        // m300 again (a row that moved between pages) stays where it was.
        cache.appendList(UNIFIED, null, (300..700).map { row(it) }, total = 900)
        val rows = cache.list(UNIFIED)!!.rows
        assertEquals(MailCache.MAX_ROWS, rows.size)
        assertEquals((1..500).map { "m$it" }, rows.map { it.id })
    }

    @Test
    fun `a page appended to a list never kept is not kept`() = runBlocking {
        cache.appendList(UNIFIED, null, listOf(row(1)), total = 1)
        assertNull(cache.list(UNIFIED))
    }

    @Test
    fun `flags follow by id in every list, and removed messages leave every list and the reader`() = runBlocking {
        val folder = "folder:$A:INBOX"
        cache.replaceList(UNIFIED, null, listOf(row(1, read = false), row(2)), total = 2)
        cache.replaceList(folder, A, listOf(row(1, read = false)), total = 1)
        cache.putMessage("m2", A, "{}")

        cache.updateFlags(listOf(row(1, read = true).copy(isStarred = true)))
        assertTrue(cache.list(UNIFIED)!!.rows[0].let { it.isRead && it.isStarred })
        assertTrue(cache.list(folder)!!.rows[0].isRead)

        cache.remove(listOf("m1", "m2"))
        assertEquals(emptyList<CachedRow>(), cache.list(UNIFIED)!!.rows)
        assertEquals(emptyList<CachedRow>(), cache.list(folder)!!.rows)
        assertNull(cache.message("m2"))
    }

    @Test
    fun `the reader keeps the last 200 messages opened, with their bodies`() = runBlocking {
        cache.putMessage("m0", A, """{"id":"m0"}""")
        cache.putBody("m0", "<p>corps</p>")
        // Opened again: the body stays, and m0 becomes the latest.
        cache.putMessage("m0", A, """{"id":"m0","isRead":true}""")
        assertEquals(CachedMessage("m0", A, """{"id":"m0","isRead":true}""", "<p>corps</p>"), cache.message("m0"))

        (1..MailCache.MAX_MESSAGES).forEach { cache.putMessage("m$it", A, "{}") }
        assertNull(cache.message("m0"))
        assertEquals("{}", cache.message("m1")?.detail)
        assertEquals("{}", cache.message("m${MailCache.MAX_MESSAGES}")?.detail)

        cache.putBody("never-opened", "<p>x</p>")
        assertNull(cache.message("never-opened"))
    }

    @Test
    fun `an account gone from the server takes its rows, lists, folders and messages along`() = runBlocking {
        val folderA = "folder:$A:INBOX"
        val folderB = "folder:$B:INBOX"
        cache.replaceList(UNIFIED, null, listOf(row(1), row(2, B)), total = 2)
        cache.replaceList(folderA, A, listOf(row(1)), total = 1)
        cache.replaceList(folderB, B, listOf(row(2, B)), total = 1)
        cache.putValue("accounts", null, "[]")
        cache.putValue("folders:$A", A, "[]")
        cache.putValue("folders:$B", B, "[]")
        cache.putMessage("m1", A, "{}")
        cache.putMessage("m2", B, "{}")

        cache.keepAccounts(setOf(A))

        assertEquals(listOf("m1"), cache.list(UNIFIED)!!.rows.map { it.id })
        assertEquals(listOf("m1"), cache.list(folderA)!!.rows.map { it.id })
        assertNull(cache.list(folderB))
        assertEquals("[]", cache.value("accounts"))
        assertEquals("[]", cache.value("folders:$A"))
        assertNull(cache.value("folders:$B"))
        assertEquals("{}", cache.message("m1")?.detail)
        assertNull(cache.message("m2"))
    }

    @Test
    fun `sign-out forgets everything`() = runBlocking {
        cache.replaceList(UNIFIED, null, listOf(row(1)), total = 1)
        cache.putValue("accounts", null, "[]")
        cache.putMessage("m1", A, "{}")

        cache.clear()

        assertNull(cache.list(UNIFIED))
        assertNull(cache.value("accounts"))
        assertNull(cache.message("m1"))
    }

    @Test
    fun `sender_verified is kept as true, false and null, and survives a restart`() = runBlocking {
        cache.replaceList(
            UNIFIED, null,
            listOf(row(1).copy(senderVerified = true), row(2).copy(senderVerified = false), row(3)),
            total = 3,
        )
        cache.close()
        cache = RoomMailCache.open(context, NAME)
        assertEquals(listOf(true, false, null), cache.list(UNIFIED)!!.rows.map { it.senderVerified })
    }

    @Test
    fun `a cache written before the column keeps its rows, with no verdict`() = runBlocking {
        cache.close()
        context.deleteDatabase(NAME)
        // The schema of version 1, as Room wrote it: list_rows without senderVerified.
        val raw = context.openOrCreateDatabase(NAME, android.content.Context.MODE_PRIVATE, null)
        listOf(
            "CREATE TABLE lists (listKey TEXT NOT NULL, listAccountId TEXT, total INTEGER NOT NULL, PRIMARY KEY(listKey))",
            "CREATE TABLE list_rows (listKey TEXT NOT NULL, position INTEGER NOT NULL, id TEXT NOT NULL, accountId TEXT NOT NULL, " +
                "folder TEXT NOT NULL, accountColor TEXT NOT NULL, subject TEXT, fromName TEXT, fromEmail TEXT, date TEXT, " +
                "snippet TEXT, isRead INTEGER NOT NULL, isStarred INTEGER NOT NULL, hasAttachments INTEGER NOT NULL, " +
                "threadId TEXT, messageCount INTEGER, unreadCount INTEGER, othersStarred INTEGER, PRIMARY KEY(listKey, id))",
            "CREATE INDEX index_list_rows_id ON list_rows (id)",
            "CREATE INDEX index_list_rows_accountId ON list_rows (accountId)",
            "CREATE TABLE kept_values (key TEXT NOT NULL, accountId TEXT, json TEXT NOT NULL, PRIMARY KEY(key))",
            "CREATE TABLE messages (id TEXT NOT NULL, accountId TEXT NOT NULL, detail TEXT NOT NULL, body TEXT, seq INTEGER NOT NULL, PRIMARY KEY(id))",
            "CREATE INDEX index_messages_accountId ON messages (accountId)",
            "INSERT INTO lists VALUES ('$UNIFIED', NULL, 1)",
            "INSERT INTO list_rows VALUES ('$UNIFIED', 0, 'm1', '$A', 'INBOX', '', 'Sujet', 'Camille', 'c@example.ch', NULL, NULL, 1, 0, 0, NULL, NULL, NULL, NULL)",
            "PRAGMA user_version = 1",
        ).forEach(raw::execSQL)
        raw.close()

        cache = RoomMailCache.open(context, NAME)
        val rows = cache.list(UNIFIED)!!.rows
        assertEquals(listOf("m1"), rows.map { it.id })
        assertNull(rows[0].senderVerified)
        // And the new column is written from then on.
        cache.replaceList(UNIFIED, null, listOf(row(2).copy(senderVerified = true)), total = 1)
        assertEquals(true, cache.list(UNIFIED)!!.rows[0].senderVerified)
    }

    private companion object {
        const val NAME = "mail-cache-test.db"
        const val UNIFIED = "unified"
        const val A = "aaaaaaaa-0000-4000-8000-000000000001"
        const val B = "bbbbbbbb-0000-4000-8000-000000000002"
    }

    @Test
    fun `what a mail leaves elsewhere is told when it goes, or its account does`() = runBlocking<Unit> {
        val told = mutableListOf<Set<String>>()
        cache.onGone = { gone -> told += setOf("m1", "m2", "never kept").filterTo(HashSet(), gone) }
        cache.putMessage("m1", "a1", "{}")
        cache.putMessage("m2", "a2", "{}")
        cache.remove(listOf("m1"))
        assertEquals(setOf("m1"), told.single())
        cache.keepAccounts(setOf("a1"))
        assertTrue("m2" in told.last() && "never kept" in told.last())
    }
}
