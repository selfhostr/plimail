package io.selfhostr.plimail.core.database

import android.content.Context
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class KeptMailTest {
    private val context = RuntimeEnvironment.getApplication()
    private var time = 1_000L
    private var mail = open()

    private fun open() = RoomMailCache.open(context, NAME) { time }

    private val files get() = File(context.noBackupFilesDir, "$NAME.attachments")

    @After
    fun close() {
        mail.close()
        context.deleteDatabase(NAME)
        files.deleteRecursively()
        File(context.noBackupFilesDir, "$NAME.erasing").delete()
    }

    private fun header(n: Int, sentAt: Long = n.toLong(), account: String = A, folder: String = "INBOX", starred: Boolean = false) = KeptHeader(
        CachedRow(id = "m$n", accountId = account, folder = folder, subject = "Carte d'embarquement $n", fromName = "Zoé", isRead = false, isStarred = starred),
        sentAt, """{"id":"m$n","n":$sentAt}""",
    )

    private suspend fun attach(n: Int, bytes: Int = 10, part: String = "2") {
        mail.putBody("m$n", """{"n":$n}""", "", listOf(MailPart(part, "billet.pdf", "application/pdf", bytes.toLong())))
        mail.partial("m$n", part).data.writeBytes(ByteArray(bytes))
        assertTrue(mail.keepAttachment("m$n", part))
    }

    @Test
    fun `a message never opened is kept with its body and its file, through a restart`() = runBlocking {
        assertEquals(1, mail.keepHeaders(listOf(header(1))))
        attach(1)
        mail.close()
        mail = open()

        assertEquals("""{"n":1}""", mail.message("m1")!!.body)
        assertEquals(10L, mail.attachment("m1", "2")!!.length())
        assertEquals(listOf("m1"), mail.folderRows(listOf(A), "INBOX").map { it.id })
        // The same header again is no change; its body stays when the header moves.
        assertEquals(0, mail.keepHeaders(listOf(header(1))))
        assertEquals(1, mail.keepHeaders(listOf(header(1, sentAt = 5))))
        assertEquals("""{"n":1}""", mail.message("m1")!!.body)
        // The user opens it: still one message, now also an opened one.
        mail.putMessage("m1", A, "{}")
        assertEquals("""{"n":1}""", mail.message("m1")!!.body)
        assertTrue(mail.messages().single().auto)
    }

    @Test
    fun `a body of several megabytes is read back whole`() = runBlocking {
        mail.keepHeaders(listOf(header(1)))
        val body = "é" + "a".repeat(5_000_000) + "z"
        mail.putBody("m1", body, "", emptyList())
        assertEquals(body, mail.message("m1")!!.body)
    }

    @Test
    fun `a file cut or taken away is not kept any more, and strangers go`() = runBlocking {
        mail.keepHeaders(listOf(header(1), header(2)))
        attach(1)
        attach(2)
        mail.attachment("m1", "2")!!.writeBytes(ByteArray(3))
        assertNull(mail.attachment("m1", "2"))
        File(files, "unknown").writeText("x")
        mail.sweepFiles(System.currentTimeMillis())
        assertEquals(listOf(null, 10L), mail.attachments().sortedBy { it.messageId }.map { it.keptBytes })
        assertEquals(1, files.listFiles()!!.size)
    }

    @Test
    fun `what the folder no longer has goes, but not what came after it was read nor below it`() = runBlocking {
        mail.keepHeaders(listOf(header(1), header(5), header(6), header(7, folder = "Sent")))
        attach(5)
        time = 3_000
        mail.keepHeaders(listOf(header(9)))
        mail.leftFolder(A, "INBOX", seen = setOf("m6"), from = 4, readAt = 2_000)
        assertEquals(listOf("m1", "m6", "m7", "m9"), mail.messages().map { it.id }.sorted())
        assertTrue(files.listFiles()!!.isEmpty())
    }

    @Test
    fun `old mail stays only with a star, or as an opened message without its files`() = runBlocking {
        mail.keepHeaders(listOf(header(1), header(2, starred = true), header(3), header(100)))
        attach(3)
        mail.putMessage("m3", A, "{}")
        mail.forgetOlder(50)
        assertEquals(mapOf("m2" to true, "m3" to false, "m100" to true), mail.messages().associate { it.id to it.auto })
        assertEquals("""{"n":3}""", mail.message("m3")!!.body)
        assertNull(mail.attachment("m3", "2"))
        // The server no longer has it among the starred ones.
        mail.keepOldOnly(A, "INBOX", before = 50, starred = emptySet())
        assertEquals(setOf("m3", "m100"), mail.messages().mapTo(HashSet()) { it.id })
    }

    @Test
    fun `past the limit the files of the oldest go first, then the oldest bodies`() = runBlocking {
        mail.keepHeaders((1..3).map { header(it) })
        (1..3).forEach { attach(it, bytes = 100) }
        mail.fit(maxBytes = 221 + 0L, retryAt = 9_000)
        assertNull(mail.attachment("m1", "2"))
        assertEquals(100L, mail.attachment("m2", "2")!!.length())
        assertEquals(9_000L, mail.attachments().single { it.messageId == "m1" }.retryAt)
        mail.fit(maxBytes = 14, retryAt = 9_000)
        assertTrue(mail.attachments().all { it.keptBytes == null })
        assertEquals(listOf(null, "{\"n\":2}", "{\"n\":3}"), (1..3).map { mail.message("m$it")!!.body })
        assertTrue(files.listFiles()!!.isEmpty())
    }

    @Test
    fun `the search finds words of the sender, the subject and the text, whatever the case and accents`() = runBlocking {
        mail.keepHeaders(listOf(header(1), header(2, account = B)))
        mail.putBody("m1", "{}", "Porte B32, départ de ZÜRICH à 100%", emptyList())
        assertEquals(listOf("m1"), mail.search("zurich DÉPART", null, null, 50).map { it.id })
        assertEquals(listOf("m2", "m1"), mail.search("zoe carte", null, null, 50).map { it.id })
        assertEquals(listOf("m2"), mail.search("zoe", B, null, 50).map { it.id })
        assertEquals(listOf("m1"), mail.search("100%", null, "INBOX", 50).map { it.id })
        assertTrue(mail.search("1_0", null, null, 50).isEmpty())
        assertTrue(mail.search("  ", null, null, 50).isEmpty())
        // Deleted: not found.
        mail.remove(listOf("m1"))
        assertTrue(mail.search("zurich", null, null, 50).isEmpty())
    }

    @Test
    fun `nothing is written after an erase, and the copies of opened files go too`() = runBlocking {
        mail.keepHeaders(listOf(header(1)))
        attach(1)
        val copies = File(context.cacheDir, "attachments/m1/2/billet.pdf").apply { parentFile!!.mkdirs(); writeText("x") }
        val before = mail.generation
        mail.clear()
        assertFalse(mail.guarded(before) { mail.keepHeaders(listOf(header(2))) })
        assertTrue(mail.messages().isEmpty())
        assertFalse(files.exists())
        assertFalse(copies.exists())
        assertTrue(mail.guarded(mail.generation) { mail.keepHeaders(listOf(header(2))) })
    }

    @Test
    fun `an erase the process did not finish is finished at the next start`() = runBlocking {
        mail.keepHeaders(listOf(header(1)))
        attach(1)
        mail.putValue("accounts", null, "[]")
        mail.close()
        // Marked, then killed before anything was deleted.
        KeptFiles(context, NAME).markErasing()
        mail = open()
        assertTrue(mail.messages().isEmpty())
        assertNull(mail.value("accounts"))
        assertFalse(files.exists())
        // Once: the next start keeps what is kept from now on.
        mail.keepHeaders(listOf(header(2)))
        mail.close()
        mail = open()
        assertEquals(1, mail.messages().size)
    }

    @Test
    fun `an account that leaves takes its files, and stops what is being written`() = runBlocking {
        mail.keepHeaders(listOf(header(1), header(2, account = B)))
        attach(1)
        attach(2)
        val before = mail.generation
        mail.keepAccounts(setOf(A, B))
        assertEquals(before, mail.generation)
        mail.keepAccounts(setOf(A))
        assertEquals(listOf("m1"), mail.messages().map { it.id })
        assertEquals(1, files.listFiles()!!.size)
        assertFalse(mail.guarded(before) {})
    }

    @Test
    fun `a file the user downloaded is kept for a kept message only`() = runBlocking {
        val file = File(context.cacheDir, "opened.pdf").apply { writeBytes(ByteArray(7)) }
        val part = listOf(MailPart("2", "a.pdf", "application/pdf", 7))
        mail.keepHeaders(listOf(header(1)))
        mail.putBody("m1", "{}", "", part)
        mail.putMessage("other", A, "{}")
        mail.putBody("other", "{}", "", part)
        mail.adoptAttachment("m1", "2", file)
        mail.adoptAttachment("other", "2", file)
        assertEquals(7L, mail.attachment("m1", "2")!!.length())
        assertNull(mail.attachment("other", "2"))
    }

    @Test
    fun `the opened messages, lists and values of version 2 are all there in version 3`() = runBlocking {
        mail.close()
        context.deleteDatabase(NAME)
        val big = "<p>" + "b".repeat(256 * 1024 - 4) + "\uD83D\uDE80é" + "b".repeat(600_000) + "</p>"
        val raw = context.openOrCreateDatabase(NAME, Context.MODE_PRIVATE, null)
        // As Room wrote version 2.
        listOf(
            "CREATE TABLE lists (listKey TEXT NOT NULL, listAccountId TEXT, total INTEGER NOT NULL, PRIMARY KEY(listKey))",
            "CREATE TABLE list_rows (listKey TEXT NOT NULL, position INTEGER NOT NULL, id TEXT NOT NULL, accountId TEXT NOT NULL, " +
                "folder TEXT NOT NULL, accountColor TEXT NOT NULL, subject TEXT, fromName TEXT, fromEmail TEXT, date TEXT, " +
                "snippet TEXT, isRead INTEGER NOT NULL, isStarred INTEGER NOT NULL, hasAttachments INTEGER NOT NULL, " +
                "threadId TEXT, messageCount INTEGER, unreadCount INTEGER, othersStarred INTEGER, senderVerified INTEGER, PRIMARY KEY(listKey, id))",
            "CREATE INDEX index_list_rows_id ON list_rows (id)",
            "CREATE INDEX index_list_rows_accountId ON list_rows (accountId)",
            "CREATE TABLE kept_values (key TEXT NOT NULL, accountId TEXT, json TEXT NOT NULL, PRIMARY KEY(key))",
            "CREATE TABLE messages (id TEXT NOT NULL, accountId TEXT NOT NULL, detail TEXT NOT NULL, body TEXT, seq INTEGER NOT NULL, PRIMARY KEY(id))",
            "CREATE INDEX index_messages_accountId ON messages (accountId)",
            "INSERT INTO lists VALUES ('unified', NULL, 1)",
            "INSERT INTO list_rows VALUES ('unified', 0, 'm1', '$A', 'INBOX', '', 'Sujet', 'Camille', 'c@example.ch', NULL, NULL, 1, 0, 0, NULL, NULL, NULL, NULL, 1)",
            "INSERT INTO kept_values VALUES ('accounts', NULL, '[1]')",
            "PRAGMA user_version = 2",
        ).forEach(raw::execSQL)
        val detail = """{"id":"m1","folder":"INBOX","subject":"Billet pour Genève","from_name":"Camille","from_email":"c@example.ch",
            "date":"2026-12-20T08:00:00.000Z","snippet":null,"is_read":false,"is_starred":true,"has_attachments":true,"sender_verified":true}"""
        raw.execSQL("INSERT INTO messages VALUES ('m1', '$A', ?, ?, 7)", arrayOf(detail, big))
        raw.execSQL("INSERT INTO messages VALUES ('m2', '$A', 'not json', NULL, 8)")
        // A header no row of the cursor can hold: left out, the others come.
        raw.execSQL("INSERT INTO messages VALUES ('m3', '$A', ?, 'x', 9)", arrayOf("h".repeat(3_000_000)))
        raw.close()

        mail = open()
        assertEquals(CachedMessage("m1", A, detail, big), mail.message("m1"))
        assertEquals(CachedMessage("m2", A, "not json", null), mail.message("m2"))
        assertNull(mail.message("m3"))
        assertEquals("Sujet", mail.list("unified")!!.rows.single().subject)
        assertEquals("[1]", mail.value("accounts"))
        val found = mail.search("geneve", null, "INBOX", 10).single()
        assertEquals(listOf(true, true, false), listOf(found.isStarred, found.senderVerified, found.isRead))
        // Its attachments are not known yet: the body is asked again once the message is kept by itself.
        assertFalse(mail.messages().first { it.id == "m1" }.partsKnown)
        assertEquals(java.time.Instant.parse("2026-12-20T08:00:00Z").toEpochMilli(), mail.messages().first { it.id == "m1" }.sentAt)
    }

    @Test
    fun `an emoji where a body is cut comes back whole`() = runBlocking {
        mail.keepHeaders(listOf(header(1)))
        for (before in 0..1) {
            val body = "a".repeat(before) + "\uD83D\uDE80é".repeat(400_000)
            mail.putBody("m1", body, "", emptyList())
            assertTrue(body == mail.message("m1")!!.body)
        }
        assertEquals(listOf("ab", "\uD83D\uDE80", "c"), pieces("ab\uD83D\uDE80c", 2))
        assertTrue(pieces("", 2).isEmpty())
    }

    @Test
    fun `a full disk that refuses the mark of the erase does not stop it`() = runBlocking {
        mail.keepHeaders(listOf(header(1)))
        attach(1)
        // Nothing can be written at that name.
        val mark = File(context.noBackupFilesDir, "$NAME.erasing").apply { mkdirs() }
        mail.clear()
        mark.delete()
        assertTrue(mail.messages().isEmpty())
        assertFalse(files.exists())
    }

    @Test
    fun `a database that cannot be opened is deleted by a sign-out, and serves again`() = runBlocking {
        mail.close()
        context.deleteDatabase(NAME)
        // The migration fails on it each time, as on a full disk.
        context.openOrCreateDatabase(NAME, Context.MODE_PRIVATE, null).use {
            it.execSQL("CREATE TABLE messages (id TEXT, body TEXT)")
            it.execSQL("INSERT INTO messages VALUES ('m1', 'private')")
            it.execSQL("PRAGMA user_version = 2")
        }
        mail = open()
        assertTrue(runCatching { mail.messages() }.isFailure)
        mail.clear()
        assertFalse(KeptFiles(context, NAME).erasePending)
        assertTrue(mail.messages().isEmpty())
        assertEquals(1, mail.keepHeaders(listOf(header(2))))
    }

    @Test
    fun `the copies made to open the files go with the message, and with its account`() = runBlocking {
        fun copy(message: String) = File(context.cacheDir, "attachments/$message/2/billet.pdf").apply { parentFile!!.mkdirs(); writeText("x") }
        mail.keepHeaders(listOf(header(1), header(2), header(3, account = B)))
        val copies = listOf("m1", "m2", "m3", "forgotten", "chat").associateWith(::copy)
        mail.remove(listOf("m1"))
        assertEquals(listOf("m2", "m3", "forgotten", "chat"), copies.filterValues { it.exists() }.keys.toList())
        mail.keepAccounts(setOf(A, B))
        assertTrue(copies.getValue("forgotten").exists())
        mail.keepAccounts(setOf(A))
        assertEquals(listOf("m2", "chat"), copies.filterValues { it.exists() }.keys.toList())
    }

    @Test
    fun `an account that leaves before any mail of it came stops what is being written too`() = runBlocking {
        mail.putValue("folders:$B", B, "[]")
        val before = mail.generation
        mail.keepAccounts(setOf(A))
        assertFalse(mail.guarded(before) { mail.keepHeaders(listOf(header(1, account = B))) })
        val after = mail.generation
        mail.keepAccounts(setOf(A))
        assertEquals(after, mail.generation)
    }

    @Test
    fun `a flag changed here, then back on the server, follows the server`() = runBlocking {
        mail.keepHeaders(listOf(header(1)))
        mail.updateFlags(listOf(header(1).row.copy(isRead = true)))
        assertTrue(mail.folderRows(listOf(A), "INBOX").single().isRead)
        // Marked unread again on the web: the same header as the first time.
        assertEquals(1, mail.keepHeaders(listOf(header(1))))
        assertFalse(mail.folderRows(listOf(A), "INBOX").single().isRead)
    }

    @Test
    fun `the user's own download is kept beside one that is coming in, which does not replace it`() = runBlocking {
        mail.keepHeaders(listOf(header(1)))
        mail.putBody("m1", "{}", "", listOf(MailPart("2", "a.pdf", "application/pdf", 7)))
        val coming = java.io.FileOutputStream(mail.partial("m1", "2").data)
        coming.write(ByteArray(3))
        mail.adoptAttachment("m1", "2", File(context.cacheDir, "opened.pdf").apply { writeBytes(ByteArray(7) { 1 }) })
        // The end of the other one, written to a file that has no name any more.
        coming.use { it.write(ByteArray(2)) }
        assertTrue(mail.keepAttachment("m1", "2"))
        assertEquals(List(7) { 1.toByte() }, mail.attachment("m1", "2")!!.readBytes().toList())
        assertEquals(1, files.listFiles()!!.size)
    }

    private companion object {
        const val NAME = "kept-mail-test.db"
        const val A = "aaaaaaaa-0000-4000-8000-000000000001"
        const val B = "bbbbbbbb-0000-4000-8000-000000000002"
    }
}
