package io.selfhostr.plimail.feature.maillist.offline

import io.selfhostr.plimail.api.endpoints.MailApi
import io.selfhostr.plimail.api.models.MessageDetail
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.InMemorySessionStore
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.auth.StoredSession
import io.selfhostr.plimail.core.database.RoomMailCache
import io.selfhostr.plimail.core.network.AnswerLimitInterceptor
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.network.UserRequests
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.core.testing.TestNetwork
import io.selfhostr.plimail.feature.maillist.ACCOUNT_A
import io.selfhostr.plimail.feature.maillist.ACCOUNT_B
import io.selfhostr.plimail.feature.maillist.account
import io.selfhostr.plimail.feature.maillist.data.MailRepository
import io.selfhostr.plimail.feature.maillist.data.Mailbox
import io.selfhostr.plimail.feature.maillist.folder
import io.selfhostr.plimail.feature.maillist.grouping
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** The passes against a server in this process, with the real storage. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class OfflineMailTest {
    private val context = RuntimeEnvironment.getApplication()
    private val mock = MockServer(token = "plmd_test")
    private val now = Instant.parse("2026-12-24T08:00:00Z")
    private var clock = Clock.fixed(now, ZoneOffset.UTC)
    private val movingClock = object : Clock() {
        override fun instant() = clock.instant()
        override fun getZone() = clock.zone
        override fun withZone(zone: java.time.ZoneId?) = this
    }
    private var store = RoomMailCache.open(context, NAME) { movingClock.millis() }
    private var conditions = Conditions()
    private val user = UserRequests()
    private val requests = CopyOnWriteArrayList<RecordedRequest>()

    private class Mail(
        val id: String, val date: String, val account: String = ACCOUNT_A, val folder: String = "INBOX", val starred: Boolean = false,
        val attachments: Map<String, ByteArray> = emptyMap(), val text: String = "Bonjour",
    )

    private var mails = listOf<Mail>()

    /** Answers before the ordinary ones, by path. */
    private var special: (RecordedRequest) -> MockResponse? = { null }
    private val together = AtomicInteger()
    private val mostTogether = AtomicInteger()

    init {
        mock.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                requests += request
                mostTogether.accumulateAndGet(together.incrementAndGet(), ::maxOf)
                try {
                    return special(request) ?: ordinary(request)
                } finally {
                    together.decrementAndGet()
                }
            }
        }
    }

    private fun json(body: String, status: Int = 200) = MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(body)

    private fun row(m: Mail) = """{"id":"${m.id}","uid":"1","folder":"${m.folder}","message_id":"<${m.id}@x>","subject":"Billet","from_name":"CFF",
      "from_email":"no-reply@cff.example","to_addresses":[],"cc_addresses":null,"reply_to":null,"in_reply_to":null,"thread_references":null,
      "date":"${m.date}","snippet":"Votre billet","is_read":false,"is_starred":${m.starred},"has_attachments":${m.attachments.isNotEmpty()},
      "account_id":"${m.account}","account_name":"Noé","account_email":"noe@exemple.ch","account_color":"#7da9ff","delivery_addresses":null,
      "category":null,"list_unsubscribe":null,"list_unsubscribe_post":null,"is_bulk":null,"reaction_emoji":null,"has_contact_photo":false}"""

    private fun body(m: Mail) = """{"html":null,"darkCss":null,"lightOnly":false,"inlineImagesFitted":false,"text":"${m.text}","attachments":[${
        m.attachments.entries.joinToString(",") { (part, bytes) -> """{"part":"$part","filename":"billet$part.pdf","type":"application/pdf","size":${bytes.size},"encoding":"binary"}""" }
    }],"pgp":null,"hasBlockedRemoteImages":false,"remoteImagesBlocked":true,"remoteImagesProxied":false,"trackersBlocked":0,"senderEmail":null,
      "senderName":null,"forwardedFromEmail":null,"forwardedFromName":null,"forwardedVia":null,"bccAddresses":[]}"""

    private fun ordinary(request: RecordedRequest): MockResponse {
        val url = request.requestUrl!!
        val path = url.pathSegments
        if (request.method != "GET") return json("""{"error":"no"}""", 400)
        return when {
            path == listOf("api", "accounts") -> json("[${account(ACCOUNT_A, "Noé", "noe@exemple.ch", "#7da9ff")},${account(ACCOUNT_B, "Pro", "pro@exemple.ch", "#ff7d7d")}]")
            path.last() == "folders" -> json("[${folder(path[2], "INBOX", "INBOX")},${folder(path[2], "Sent", "Sent", special = "Sent")},${folder(path[2], "Trash", "Trash", special = "Trash")}]")
            path == listOf("api", "mail", "messages") -> {
                val rows = mails.filter {
                    it.account == url.queryParameter("accountId") && it.folder == url.queryParameter("folder") &&
                        (url.queryParameter("starredOnly") == null || it.starred)
                }.sortedByDescending { it.date }
                json("""{"messages":[${rows.joinToString(",", transform = ::row)}],"total":${rows.size},"nextCursor":null}""")
            }
            path.last() == "body" -> mails.find { it.id == path[3] }?.let { json(body(it)) } ?: json("""{"error":"Message not found"}""", 404)
            "attachments" in path -> {
                val bytes = mails.first { it.id == path[3] }.attachments.getValue(path.last())
                val from = request.getHeader("Range")?.removePrefix("bytes=")?.removeSuffix("-")?.toInt() ?: 0
                MockResponse().setResponseCode(if (from > 0) 206 else 200).setHeader("Content-Disposition", "attachment").setHeader("ETag", "\"e\"")
                    .apply { if (from > 0) setHeader("Content-Range", "bytes $from-${bytes.size - 1}/${bytes.size}") }
                    .setBody(Buffer().write(bytes, from, bytes.size - from))
            }
            else -> json("""{"error":"Not found"}""", 404)
        }
    }

    private fun engine(): OfflineMail = OfflineMail(
        mock.api(), mock.api(), AttachmentFetcher(PlimailHttp.client(mock.current)), store, store, mock.current, user, { conditions }, movingClock,
    )

    private fun asked(part: String) = requests.filter { part in it.path!! }

    private fun later(minutes: Long) {
        clock = Clock.fixed(clock.instant().plusSeconds(minutes * 60), ZoneOffset.UTC)
    }

    private val pdf = "%PDF-1.7 billet".toByteArray() + ByteArray(200_000) { it.toByte() }
    private val ticket = Mail(id(1), "2026-12-24T06:00:00.000Z", attachments = mapOf("2" to pdf), text = "Porte B32")

    @After
    fun close() {
        store.close()
        context.deleteDatabase(NAME)
        File(context.noBackupFilesDir, "$NAME.attachments").deleteRecursively()
        mock.close()
    }

    /** Test 1 (this side of the screens), and test 3: only reads are asked, and never the plain body. */
    @Test
    fun `a message never opened is on the phone with its file, and stays unread`() = runBlocking {
        mails = listOf(ticket)
        engine().pass()
        store.close()
        store = RoomMailCache.open(context, NAME)

        val kept = store.message(ticket.id)!!
        val detail = PlimailHttp.json.decodeFromString(MessageDetail.serializer(), kept.detail)
        assertEquals(listOf("Billet", "noe@exemple.ch", false), listOf(detail.subject, detail.accountEmail, detail.isRead))
        assertTrue("Porte B32" in kept.body!!)
        assertArrayEquals(pdf, store.attachment(ticket.id, "2")!!.readBytes())
        assertEquals(listOf(ticket.id), store.search("b32", null, null, 10).map { it.id })
        assertTrue(requests.all { it.method == "GET" })
        assertEquals("1", asked("/body").single().requestUrl!!.queryParameter("prefetch"))
        assertTrue(requests.none { "remoteImages" in it.path!! || "/image" in it.path!! })
        assertTrue(mostTogether.get() <= 2)
    }

    @Test
    fun `thirty days of the inbox and the sent mail, and the starred ones of any age`() = runBlocking {
        mails = listOf(
            ticket, Mail(id(2), "2026-12-01T06:00:00.000Z", folder = "Sent"), Mail(id(3), "2026-11-01T06:00:00.000Z"),
            Mail(id(4), "2025-01-01T06:00:00.000Z", starred = true), Mail(id(5), "2026-12-23T06:00:00.000Z", folder = "Trash"),
            Mail(id(6), "2026-12-23T06:00:00.000Z", account = ACCOUNT_B),
        )
        val engine = engine()
        engine.pass()
        assertEquals(setOf(1, 2, 4, 6).mapTo(HashSet()) { id(it) }, store.messages().filter { it.bodyBytes != null }.mapTo(HashSet()) { it.id })
        val asked = requests.size

        // Nothing new: at once, no request at all; a little later the folders, and no body again.
        engine.pass()
        assertEquals(asked, requests.size)
        later(5)
        engine.pass()
        assertEquals(4, asked("/body").size)

        // Deleted elsewhere, or its star taken off: gone at the next whole listing.
        mails = listOf(mails[1], Mail(id(4), "2025-01-01T06:00:00.000Z"))
        later(61)
        engine.pass()
        assertEquals(listOf(id(2)), store.messages().map { it.id })
        assertNull(store.attachment(ticket.id, "2"))
    }

    @Test
    fun `later, 429 and 503 leave the account alone until a next pass, the other one goes on`() = runBlocking {
        for (answer in listOf(MockResponse().setResponseCode(204).setHeader("X-Prefetch", "later"), json("""{"error":"x"}""", 429), json("""{"error":"x"}""", 503))) {
            store.clear()
            requests.clear()
            mails = (1..6).map { Mail(id(it), "2026-12-24T0$it:00:00.000Z") } + Mail(id(7), "2026-12-20T06:00:00.000Z", account = ACCOUNT_B)
            special = { r -> answer.takeIf { r.path!!.contains("/body") && !r.path!!.contains(id(7)) } }
            val engine = engine()
            engine.pass()
            assertTrue(asked("/body").count { id(7) !in it.path!! } <= 2)
            assertEquals(listOf(id(7)), store.messages().filter { it.bodyBytes != null }.map { it.id })
            // Asked again at once (the user comes back to the list): still left alone.
            val before = asked("/body").size
            engine.pass(relist = true)
            assertEquals(before, asked("/body").size)
            // The next pass takes them all.
            special = { null }
            later(6)
            engine.pass()
            assertTrue(store.messages().all { it.bodyBytes != null })
        }
    }

    @Test
    fun `a dead network or a page in the server's place ends the pass, and nothing is concluded from it`() = runBlocking {
        mails = (1..5).map { Mail(id(it), "2026-12-24T0$it:00:00.000Z") } + ticket.let { Mail(id(9), it.date, attachments = it.attachments) }
        val html = { status: Int -> MockResponse().setResponseCode(status).setHeader("Content-Type", "text/html").setBody("<html>Wi-Fi</html>") }
        val answers = listOf(
            MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST), html(200), html(401), html(404),
            MockResponse().setResponseCode(302).setHeader("Location", "http://portal.invalid/login"),
        )
        engine().pass()
        for (answer in answers) {
            requests.clear()
            special = { answer }
            engine().pass()
            assertEquals(1, requests.map { it.path }.distinct().size)
            assertEquals(6, store.messages().count { it.bodyBytes != null })
        }
        // At the attachment only: the page is not kept as the file, nor after.
        store.clear()
        special = { r -> html(200).takeIf { "/attachments/" in r.path!! } }
        val engine = engine()
        engine.pass()
        assertNull(store.attachment(id(9), "2"))
        special = { null }
        engine.pass()
        assertArrayEquals(pdf, store.attachment(id(9), "2")!!.readBytes())
    }

    @Test
    fun `a real page sent as an attachment of no particular type is kept, the same page from a Wi-Fi is not`() = runBlocking {
        val page = "<!DOCTYPE html><html><body>Rapport</body></html>".toByteArray()
        mails = listOf(Mail(ticket.id, ticket.date, attachments = mapOf("2" to page)))
        val body = json(body(mails[0]).replace("billet2.pdf", "rapport.html").replace("application/pdf", "application/octet-stream"))
        // The Wi-Fi's: the same bytes and type, without what our server always says of an attachment.
        var wifi = true
        special = { r ->
            when {
                "/body" in r.path!! -> body
                wifi && "/attachments/" in r.path!! -> MockResponse().setHeader("Content-Type", "application/octet-stream").setBody(Buffer().write(page))
                else -> null
            }
        }
        val engine = engine()
        engine.pass()
        assertEquals(1, asked("/attachments/").size)
        assertNull(store.attachment(ticket.id, "2"))
        wifi = false
        engine.pass()
        assertArrayEquals(page, store.attachment(ticket.id, "2")!!.readBytes())
    }

    @Test
    fun `nothing is written after a sign-out during a download`() = runBlocking {
        mails = listOf(ticket)
        special = { r ->
            if ("/attachments/" !in r.path!!) null
            else ordinary(r).throttleBody(20_000, 100, TimeUnit.MILLISECONDS)
        }
        val engine = engine()
        val pass = launch(Dispatchers.IO) { engine.pass() }
        withTimeout(5_000) { while (asked("/attachments/").isEmpty()) delay(5) }
        delay(150)
        val repo = MailRepository(mock.api(), mock.api(), mock.api(), store, TestNetwork(), mock.grouping(), engine)
        // As at a sign-out: no session, then the erase.
        mock.current.clear()
        repo.clear()
        withTimeout(10_000) { pass.join() }
        assertTrue(store.messages().isEmpty())
        assertTrue(store.attachments().isEmpty())
        assertFalse(File(context.noBackupFilesDir, "$NAME.attachments").walk().any { it.isFile })
    }

    @Test
    fun `a download gives way to the user, and a cut one goes on where it stopped`() = runBlocking {
        mails = listOf(ticket)
        special = { r -> if ("/attachments/" in r.path!! && r.getHeader("Range") == null) ordinary(r).throttleBody(50_000, 200, TimeUnit.MILLISECONDS) else null }
        val pass = async(Dispatchers.IO) { engine().pass() }
        withTimeout(5_000) { while (asked("/attachments/").isEmpty()) delay(5) }
        delay(300)
        user.during {
            delay(300)
            assertEquals(1, asked("/attachments/").size)
        }
        withTimeout(10_000) { pass.await() }
        assertEquals(2, asked("/attachments/").size)
        assertEquals("\"e\"", asked("/attachments/").last().getHeader("If-Range"))
        assertArrayEquals(pdf, store.attachment(ticket.id, "2")!!.readBytes())
    }

    @Test
    fun `metered, only the small files, and Data Saver or a low battery bodies on screen only`() = runBlocking {
        val large = ByteArray(6 shl 20).also { pdf.copyInto(it) }
        mails = listOf(Mail(ticket.id, ticket.date, attachments = mapOf("2" to pdf, "3" to large)))
        val engine = engine()
        conditions = Conditions(batteryLow = true, foreground = false)
        engine.pass()
        assertTrue(requests.isEmpty())
        conditions = Conditions(dataSaver = true, metered = true)
        engine.pass()
        assertNotNull(store.message(ticket.id)!!.body)
        assertTrue(asked("/attachments/").isEmpty())
        conditions = Conditions(metered = true)
        engine.pass()
        assertNotNull(store.attachment(ticket.id, "2"))
        assertEquals(1, asked("/attachments/").size)
        conditions = Conditions()
        engine.pass()
        assertNotNull(store.attachment(ticket.id, "3"))
    }

    @Test
    fun `a file larger than the server said is cut short, and not asked again on this network`() = runBlocking {
        val large = ByteArray(6 shl 20).also { pdf.copyInto(it) }
        mails = listOf(Mail(ticket.id, ticket.date, attachments = mapOf("2" to large)))
        special = { r -> if ("/body" in r.path!!) json(body(mails[0]).replace("${large.size}", "0")) else null }
        conditions = Conditions(metered = true)
        val engine = engine()
        engine.pass()
        engine.pass()
        assertEquals(1, asked("/attachments/").size)
        assertNull(store.attachment(ticket.id, "2"))
    }

    @Test
    fun `a body to repair is asked once as a read, once more the next day, and never marks read`() = runBlocking {
        mails = listOf(ticket, Mail(id(2), "2026-12-23T06:00:00.000Z"))
        var works = false
        special = { r ->
            when {
                ticket.id !in r.path!! || "/body" !in r.path!! -> null
                r.requestUrl!!.queryParameter("prefetch") == "1" -> MockResponse().setResponseCode(204).setHeader("X-Prefetch", "repair")
                works -> null
                else -> json("""{"error":"x"}""", 500)
            }
        }
        val plain = { asked("/body").count { it.requestUrl!!.queryParameter("prefetch") == null } }
        val engine = engine()
        engine.pass()
        assertEquals(1, plain())
        assertNotNull(store.message(id(2))!!.body)
        // Remembered on the phone: another process does not ask again today.
        later(5)
        engine().pass()
        assertEquals(1, plain())
        works = true
        later(24 * 60)
        engine().pass()
        assertEquals(2, plain())
        assertTrue("Porte B32" in store.message(ticket.id)!!.body!!)
        assertTrue(requests.all { it.method == "GET" })
        assertEquals(2, store.messages().first { it.id == ticket.id }.plainReads)
        later(25 * 60)
        engine().pass()
        assertEquals(2, plain())
    }

    @Test
    fun `a body the server never repairs is not asked at each pass for ever`() = runBlocking {
        mails = listOf(ticket)
        special = { r -> MockResponse().setResponseCode(204).setHeader("X-Prefetch", "repair").takeIf { "/body" in r.path!! } }
        val engine = engine()
        repeat(3) {
            engine.pass()
            later(25 * 60)
        }
        val asked = asked("/body").size
        assertEquals(2, asked("/body").count { it.requestUrl!!.queryParameter("prefetch") == null })
        clock = Clock.fixed(clock.instant().minusSeconds(24 * 3600), ZoneOffset.UTC)
        repeat(5) {
            later(3)
            engine.pass()
        }
        assertEquals(asked, asked("/body").size)
    }

    @Test
    fun `a file whole on the phone but not kept yet is not downloaded again`() = runBlocking {
        mails = listOf(ticket)
        special = { r -> MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST).takeIf { "/attachments/" in r.path!! } }
        val engine = engine()
        engine.pass()
        // As when the process ends between the last byte and the row.
        store.partial(ticket.id, "2").apply { data.writeBytes(pdf); etag.writeText("\"e\"") }
        special = { r ->
            json("""{"error":"Range not satisfiable"}""", 416).setHeader("Content-Range", "bytes */${pdf.size}").takeIf { r.getHeader("Range") == "bytes=${pdf.size}-" }
        }
        requests.clear()
        engine.pass()
        assertEquals(1, asked("/attachments/").size)
        assertArrayEquals(pdf, store.attachment(ticket.id, "2")!!.readBytes())
    }

    /** The user opens the very file that is coming in: the background's half, then its end, must not replace the whole one. */
    @Test
    fun `the user's download of the same file wins, whole`() = runBlocking {
        mails = listOf(ticket)
        special = { r ->
            when {
                "/attachments/" !in r.path!! -> null
                r.getHeader("Range") == null -> ordinary(r).throttleBody(50_000, 200, TimeUnit.MILLISECONDS)
                // Its end is asked, and comes after the user's file was kept.
                else -> ordinary(r).setHeadersDelay(500, TimeUnit.MILLISECONDS)
            }
        }
        val pass = async(Dispatchers.IO) { engine().pass() }
        withTimeout(5_000) { while (asked("/attachments/").isEmpty()) delay(5) }
        delay(300)
        user.during { delay(50) }
        withTimeout(5_000) { while (asked("/attachments/").size < 2) delay(5) }
        store.adoptAttachment(ticket.id, "2", File(context.cacheDir, "opened.pdf").apply { writeBytes(pdf) })
        withTimeout(10_000) { pass.await() }
        assertArrayEquals(pdf, store.attachment(ticket.id, "2")!!.readBytes())
        assertEquals(1, File(context.noBackupFilesDir, "$NAME.attachments").listFiles()!!.size)
    }

    @Test
    fun `a large file begun on the Wi-Fi is not finished on the mobile network`() = runBlocking {
        val large = ByteArray(6 shl 20).also { pdf.copyInto(it) }
        mails = listOf(Mail(ticket.id, ticket.date, attachments = mapOf("2" to large)))
        special = { r -> if ("/attachments/" in r.path!!) ordinary(r).throttleBody(100_000, 100, TimeUnit.MILLISECONDS) else null }
        val pass = async(Dispatchers.IO) { engine().pass() }
        withTimeout(5_000) { while (asked("/attachments/").isEmpty()) delay(5) }
        delay(200)
        user.during {
            conditions = Conditions(metered = true)
            delay(100)
        }
        withTimeout(10_000) { pass.await() }
        assertEquals(1, asked("/attachments/").size)
        assertNull(store.attachment(ticket.id, "2"))
    }

    @Test
    fun `a body too large for the memory is asked once, and the others come`() = runBlocking {
        mails = listOf(ticket, Mail(id(2), "2026-12-23T06:00:00.000Z"))
        special = { r -> if (ticket.id in r.path!! && "/body" in r.path!!) json(body(mails[0]).replace("Porte B32", "x".repeat(300_000))) else null }
        val limited = PlimailHttp.retrofit(PlimailHttp.client(mock.current).newBuilder().addInterceptor(AnswerLimitInterceptor(200_000)).build())
        val engine = OfflineMail(
            limited.create(MailApi::class.java), mock.api(), AttachmentFetcher(PlimailHttp.client(mock.current)), store, store, mock.current, user, { conditions }, movingClock,
        )
        repeat(3) {
            engine.pass()
            later(25 * 60)
        }
        assertEquals(1, asked(ticket.id + "/body").size)
        assertNotNull(store.message(id(2))!!.body)
        assertNull(store.message(ticket.id)!!.body)
    }

    @Test
    fun `an inbox taken out of the unified list on the web keeps its mail on the phone`() = runBlocking {
        val other = Mail(id(2), "2026-12-24T05:00:00.000Z", account = ACCOUNT_B)
        mails = listOf(ticket, other)
        engine().pass()
        val repo = MailRepository(mock.api(), mock.api(), mock.api(), store, TestNetwork(), mock.grouping(on = false))
        special = { r -> json("""{"messages":[${row(ticket)}],"total":1,"nextCursor":null}""").takeIf { r.path!!.startsWith("/api/mail/messages?limit=50") } }
        repo.loadFirst(Mailbox.Unified)
        assertEquals(setOf(ticket.id, other.id), store.messages().mapTo(HashSet()) { it.id })
    }

    @Test
    fun `a message gone meanwhile leaves the phone, one that fails waits for an hour`() = runBlocking {
        mails = listOf(ticket, Mail(id(2), "2026-12-23T06:00:00.000Z"))
        special = { r ->
            when {
                "/body" !in r.path!! -> null
                ticket.id in r.path!! -> json("""{"error":"Message not found"}""", 404)
                else -> json("""{"error":"broken"}""", 500)
            }
        }
        val engine = engine()
        engine.pass()
        assertEquals(listOf(id(2)), store.messages().map { it.id })
        engine.pass()
        assertEquals(1, asked(id(2) + "/body").size)
        special = { null }
        later(61)
        engine.pass()
        assertTrue(store.messages().all { it.bodyBytes != null })
    }

    @Test
    fun `a list that comes after a sign-out is shown to nobody`() = runBlocking {
        mails = listOf(ticket)
        val repo = MailRepository(mock.api(), mock.api(), mock.api(), store, TestNetwork(), mock.grouping(on = false))
        special = { r -> ordinary(r).setHeadersDelay(300, TimeUnit.MILLISECONDS) }
        val load = launch(Dispatchers.IO) { repo.loadFirst(Mailbox.inbox(ACCOUNT_A)) }
        withTimeout(5_000) { while (requests.isEmpty()) delay(5) }
        repo.clear()
        load.join()
        assertTrue(repo.pages.value.isEmpty())
        assertNull(store.list("folder:$ACCOUNT_A:INBOX"))
    }

    @Test
    fun `a refused session ends in the background too, and nothing is asked nor written after it`() = runBlocking {
        mails = listOf(ticket)
        engine().pass()
        val sessions = SessionRepository(InMemorySessionStore(), mock.current, clock)
        sessions.signedIn(StoredSession(mock.server.url("/").toString(), "plmd_test", "d", "noe"))
        special = { json("""{"error":"Not authenticated","code":"invalid_token"}""", 401) }
        requests.clear()
        val engine = engine()
        engine.pass(relist = true)
        engine.pass(relist = true)
        assertEquals(1, requests.size)
        assertTrue(sessions.state.value is AuthState.SignedOut)
        assertTrue(requests.none { "device-refresh" in it.path!! })
        MailRepository(mock.api(), mock.api(), mock.api(), store, TestNetwork(), mock.grouping(), engine).clear()
        assertTrue(store.messages().isEmpty())
        assertNull(store.attachment(ticket.id, "2"))
    }

    @Test
    fun `a 401 that is not the API's word on the session erases nothing`() = runBlocking {
        mails = listOf(ticket)
        engine().pass()
        val sessions = SessionRepository(InMemorySessionStore(), mock.current, clock)
        sessions.signedIn(StoredSession(mock.server.url("/").toString(), "plmd_test", "d", "noe"))
        val html = MockResponse().setResponseCode(401).setHeader("WWW-Authenticate", "Bearer error=\"invalid_token\"").setHeader("Content-Type", "text/html").setBody("<html>invalid_token</html>")
        for (answer in listOf(html, json("""{"message":"login"}""", 401))) {
            special = { answer }
            engine().pass(relist = true)
            assertTrue(sessions.state.value is AuthState.SignedIn)
            assertNotNull(store.attachment(ticket.id, "2"))
        }
    }

    /** Test 1 and 2, the list: received while the app was away, then a server that says nothing. */
    @Test
    fun `mail that came in the background is on top of the list at once, before a mute server ends`() = runBlocking {
        val old = Mail(id(2), "2026-12-20T06:00:00.000Z")
        mails = listOf(old)
        val grouping = mock.grouping(on = false)
        fun repo() = MailRepository(mock.api(), mock.api(), mock.api(), store, TestNetwork(), grouping)
        val open = repo()
        special = { r -> json("""{"messages":[${row(old)}],"total":1,"nextCursor":null}""").takeIf { r.path!!.startsWith("/api/mail/messages?limit=50") } }
        open.refreshAccounts()
        open.loadFirst(Mailbox.Unified)
        special = { null }
        mails = listOf(ticket, old)
        engine().pass()

        special = { MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE) }
        for (repo in listOf(open, repo())) {
            val load = launch(Dispatchers.IO) { runCatching { repo.loadFirst(Mailbox.Unified) } }
            withTimeout(3_000) { while (repo.pages.value[Mailbox.Unified]?.rows?.map { it.id } != listOf(ticket.id, old.id)) delay(10) }
            // Another list does not wait for the first one either.
            val sent = launch(Dispatchers.IO) { runCatching { repo.loadFirst(Mailbox.inbox(ACCOUNT_A)) } }
            withTimeout(3_000) { while (repo.pages.value[Mailbox.inbox(ACCOUNT_A)]?.rows?.size != 2) delay(10) }
            load.cancel()
            sent.cancel()
        }
    }

    private companion object {
        const val NAME = "offline-mail-test.db"
        fun id(n: Int) = "%08d-0000-4000-8000-000000000000".format(n)
    }
}
