package io.selfhostr.plimail.feature.compose

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModelStore
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.core.ui.share.ShareStore
import io.selfhostr.plimail.core.ui.share.SharedFile
import io.selfhostr.plimail.core.ui.share.SharedItem
import kotlinx.coroutines.cancel
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension
import java.nio.file.Files
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CopyOnWriteArrayList

private const val ACCOUNTS = """[{"id":"a1","name":"Perso","sender_name":"Noé","email_address":"noe@exemple.ch","color":"#7da9ff",
"icon":null,"protocol":"imap","imap_skip_tls_verify":false,"oauth_public_client":false,"include_in_unified_inbox":true,
"notifications_muted":false,"notificationFolders":["INBOX"],"folder_mappings":{},"signature":"<p>Noé</p>","signature_enabled":true,
"categorization_enabled":false,"auto_cc_addresses":[],"auto_bcc_addresses":[],
"aliases":[{"id":"al1","account_id":"a1","name":"Support","email":"support@exemple.ch","reply_to":null,"signature":null,
"signature_id":null,"created_at":"2026-01-01T00:00:00Z"}]}]"""

private const val MESSAGE = """{"id":"11111111-1111-4111-8111-111111111111","uid":"7","folder":"INBOX","message_id":"<m2@exemple.ch>",
"subject":"Réunion de jeudi","from_name":"Camille Rochat","from_email":"camille@exemple.ch",
"to_addresses":[{"name":"","email":"support@exemple.ch"},{"name":"Luc","email":"luc@exemple.ch"}],
"cc_addresses":[{"name":"","email":"lea@exemple.ch"}],"reply_to":null,"in_reply_to":null,"thread_references":null,
"date":"2026-12-01T13:05:00Z","snippet":"Bonjour","is_read":true,"is_starred":false,"has_attachments":true,"account_id":"a1",
"account_name":"Perso","account_email":"noe@exemple.ch","account_color":"#7da9ff","delivery_addresses":null,"category":null,
"list_unsubscribe":null,"list_unsubscribe_post":null,"unsubscribed_at":null}"""

private const val BODY = """{"lightOnly":false,"inlineImagesFitted":false,"hasBlockedRemoteImages":false,"remoteImagesBlocked":false,
"remoteImagesProxied":false,"trackersBlocked":0,"bccAddresses":[],"text":"Bonjour,\nOn se voit jeudi ?","html":null,
"attachments":[{"part":"2","filename":"ordre-du-jour.pdf","type":"application/pdf","size":98304,"disposition":"attachment"}]}"""

private const val HELD = """{"ok":true,"pending":true,"pendingId":"22222222-2222-4222-8222-222222222222","sendAt":"2026-12-03T10:00:10Z","remainingMs":10000}"""
private const val LOST_FILE = "/api/mail/messages/33333333-3333-4333-8333-333333333333/attachments/2"

/** Enough for the phone's copy, too little for the save on the server: a slow disk must not bring that one on. */
private const val BEFORE_AUTOSAVE = 2_000L
private const val PENDING_ID = "22222222-2222-4222-8222-222222222222"

class ComposeViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    /** Answers by `METHOD /path` (without the query), each route a queue whose last answer repeats. */
    private val routes = ConcurrentHashMap<String, ConcurrentLinkedQueue<MockResponse>>()
    private val requests = CopyOnWriteArrayList<RecordedRequest>()
    private val mock = MockServer().apply {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                requests += request
                val key = "${request.method} ${request.requestUrl!!.encodedPath}"
                val queue = routes[key] ?: return MockResponse().setResponseCode(404).setBody("""{"error":"no route $key"}""")
                return if (queue.size > 1) queue.poll()!! else queue.peek()!!
            }
        }
    }

    private fun on(route: String, status: Int, body: String) {
        routes.getOrPut(route) { ConcurrentLinkedQueue() }
            .add(MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(body))
    }

    private fun reset(route: String) = routes.remove(route)

    private val client = PlimailHttp.client(mock.current)
    private val kept = MemoryRecipientCache()
    private val sharesDir = Files.createTempDirectory("shares").toFile()
    private val shares = ShareStore(sharesDir)
    private val vm = ComposeViewModel(
        ComposeRepository(mock.api(), mock.api(), mock.api(), mock.api(), mock.api(), mock.api(), client),
        HttpAttachmentUploader(client),
        ComposeTimings(autosaveMs = 3_000, suggestMs = 200, pollMs = 2_000, pollForMs = 10_000, now = { LocalTime.of(10, 42) }),
        kept,
        shares,
    )

    @AfterEach
    fun close() {
        mock.close()
        sharesDir.deleteRecursively()
        keptDir.deleteRecursively()
    }

    @Test
    fun `a share opens the composer with its files, survives a dropped network, and is deleted with the composer`() {
        val id = shares.newId()
        shares.file(id, "f0").writeText("%PDF-")
        shares.save(SharedItem(id, 1, "https://b.ch", "Titre de la page", listOf(SharedFile("f0", "plan.pdf", "application/pdf", 5))))
        baseRoutes()
        routes["POST /api/mail/attachments"] = ConcurrentLinkedQueue(
            listOf(
                MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST),
                MockResponse().setResponseCode(201).setHeader("Content-Type", "application/json").setBody(
                    """{"id":"33333333-3333-4333-8333-333333333333","filename":"plan.pdf","contentType":"application/pdf","size":5,"expiresAt":"2026-12-24T10:00:00Z"}""",
                ),
            ),
        )
        vm.start(ComposeMode.New, null, sharedId = id)
        until("accounts") { !it.loading }
        assertEquals("Titre de la page", vm.state.value.subject)
        assertEquals("https://b.ch", vm.state.value.body.text)
        val end = System.currentTimeMillis() + 5_000
        while (vm.state.value.attachments.none { (it as ComposeAttachment.Upload).serverId != null }) {
            check(System.currentTimeMillis() < end) { "timed out waiting for the upload: ${vm.state.value}" }
            advance(5_000)
            Thread.sleep(10)
        }
        assertEquals("%PDF-", sent("POST /api/mail/attachments").last().body.readUtf8())
        // Nothing is sent by itself.
        assertTrue(sent("POST /api/mail/send").isEmpty())
        assertTrue(shares.file(id, "f0").isFile)
        vm.discard()
        until("closed") { it.closed }
        // The item leaves the list, then its files leave the disk, on the thread that closed the composer.
        until("deleted") { shares.item(id) == null && sharesDir.list().orEmpty().isEmpty() }
    }

    private fun until(what: String = "", condition: (ComposeUiState) -> Boolean) {
        val end = System.currentTimeMillis() + 5_000
        while (!condition(vm.state.value)) {
            check(System.currentTimeMillis() < end) { "timed out waiting for $what: ${vm.state.value}" }
            Thread.sleep(5)
        }
    }

    /** Moves the virtual clock of `viewModelScope` (autosave, suggestions, undo countdown, polling). */
    /**
     * The send answer comes back on an OkHttp thread and the countdown starts there (unconfined main): it shows
     * Held a moment before its first delay is on the test clock, and a clock advanced in between is lost (the
     * flake of CI run 47334351472). Real time lets the delay register first.
     */
    private fun heldTimerArmed() = Thread.sleep(200)

    private fun advance(ms: Long) {
        main.dispatcher.scheduler.advanceTimeBy(ms)
        main.dispatcher.scheduler.runCurrent()
    }

    private fun json(r: RecordedRequest): JsonObject = Json.parseToJsonElement(r.body.readUtf8()).jsonObject

    private fun sent(route: String): List<RecordedRequest> = requests.filter { "${it.method} ${it.requestUrl!!.encodedPath}" == route }

    private fun baseRoutes(prefs: String = """{"undoSend":true,"undoSendDelay":5}""") {
        on("GET /api/accounts", 200, ACCOUNTS)
        on("GET /api/auth/preferences", 200, prefs)
    }

    @Test
    fun `the system taking the composer back keeps the shared files, and saving without network says so`() {
        val id = shares.newId()
        shares.file(id, "f0").writeText("%PDF-")
        shares.save(SharedItem(id, 1, "", "Titre", listOf(SharedFile("f0", "plan.pdf", "application/pdf", 5))))
        baseRoutes()
        routes["POST /api/mail/attachments"] = ConcurrentLinkedQueue(listOf(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)))
        vm.start(ComposeMode.New, null, sharedId = id)
        until("accounts") { !it.loading }
        // Far past the minute after which it used to be dropped.
        repeat(20) { advance(5_000); Thread.sleep(20) }
        assertEquals(1, vm.state.value.attachments.size)
        vm.saveAndClose()
        until("said") { it.error == ComposeError.SaveFailed }
        ViewModelStore().also { it.put("vm", vm) }.clear()
        assertTrue(shares.file(id, "f0").isFile)
    }

    @Test
    fun `new message, autocomplete, autosave, undo, then sent`() {
        baseRoutes()
        on("GET /api/address-books/suggest", 200, """{"suggestions":[{"name":"Camille Rochat","email":"camille@exemple.ch","uid":null}]}""")
        on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts"}""")
        on("POST /api/mail/draft", 200, """{"uid":42,"folder":"Drafts"}""")
        vm.start(ComposeMode.New, null)
        until("accounts") { !it.loading }
        val s0 = vm.state.value
        assertEquals(listOf("noe@exemple.ch", "support@exemple.ch"), s0.identities.map { it.email })
        assertEquals("noe@exemple.ch", s0.from?.email)
        assertEquals("Noé", s0.signature)
        assertTrue(s0.pristine)

        // A typed address becomes a chip at the comma; a suggestion is picked.
        vm.onFocus(RecipientField.To)
        vm.onRecipientInput(RecipientField.To, "luc@exemple.ch,")
        assertEquals(listOf(Recipient("luc@exemple.ch")), vm.state.value.to)
        vm.onRecipientInput(RecipientField.To, "cam")
        advance(200)
        until("suggestions") { it.suggestions.isNotEmpty() }
        assertEquals("cam", sent("GET /api/address-books/suggest").single().requestUrl!!.queryParameter("q"))
        vm.pickSuggestion(RecipientField.To, vm.state.value.suggestions.single())
        assertEquals(listOf("luc@exemple.ch", "camille@exemple.ch"), vm.state.value.to.map { it.email })
        assertEquals("", vm.state.value.input(RecipientField.To))

        vm.onSubject("Jeudi")
        vm.onBody(TextFieldValue("C'est noté.", TextRange(11)))
        advance(3_000)
        until("first save") { it.draftStatus == DraftStatus.Saved("10:42") }
        assertEquals(DraftRef(41, "Drafts", "a1"), vm.state.value.draft)
        val first = json(sent("POST /api/mail/draft").single())
        assertEquals("a1", first["accountId"]!!.jsonPrimitive.content)
        assertEquals(listOf("luc@exemple.ch", "camille@exemple.ch"), first["to"]!!.jsonArray.map { it.jsonPrimitive.content })
        assertNull(first["existingUid"])
        assertNull(first["editedSignature"])

        // The next save replaces the previous copy.
        vm.onBody(TextFieldValue("C'est noté pour jeudi.", TextRange(22)))
        advance(3_000)
        until("second save") { it.draft?.uid == 42L }
        val second = json(sent("POST /api/mail/draft")[1])
        assertEquals("41", second["existingUid"]!!.jsonPrimitive.content)
        assertEquals("Drafts", second["existingFolder"]!!.jsonPrimitive.content)

        // Held, then undone: the message is back as it was.
        on("POST /api/mail/send", 202, HELD)
        on("POST /api/mail/send/$PENDING_ID/cancel", 200, """{"cancelled":true}""")
        vm.send()
        until("held") { it.phase is SendPhase.Held }
        heldTimerArmed()
        // The user's 5 s window, shorter than the server's 10 s remainingMs.
        assertEquals(SendPhase.Held(PENDING_ID, 5), vm.state.value.phase)
        val body = json(sent("POST /api/mail/send").single())
        assertEquals("5", body["undoSeconds"]!!.jsonPrimitive.content)
        assertEquals("42", body["draft"]!!.jsonObject["uid"]!!.jsonPrimitive.content)
        assertEquals("C'est noté pour jeudi.", body["body"]!!.jsonPrimitive.content)
        assertEquals(false, body["bodyIsHtml"]!!.jsonPrimitive.content.toBoolean())
        advance(3_000)
        assertEquals(SendPhase.Held(PENDING_ID, 2), vm.state.value.phase)
        vm.undo()
        until("undone") { it.phase == SendPhase.Editing }
        assertEquals("C'est noté pour jeudi.", vm.state.value.body.text)
        assertFalse(vm.state.value.closed)

        // Sent for good: the window runs out, the status says sent, the screen closes.
        on("GET /api/mail/send/$PENDING_ID", 200, """{"status":"sent","result":{"ok":true}}""")
        vm.send()
        until("held again") { it.phase is SendPhase.Held }
        heldTimerArmed()
        advance(5_000)
        assertEquals(SendPhase.Delivering, vm.state.value.phase)
        advance(1_000)
        until("sent") { it.closed }
        assertEquals(SendPhase.Sent, vm.state.value.phase)
    }

    @Test
    fun `offline, the addresses kept on the phone are suggested, and a sent message keeps its recipients`() {
        baseRoutes()
        on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts"}""")
        on("POST /api/mail/send", 200, """{"ok":true,"messageId":"<x@exemple.ch>"}""")
        kept.remember(listOf(Recipient("camille@exemple.ch", "Camille Rochat")))
        // No route for the suggestions: the server cannot answer.
        vm.start(ComposeMode.New, null)
        until("accounts") { !it.loading }
        vm.onFocus(RecipientField.To)
        vm.onRecipientInput(RecipientField.To, "roch")
        advance(200)
        until("kept suggestion") { it.suggestions.isNotEmpty() }
        assertEquals(listOf(Recipient("camille@exemple.ch", "Camille Rochat")), vm.state.value.suggestions)
        vm.pickSuggestion(RecipientField.To, vm.state.value.suggestions.single())
        vm.onRecipientInput(RecipientField.To, "luc@exemple.ch,")
        vm.onSubject("Jeudi")
        vm.send()
        until("sent") { it.phase == SendPhase.Sent }
        assertEquals(listOf("camille@exemple.ch", "luc@exemple.ch"), kept.matches("exemple").map { it.email })
    }

    @Test
    fun `send later schedules the message once and shows the time before closing`() {
        baseRoutes()
        on("POST /api/mail/scheduled", 201, """{"id":"44444444-4444-4444-8444-444444444444","sendAt":"2026-12-08T07:00:00.000Z","status":"scheduled"}""")
        vm.start(ComposeMode.New, null)
        until("accounts") { !it.loading }
        vm.openSchedule()
        assertEquals(ComposeDialog.Schedule, vm.state.value.dialog)

        // No recipient yet: refused, nothing sent to the server.
        vm.schedule(Instant.parse("2026-12-08T07:00:00Z"), ZoneId.of("Europe/Zurich"))
        assertEquals(ComposeError.NoRecipient, vm.state.value.error)
        assertTrue(sent("POST /api/mail/scheduled").isEmpty())

        vm.onRecipientInput(RecipientField.To, "luc@exemple.ch ")
        vm.onSubject("Plus tard")
        vm.schedule(Instant.parse("2026-12-08T07:00:00Z"), ZoneId.of("Europe/Zurich"))
        until("scheduled") { it.phase is SendPhase.Scheduled }
        assertFalse(vm.state.value.closed)
        val body = json(sent("POST /api/mail/scheduled").single())
        assertEquals("2026-12-08T07:00:00Z", body["sendAt"]!!.jsonPrimitive.content)
        assertEquals("Europe/Zurich", body["timeZone"]!!.jsonPrimitive.content)
        assertEquals("a1", body["accountId"]!!.jsonPrimitive.content)
        assertEquals("luc@exemple.ch", body["to"]!!.jsonArray.single().jsonPrimitive.content)
        assertTrue(body["clientKey"]!!.jsonPrimitive.content.length == 36)
        assertTrue(sent("POST /api/mail/send").isEmpty())
        advance(1_500)
        until("closed") { it.closed }
    }

    @Test
    fun `a refused schedule keeps the message and says why`() {
        baseRoutes()
        on("POST /api/mail/scheduled", 400, """{"error":"The scheduled time must be at least a minute from now.","code":"too_soon"}""")
        vm.start(ComposeMode.New, null)
        until("accounts") { !it.loading }
        vm.onRecipientInput(RecipientField.To, "luc@exemple.ch ")
        vm.schedule(Instant.parse("2026-12-08T07:00:00Z"), ZoneId.of("Europe/Zurich"))
        until("refused") { it.error != null }
        assertEquals(ComposeError.ScheduleTooSoon, vm.state.value.error)
        assertEquals(SendPhase.Editing, vm.state.value.phase)
        assertFalse(vm.state.value.closed)
    }

    @Test
    fun `reply to all starts from the original and sends without undo`() {
        baseRoutes(prefs = """{"undoSend":false}""")
        on("GET /api/mail/messages/11111111-1111-4111-8111-111111111111", 200, MESSAGE)
        on("GET /api/mail/messages/11111111-1111-4111-8111-111111111111/body", 200, BODY)
        on("POST /api/mail/send", 200, """{"ok":true,"sentFolder":"Sent","messageId":"<x@exemple.ch>"}""")
        vm.start(ComposeMode.ReplyAll, "11111111-1111-4111-8111-111111111111")
        until("message") { !it.loading }
        val s = vm.state.value
        assertEquals(listOf("camille@exemple.ch", "luc@exemple.ch"), s.to.map { it.email })
        assertEquals(listOf("lea@exemple.ch"), s.cc.map { it.email })
        assertTrue(s.showCcBcc)
        assertEquals("Re: Réunion de jeudi", s.subject)
        // Written to the alias: answered from it, with the account's signature (the alias has none).
        assertEquals("support@exemple.ch", s.from?.email)
        assertEquals("Noé", s.signature)

        vm.toggleSignature()
        vm.bold()
        vm.onBody(TextFieldValue("**Oui**, à jeudi", TextRange(16)))
        vm.send()
        until("sent") { it.closed }
        val body = json(sent("POST /api/mail/send").single())
        assertEquals("al1", body["aliasId"]!!.jsonPrimitive.content)
        assertEquals("<m2@exemple.ch>", body["inReplyTo"]!!.jsonPrimitive.content)
        assertEquals("", body["editedSignature"]!!.jsonPrimitive.content)
        assertEquals(true, body["bodyIsHtml"]!!.jsonPrimitive.content.toBoolean())
        assertEquals("<div><strong>Oui</strong>, à jeudi</div>", body["body"]!!.jsonPrimitive.content)
        assertTrue(body["quotedBody"]!!.jsonPrimitive.content.contains("> On se voit jeudi ?"))
        assertNull(body["undoSeconds"])
    }

    @Test
    fun `a forward carries the files of the original, and a failed delivery reopens the message`() {
        baseRoutes()
        on("GET /api/mail/messages/11111111-1111-4111-8111-111111111111", 200, MESSAGE)
        on("GET /api/mail/messages/11111111-1111-4111-8111-111111111111/body", 200, BODY)
        on("POST /api/mail/send", 202, HELD)
        on("GET /api/mail/send/$PENDING_ID", 200, """{"status":"failed","error":"Mailbox unavailable"}""")
        vm.start(ComposeMode.Forward, "11111111-1111-4111-8111-111111111111")
        until("message") { !it.loading }
        assertEquals("Fwd: Réunion de jeudi", vm.state.value.subject)
        assertEquals(listOf("ordre-du-jour.pdf"), vm.state.value.attachments.map { it.name })

        vm.send()
        assertEquals(ComposeError.NoRecipient, vm.state.value.error)
        vm.onRecipientInput(RecipientField.To, "luc")
        vm.send()
        assertEquals(ComposeError.BadRecipient("luc"), vm.state.value.error)
        vm.removeRecipient(RecipientField.To, Recipient("luc"))
        vm.onRecipientInput(RecipientField.To, "luc@exemple.ch ")
        vm.send()
        until("held") { it.phase is SendPhase.Held }
        heldTimerArmed()
        val body = json(sent("POST /api/mail/send").single())
        val forwarded = body["forwardedAttachments"]!!.jsonArray.single().jsonObject
        assertEquals("2", forwarded["part"]!!.jsonPrimitive.content)
        advance(11_000)
        until("failed") { it.phase == SendPhase.Editing }
        // Not a sentence of the mail server: nothing in English.
        assertEquals(ComposeError.SendFailed(), vm.state.value.error)
    }

    @Test
    fun `a mail server that takes minutes is said, the screen may be left after a minute, and the send is handed over`() {
        baseRoutes()
        on("POST /api/mail/send", 202, HELD)
        on("GET /api/mail/send/$PENDING_ID", 200, """{"status":"sending","awaitingServer":true}""")
        on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts"}""")
        val asked = CopyOnWriteArrayList<String>()
        val scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Job())
        val watcher = SendWatcher({ id -> asked += id; error("no answer in this test") }, io.selfhostr.plimail.core.ui.UndoCenter(), scope, 2_000, POLL_FOR_MS)
        val slow = ComposeViewModel(
            ComposeRepository(mock.api(), mock.api(), mock.api(), mock.api(), mock.api(), mock.api(), client),
            HttpAttachmentUploader(client),
            ComposeTimings(autosaveMs = 3_000, suggestMs = 200, pollMs = 2_000, pollForMs = POLL_FOR_MS, now = { LocalTime.of(10, 42) }),
            this.kept,
            shares,
            watcher,
        )
        // The virtual clock moves 2 s at a time, the real one lets each answer of the mock server come back.
        fun until(what: String, condition: (ComposeUiState) -> Boolean) {
            var steps = 0
            while (!condition(slow.state.value)) {
                check(steps++ < 2_000) { "timed out waiting for $what: ${slow.state.value}" }
                advance(2_000)
                Thread.sleep(15)
            }
        }
        slow.start(ComposeMode.New, null)
        until("ready") { !it.loading }
        slow.onRecipientInput(RecipientField.To, "luc@exemple.ch ")
        slow.onSubject("Devis 2027")
        slow.onBody(TextFieldValue("Bonjour", TextRange(7)))
        slow.send()
        until("held") { it.phase is SendPhase.Held }
        // The message is in Drafts before it goes: what the person can reopen is what was sent.
        assertEquals(1, sent("POST /api/mail/draft").size)
        val draftOfSend = json(sent("POST /api/mail/send").single())["draft"]!!.jsonObject
        assertEquals("41", draftOfSend["uid"]!!.jsonPrimitive.content)
        until("delivering") { it.phase == SendPhase.Delivering }
        assertEquals(0, slow.state.value.waiting)
        // Held on the bar: not said, and the screen is not left before it was said.
        slow.cancel()
        assertFalse(slow.state.value.closed)
        val from = main.dispatcher.scheduler.currentTime
        until("said once") { it.waiting == 1 }
        assertTrue(main.dispatcher.scheduler.currentTime - from >= 18_000)
        slow.cancel()
        assertFalse(slow.state.value.closed)
        until("said twice") { it.waiting == 2 }
        assertTrue(main.dispatcher.scheduler.currentTime - from >= 58_000)
        // Said to the person: the screen may be left.
        slow.cancel()
        assertTrue(slow.state.value.closed)
        assertEquals(SendPhase.Delivering, slow.state.value.phase)
        slow.handOver()
        val end = System.currentTimeMillis() + 5_000
        while (asked.isEmpty()) {
            check(System.currentTimeMillis() < end) { "the send was not handed over" }
            Thread.sleep(20)
        }
        assertEquals(PENDING_ID, asked.first())
        scope.cancel()
    }

    @Test
    fun `a draft left by a send that failed reopens with everything it held`() {
        baseRoutes()
        val draftId = "33333333-3333-4333-8333-333333333333"
        val row = MESSAGE.replace("11111111-1111-4111-8111-111111111111", draftId).replace("\"uid\":\"7\"", "\"uid\":\"41\"")
            .replace("\"folder\":\"INBOX\"", "\"folder\":\"Drafts\"").replace("\"in_reply_to\":null", "\"in_reply_to\":\"<orig@exemple.ch>\"")
            .replace("\"thread_references\":null", "\"thread_references\":\"<orig@exemple.ch>\"").replace("Réunion de jeudi", "Devis 2027")
            .replace("\"has_attachments\":true", "\"has_attachments\":false")
            .replace("\"from_email\":\"camille@exemple.ch\"", "\"from_email\":\"noe@exemple.ch\"")
        val listed = row.trimEnd().dropLast(1) + ""","is_bulk":false,"reaction_emoji":null,"has_contact_photo":false}"""
        on("GET /api/mail/messages", 200, """{"messages":[$listed],"total":1,"nextCursor":null}""")
        on("GET /api/mail/messages/$draftId", 200, row)
        on("GET /api/mail/messages/$draftId/body", 200, BODY.replace(Regex("\"attachments\":\\[.*\\]"), "\"attachments\":[]").replace("On se voit jeudi ?", "Voici le devis."))
        vm.start(ComposeMode.New, null, draft = DraftRef(41, "Drafts", "a1"), options = ReopenOptions(highPriority = true, readReceipt = true))
        until("draft") { !it.loading }
        val s = vm.state.value
        assertNull(s.loadError)
        // The message route cannot tell them: they come from the ids kept on the phone.
        assertTrue(s.highPriority)
        assertTrue(s.readReceipt)
        assertEquals("Devis 2027", s.subject)
        assertEquals(listOf("support@exemple.ch", "luc@exemple.ch"), s.to.map { it.email })
        assertEquals(listOf("lea@exemple.ch"), s.cc.map { it.email })
        assertTrue(s.body.text.contains("Voici le devis."))
        assertEquals("<orig@exemple.ch>", s.quote?.inReplyTo)
        // The next save replaces this copy, it does not make another.
        assertEquals(DraftRef(41, "Drafts", "a1"), s.draft)
    }

    @Test
    fun `a draft that is not there any more says it cannot be loaded`() {
        baseRoutes()
        on("GET /api/mail/messages", 200, """{"messages":[],"total":0,"nextCursor":null}""")
        vm.start(ComposeMode.New, null, draft = DraftRef(41, "Drafts", "a1"))
        until("failed") { it.loadError != null }
        assertNotNull(vm.state.value.loadError)
    }

    @Test
    fun `a file of a reopened draft comes back, though the server gives its size as the mail carries it`() {
        baseRoutes()
        val draftId = "33333333-3333-4333-8333-333333333333"
        val row = MESSAGE.replace("11111111-1111-4111-8111-111111111111", draftId).replace("\"uid\":\"7\"", "\"uid\":\"41\"").replace("INBOX", "Drafts")
        on("GET /api/mail/messages", 200, """{"messages":[${row.trimEnd().dropLast(1)},"is_bulk":false,"reaction_emoji":null,"has_contact_photo":false}],"total":1,"nextCursor":null}""")
        on("GET /api/mail/messages/$draftId", 200, row)
        // 16 bytes, 24 in base64.
        on("GET /api/mail/messages/$draftId/body", 200, BODY.replace("\"size\":98304", "\"size\":24,\"encoding\":\"base64\""))
        on("GET /api/mail/messages/$draftId/attachments/2", 200, "0123456789abcdef")
        on("POST /api/mail/attachments", 201, """{"id":"55555555-5555-4555-8555-555555555555","filename":"ordre-du-jour.pdf","contentType":"application/pdf","size":16,"expiresAt":"2026-12-05T10:00:00Z"}""")
        vm.start(ComposeMode.New, null, draft = DraftRef(41, "Drafts", "a1"))
        until("file") { st -> st.attachments.any { (it as ComposeAttachment.Upload).serverId != null } }
        assertEquals("0123456789abcdef", sent("POST /api/mail/attachments").single().body.readUtf8())
        assertEquals(16L, vm.state.value.attachments.single().size)
        assertNull(vm.state.value.error)
    }

    private val uploaded = """{"id":"55555555-5555-4555-8555-555555555555","filename":"ordre-du-jour.pdf","contentType":"application/pdf","size":16,"expiresAt":"2026-12-05T10:00:00Z"}"""

    /** A saved draft (41) with a file of 16 bytes, 24 in base64, whose bytes the server does not give for now. */
    private fun draftWithLostFile(reply: Boolean) {
        baseRoutes("""{"undoSend":false}""")
        val id = "11111111-1111-4111-8111-111111111111"
        val draftId = "33333333-3333-4333-8333-333333333333"
        val body = BODY.replace("\"size\":98304", "\"size\":24,\"encoding\":\"base64\"")
        val row = MESSAGE.replace(id, draftId).replace("\"uid\":\"7\"", "\"uid\":\"41\"").replace("INBOX", "Drafts")
        on("GET /api/mail/messages", 200, """{"messages":[${row.trimEnd().dropLast(1)},"is_bulk":false,"reaction_emoji":null,"has_contact_photo":false}],"total":1,"nextCursor":null}""")
        on("GET /api/mail/messages/$draftId", 200, row)
        on("GET /api/mail/messages/$draftId/body", 200, body)
        on("GET /api/mail/messages/$id", 200, MESSAGE)
        on("GET /api/mail/messages/$id/body", 200, BODY)
        on(
            "GET /api/mail/messages/$id/reply-draft", 200,
            """{"draft":{"id":"$draftId","account_id":"a1","folder":"Drafts","uid":41,"message_id":"<d@exemple.ch>","subject":"Re: Réunion de jeudi","from_email":"noe@exemple.ch",
            "to_addresses":[{"name":"","email":"camille@exemple.ch"}],"cc_addresses":[],"bcc_addresses":[],"has_attachments":true},
            "body":{"html":null,"text":"Oui.","attachments":[{"part":"2","filename":"ordre-du-jour.pdf","type":"application/pdf","size":24,"encoding":"base64"}]}}""",
        )
        on("GET /api/mail/messages/$draftId/attachments/2", 502, """{"error":"Could not read the attachment"}""")
        on("POST /api/mail/attachments", 201, uploaded)
        on("POST /api/mail/draft", 200, """{"uid":42,"folder":"Drafts"}""")
        on("POST /api/mail/send", 200, """{"ok":true,"sentFolder":"Sent"}""")
        if (reply) vm.start(ComposeMode.Reply, id) else vm.start(ComposeMode.New, null, draft = DraftRef(41, "Drafts", "a1"))
        until("not back") { it.missing.size == 1 && it.error != null }
    }

    @Test
    fun `a reopened send goes without its file only on the person's word`() {
        draftWithLostFile(reply = false)
        vm.onSubject("Sans le fichier")
        vm.send()
        assertEquals(ComposeDialog.SendWithoutFiles, vm.state.value.dialog)
        assertTrue(sent("POST /api/mail/send").isEmpty())
        vm.withoutFiles()
        until("sent") { it.closed }
        assertNull(json(sent("POST /api/mail/send").single())["uploadedAttachments"])
    }

    @Test
    fun `a shared file that is gone is asked about, a forward without its files does not open`() {
        val id = shares.newId()
        shares.save(SharedItem(id, 1, "", "Titre", listOf(SharedFile("f0", "plan.pdf", "application/pdf", 5))))
        baseRoutes()
        on("POST /api/mail/attachments", 201, uploaded)
        vm.start(ComposeMode.New, null, sharedId = id)
        until("gone") { it.missing.size == 1 && it.error != null }
        vm.onRecipientInput(RecipientField.To, "luc@exemple.ch ")
        vm.send()
        assertEquals(ComposeDialog.SendWithoutFiles, vm.state.value.dialog)

        val forward = composer(NoLocalDrafts)
        on("GET /api/mail/messages/11111111-1111-4111-8111-111111111111", 200, MESSAGE)
        on("GET /api/mail/messages/11111111-1111-4111-8111-111111111111/body", 502, """{"error":"x"}""")
        forward.start(ComposeMode.Forward, "11111111-1111-4111-8111-111111111111")
        forward.wait("not opened") { it.loadError != null }
    }

    @Test
    fun `a forward's base64 file is counted at its own size, and sent by the server`() {
        baseRoutes("""{"undoSend":false}""")
        on("GET /api/mail/messages/11111111-1111-4111-8111-111111111111", 200, MESSAGE)
        on("GET /api/mail/messages/11111111-1111-4111-8111-111111111111/body", 200, BODY.replace("\"size\":98304", "\"size\":24,\"encoding\":\"base64\""))
        on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts"}""")
        on("POST /api/mail/send", 404, """{"error":"Attachment not found in message"}""")
        vm.start(ComposeMode.Forward, "11111111-1111-4111-8111-111111111111")
        until("message") { !it.loading }
        assertEquals(18L, vm.state.value.attachedBytes)
        vm.onRecipientInput(RecipientField.To, "luc@exemple.ch ")
        vm.send()
        until("refused") { it.phase == SendPhase.Editing && it.error != null }
        assertEquals("2", json(sent("POST /api/mail/send").single())["forwardedAttachments"]!!.jsonArray.single().jsonObject["part"]!!.jsonPrimitive.content)
        assertEquals(ComposeError.SendFailed(SendReason.FilesGone), vm.state.value.error)
        assertTrue(sent("POST /api/mail/attachments").isEmpty())
    }

    @Test
    fun `a draft whose files could not be listed stays as it is in Drafts`() {
        draftWithLostFile(reply = false)
        val reply = "GET /api/mail/messages/11111111-1111-4111-8111-111111111111/reply-draft"
        reset(reply)
        on(reply, 200, """{"draft":{"id":"33333333-3333-4333-8333-333333333333","account_id":"a1","folder":"Drafts","uid":41,"message_id":"<d@exemple.ch>","has_attachments":true},"body":{"html":null,"text":"Oui.","attachments":[]}}""")
        val other = composer(NoLocalDrafts)
        other.start(ComposeMode.Reply, "11111111-1111-4111-8111-111111111111")
        other.wait("opened") { !it.loading }
        assertEquals(ComposeError.DraftIncomplete, other.state.value.error)
        assertNull(other.state.value.draft)
    }

    @Test
    fun `a file whose size was said wrong goes up all the same`() {
        baseRoutes()
        on("POST /api/mail/attachments", 201, uploaded)
        vm.start(ComposeMode.New, null)
        until("ready") { !it.loading }
        for (said in listOf(24L, 10L)) {
            vm.addFiles(listOf(PickedFile("a.txt", "text/plain", said) { "0123456789abcdef".byteInputStream() }))
            until("up") { s -> s.attachments.isNotEmpty() && s.attachments.all { (it as ComposeAttachment.Upload).serverId != null } }
            assertEquals("0123456789abcdef", sent("POST /api/mail/attachments").last().body.readUtf8())
        }
        assertEquals(2, vm.state.value.attachments.size)
    }

    private val quoteRoute = "GET /api/mail/messages/11111111-1111-4111-8111-111111111111/quote"
    private val quoteJson = """{"html":"<p>Voir <img src=\"cid:logo\"></p>","inline":[{"part":"3","contentId":"logo","type":"image/png","size":2048}]}"""

    @Test
    fun `a reply quotes the original as html and carries its inline images, without a chip`() {
        baseRoutes()
        on("GET /api/mail/messages/11111111-1111-4111-8111-111111111111", 200, MESSAGE)
        on("GET /api/mail/messages/11111111-1111-4111-8111-111111111111/body", 200, BODY)
        on("GET /api/mail/messages/11111111-1111-4111-8111-111111111111/reply-draft", 200, """{"draft":null}""")
        on(quoteRoute, 200, quoteJson)
        on("POST /api/mail/send", 200, """{"ok":true}""")
        vm.start(ComposeMode.Reply, "11111111-1111-4111-8111-111111111111")
        until("message") { !it.loading }
        assertTrue(vm.state.value.chips.isEmpty())
        vm.onRecipientInput(RecipientField.To, "luc@exemple.ch ")
        vm.send()
        until("sent") { it.closed }
        val body = json(sent("POST /api/mail/send").single())
        val html = body["quotedBodyHtml"]!!.jsonPrimitive.content
        assertTrue(html.contains("<blockquote") && html.contains("cid:logo"), html)
        val inline = body["forwardedAttachments"]!!.jsonArray.single().jsonObject
        assertEquals("3", inline["part"]!!.jsonPrimitive.content)
        assertEquals("logo", inline["contentId"]!!.jsonPrimitive.content)
    }

    @Test
    fun `a forward keeps removable file chips and sends the quote and the kept files when scheduled`() {
        baseRoutes()
        on("GET /api/mail/messages/11111111-1111-4111-8111-111111111111", 200, MESSAGE)
        on("GET /api/mail/messages/11111111-1111-4111-8111-111111111111/body", 200, BODY)
        on(quoteRoute, 200, quoteJson)
        on("POST /api/mail/scheduled", 201, """{"id":"44444444-4444-4444-8444-444444444444","sendAt":"2026-12-20T09:00:00.000Z","status":"scheduled"}""")
        vm.start(ComposeMode.Forward, "11111111-1111-4111-8111-111111111111")
        until("message") { !it.loading }
        assertEquals(listOf("ordre-du-jour.pdf"), vm.state.value.chips.map { it.name })
        vm.onRecipientInput(RecipientField.To, "luc@exemple.ch ")
        vm.schedule(Instant.parse("2026-12-20T09:00:00Z"), ZoneId.of("Europe/Zurich"))
        until("scheduled") { it.phase is SendPhase.Scheduled }
        val body = json(sent("POST /api/mail/scheduled").single())
        assertTrue(body["quotedBodyHtml"]!!.jsonPrimitive.content.contains("cid:logo"))
        val parts = body["forwardedAttachments"]!!.jsonArray.map { it.jsonObject["part"]!!.jsonPrimitive.content }
        assertEquals(listOf("2", "3"), parts)
    }

    @Test
    fun `a removed forwarded file is not sent, the inline image stays`() {
        baseRoutes()
        on("GET /api/mail/messages/11111111-1111-4111-8111-111111111111", 200, MESSAGE)
        on("GET /api/mail/messages/11111111-1111-4111-8111-111111111111/body", 200, BODY)
        on(quoteRoute, 200, quoteJson)
        on("POST /api/mail/send", 200, """{"ok":true}""")
        vm.start(ComposeMode.Forward, "11111111-1111-4111-8111-111111111111")
        until("message") { !it.loading }
        vm.removeAttachment(vm.state.value.chips.single().key)
        vm.onRecipientInput(RecipientField.To, "luc@exemple.ch ")
        vm.send()
        until("sent") { it.closed }
        val parts = json(sent("POST /api/mail/send").single())["forwardedAttachments"]!!.jsonArray.map { it.jsonObject["part"]!!.jsonPrimitive.content }
        assertEquals(listOf("3"), parts)
    }

    @Test
    fun `reply templates come from the preferences and are inserted at the cursor`() {
        baseRoutes("""{"undoSend":false,"replyTemplates":[{"id":"t1","name":"Merci","html":"<p>Merci,<br>bonne journée</p>"}]}""")
        vm.start(ComposeMode.New, null)
        until("templates") { !it.loading && it.templates.isNotEmpty() }
        assertEquals(listOf("Merci"), vm.state.value.templates.map { it.name })
        vm.onBody(TextFieldValue("Bonjour,", TextRange(8)))
        vm.insertTemplate(vm.state.value.templates.single())
        assertEquals("Bonjour,Merci,\nbonne journée", vm.state.value.body.text)
    }

    @Test
    fun `files upload with progress, can be removed, and a refused one says why`() {
        baseRoutes()
        on(
            "POST /api/mail/attachments",
            201,
            """{"id":"33333333-3333-4333-8333-333333333333","filename":"plan.pdf","contentType":"application/pdf","size":40000,"expiresAt":"2026-12-04T10:00:00Z"}""",
        )
        on("DELETE /api/mail/attachments/33333333-3333-4333-8333-333333333333", 200, """{"ok":true}""")
        vm.start(ComposeMode.New, null)
        until("accounts") { !it.loading }
        val bytes = ByteArray(40_000) { 1 }
        vm.addFiles(listOf(PickedFile("plan été.pdf", "application/pdf", bytes.size.toLong()) { bytes.inputStream() }))
        until("uploaded") { s -> s.attachments.any { (it as ComposeAttachment.Upload).serverId != null } }
        val upload = sent("POST /api/mail/attachments").single()
        assertEquals("plan%20%C3%A9t%C3%A9.pdf", upload.getHeader("X-Filename"))
        assertEquals("application/pdf", upload.getHeader("Content-Type"))
        assertEquals(40_000L, upload.bodySize)
        assertEquals(1f, (vm.state.value.attachments.single() as ComposeAttachment.Upload).progress)

        vm.removeAttachment(vm.state.value.attachments.single().key)
        assertTrue(vm.state.value.attachments.isEmpty())
        until("deleted") { sent("DELETE /api/mail/attachments/33333333-3333-4333-8333-333333333333").isNotEmpty() }

        reset("POST /api/mail/attachments")
        on("POST /api/mail/attachments", 413, """{"error":"Attachment too large","maxBytes":26214400}""")
        vm.addFiles(listOf(PickedFile("film.mov", "video/quicktime", 1_000L) { ByteArray(1_000).inputStream() }))
        until("refused") { it.error != null }
        assertEquals(ComposeError.TooLarge("film.mov"), vm.state.value.error)
        // It stays, marked, until it is taken out or tried again.
        assertEquals(listOf("film.mov"), vm.state.value.missing.map { it.name })
        assertFalse(vm.state.value.uploading)

        // Over 25 MB together: refused before any upload.
        vm.addFiles(listOf(PickedFile("gros.zip", "application/zip", MAX_ATTACHMENT_BYTES + 1) { error("not read") }))
        assertEquals(ComposeError.TooLarge("gros.zip"), vm.state.value.error)
        assertEquals(0L, vm.state.value.attachedBytes)
        vm.onRecipientInput(RecipientField.To, "luc@exemple.ch ")
        vm.send()
        assertEquals(ComposeDialog.SendWithoutFiles, vm.state.value.dialog)
        vm.dismissDialog()
        vm.state.value.missing.forEach { vm.removeAttachment(it.key) }
        assertTrue(vm.state.value.missing.isEmpty())
    }

    @Test
    fun `a file that has gone from the phone stays marked, and never ends the app`() {
        baseRoutes()
        vm.start(ComposeMode.New, null)
        until("accounts") { !it.loading }
        // On a phone, what a thread of OkHttp throws ends the app: here it is only seen by this handler.
        val before = Thread.getDefaultUncaughtExceptionHandler()
        val ended = java.util.concurrent.CopyOnWriteArrayList<Throwable>()
        Thread.setDefaultUncaughtExceptionHandler { _, e -> ended += e }
        try {
            vm.addFiles(listOf(PickedFile("photo.jpg", "image/jpeg", 1_000L) { throw SecurityException("Permission Denial") }))
            until("marked") { it.missing.size == 1 && it.error != null && !it.uploading }
            vm.retryFiles()
            until("marked again") { it.missing.size == 1 && it.error != null && !it.uploading }
        } finally {
            Thread.setDefaultUncaughtExceptionHandler(before)
        }
        assertEquals(emptyList<Throwable>(), ended.toList())
        assertEquals(listOf("photo.jpg"), vm.state.value.missing.map { it.name })
    }

    /** A reply draft (41) with a file of 16 bytes, 24 in base64, that the server does not give for now. */
    private fun replyWithLostFile() {
        val id = "11111111-1111-4111-8111-111111111111"
        baseRoutes("""{"undoSend":false}""")
        on("GET /api/mail/messages/$id", 200, MESSAGE)
        on("GET /api/mail/messages/$id/body", 200, BODY)
        on(
            "GET /api/mail/messages/$id/reply-draft", 200,
            """{"draft":{"id":"33333333-3333-4333-8333-333333333333","account_id":"a1","folder":"Drafts","uid":41,"message_id":"<d@exemple.ch>","subject":"Re: Réunion de jeudi",
            "from_email":"noe@exemple.ch","to_addresses":[{"name":"","email":"camille@exemple.ch"}],"cc_addresses":[],"bcc_addresses":[],"has_attachments":true},
            "body":{"html":null,"text":"Oui.","attachments":[{"part":"2","filename":"doc1.txt","type":"text/plain","size":24,"encoding":"base64"}]}}""",
        )
        on("GET $LOST_FILE", 502, """{"error":"Could not read the attachment"}""")
        on("POST /api/mail/attachments", 201, """{"id":"55555555-5555-4555-8555-555555555555","filename":"doc1.txt","contentType":"text/plain","size":16,"expiresAt":"2026-12-05T10:00:00Z"}""")
        on("POST /api/mail/draft", 200, """{"uid":42,"folder":"Drafts"}""")
        on("POST /api/mail/send", 200, """{"ok":true,"sentFolder":"Sent"}""")
        vm.start(ComposeMode.Reply, id)
        until("not back") { it.missing.size == 1 && it.error != null }
    }

    @Test
    fun `a file of the draft that did not come back stops the mail and the draft, and comes back when tried again`() {
        replyWithLostFile()
        assertEquals(ComposeError.UploadFailed("doc1.txt"), vm.state.value.error)
        // Written on: the copy in Drafts, which has the file, is not replaced.
        vm.onBody(TextFieldValue("Oui, voir le document.", TextRange(22)))
        advance(10_000)
        vm.send()
        assertEquals(ComposeDialog.SendWithoutFiles, vm.state.value.dialog)
        vm.dismissDialog()
        vm.openSchedule()
        assertEquals(ComposeDialog.ScheduleWithoutFiles, vm.state.value.dialog)
        vm.dismissDialog()
        vm.saveAndClose()
        until("asked") { it.dialog == ComposeDialog.SaveWithoutFiles }
        assertTrue(sent("POST /api/mail/send").isEmpty())
        assertTrue(sent("POST /api/mail/draft").isEmpty())

        reset("GET $LOST_FILE")
        on("GET $LOST_FILE", 200, "0123456789abcdef")
        vm.retryFiles()
        until("back") { it.missing.isEmpty() && !it.uploading }
        assertEquals("0123456789abcdef", sent("POST /api/mail/attachments").last().body.readUtf8())
        vm.send()
        until("sent") { it.closed }
        assertEquals(1, json(sent("POST /api/mail/send").single())["uploadedAttachments"]!!.jsonArray.size)
    }

    @Test
    fun `the mail goes without its file on the person's word only`() {
        replyWithLostFile()
        vm.send()
        assertTrue(sent("POST /api/mail/send").isEmpty())
        vm.withoutFiles()
        until("sent") { it.closed }
        assertNull(json(sent("POST /api/mail/send").single())["uploadedAttachments"])
    }

    @Test
    fun `leaving with a draft that has its files deletes their uploads`() {
        baseRoutes()
        on(
            "POST /api/mail/attachments",
            201,
            """{"id":"33333333-3333-4333-8333-333333333333","filename":"plan.pdf","contentType":"application/pdf","size":4,"expiresAt":"2026-12-04T10:00:00Z"}""",
        )
        on("POST /api/mail/draft", 200, """{"uid":9,"folder":"Drafts"}""")
        on("DELETE /api/mail/attachments/33333333-3333-4333-8333-333333333333", 200, """{"ok":true}""")
        vm.start(ComposeMode.New, null)
        until("accounts") { !it.loading }
        vm.addFiles(listOf(PickedFile("plan.pdf", "application/pdf", 4) { ByteArray(4).inputStream() }))
        until("uploaded") { s -> s.attachments.any { (it as ComposeAttachment.Upload).serverId != null } }
        vm.saveAndClose()
        until("saved and closed") { it.closed }
        assertEquals("33333333-3333-4333-8333-333333333333", json(sent("POST /api/mail/draft").last())["uploadedAttachments"]!!.jsonArray.single().jsonPrimitive.content)
        assertEquals(1, sent("DELETE /api/mail/attachments/33333333-3333-4333-8333-333333333333").size)
    }

    // ---- Files the server no longer has ----

    private val oldId = "33333333-3333-4333-8333-333333333333"
    private val newId = "55555555-5555-4555-8555-555555555555"
    private val goneAnswer = """{"error":"Attachment not found"}"""

    private fun uploadAnswer(id: String) =
        """{"id":"$id","filename":"plan.pdf","contentType":"application/pdf","size":5,"expiresAt":"2026-12-04T10:00:00Z"}"""

    private fun RecordedRequest.named(body: JsonObject = json(this)) = body["uploadedAttachments"]?.jsonArray?.map { it.jsonPrimitive.content }.orEmpty()

    /** A message to Luc with plan.pdf uploaded; [readable] false: the phone cannot read the file a second time. */
    private fun withFile(readable: Boolean = true, undo: String = """{"undoSend":false}""") {
        baseRoutes(undo)
        on("POST /api/mail/attachments", 201, uploadAnswer(oldId))
        on("POST /api/mail/attachments", 201, uploadAnswer(newId))
        on("DELETE /api/mail/attachments/$oldId", 404, goneAnswer)
        vm.start(ComposeMode.New, null)
        until("accounts") { !it.loading }
        var reads = 0
        vm.addFiles(listOf(PickedFile("plan.pdf", "application/pdf", 5) { if (reads++ == 0 || readable) "%PDF-".byteInputStream() else throw java.io.FileNotFoundException() }))
        until("uploaded") { s -> s.attachments.any { (it as ComposeAttachment.Upload).serverId == oldId } }
        vm.onRecipientInput(RecipientField.To, "luc@exemple.ch ")
        vm.onSubject("Plan")
    }

    @Test
    fun `a save whose files are gone from the server uploads them again and saves once more`() {
        withFile()
        on("POST /api/mail/draft", 404, goneAnswer)
        on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts"}""")
        advance(3_000)
        until("saved") { it.draft?.uid == 41L }
        assertEquals(listOf(listOf(oldId), listOf(newId)), sent("POST /api/mail/draft").map { it.named() })
        assertEquals("%PDF-", sent("POST /api/mail/attachments").last().body.readUtf8())
        assertNull(vm.state.value.error)
        assertTrue(vm.state.value.missing.isEmpty())
    }

    @Test
    fun `a send whose files are gone uploads them again and goes once, under the same key`() {
        withFile()
        on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts"}""")
        on("POST /api/mail/send", 404, goneAnswer)
        on("POST /api/mail/send", 200, """{"ok":true,"sentFolder":"Sent"}""")
        vm.send()
        until("sent") { it.closed }
        val sends = sent("POST /api/mail/send")
        assertEquals(listOf(listOf(oldId), listOf(newId)), sends.map { it.named() })
        assertEquals(1, sends.map { it.getHeader("X-Idempotency-Key") }.distinct().size)
    }

    @Test
    fun `a scheduled send whose files are gone uploads them again, with the same client key`() {
        withFile()
        on("POST /api/mail/scheduled", 404, goneAnswer)
        on("POST /api/mail/scheduled", 201, """{"id":"66666666-6666-4666-8666-666666666666","sendAt":"2026-12-04T08:00:00Z","status":"scheduled"}""")
        vm.schedule(Instant.parse("2026-12-04T08:00:00Z"), ZoneId.of("Europe/Zurich"))
        val end = System.currentTimeMillis() + 5_000
        while (sent("POST /api/mail/scheduled").size < 2 && System.currentTimeMillis() < end) Thread.sleep(10)
        val bodies = sent("POST /api/mail/scheduled").map { json(it) }
        assertEquals(listOf(oldId, newId), bodies.map { b -> b["uploadedAttachments"]!!.jsonArray.single().jsonPrimitive.content })
        assertEquals(1, bodies.map { it["clientKey"]!!.jsonPrimitive.content }.distinct().size)
        assertTrue(vm.state.value.missing.isEmpty())
    }

    @Test
    fun `a file that cannot be read again is asked about, for a send as for a save, and nothing goes without it`() {
        withFile(readable = false)
        on("POST /api/mail/draft", 404, goneAnswer)
        on("POST /api/mail/send", 200, """{"ok":true,"sentFolder":"Sent"}""")
        // The save before the send finds it out: the send must not go on without the file.
        vm.send()
        until("asked") { it.dialog == ComposeDialog.SendWithoutFiles }
        assertEquals(SendPhase.Editing, vm.state.value.phase)
        assertEquals(listOf("plan.pdf"), vm.state.value.missing.map { it.name })
        assertEquals(ComposeError.UploadFailed("plan.pdf"), vm.state.value.error)
        assertTrue(sent("POST /api/mail/send").isEmpty())
        assertEquals(1, sent("POST /api/mail/draft").size)
        vm.dismissDialog()
        vm.saveAndClose()
        until("asked again") { it.dialog == ComposeDialog.SaveWithoutFiles }
        assertFalse(vm.state.value.closed)
    }

    @Test
    fun `leaving when the save itself finds the file gone asks before it closes`() {
        withFile(readable = false)
        on("POST /api/mail/draft", 404, goneAnswer)
        vm.saveAndClose()
        until("asked") { it.dialog == ComposeDialog.SaveWithoutFiles }
        assertFalse(vm.state.value.closed)
    }

    @Test
    fun `refused twice, the request is not made a third time and the file is asked about`() {
        withFile()
        on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts"}""")
        on("POST /api/mail/send", 404, goneAnswer)
        vm.send()
        until("asked") { it.dialog == ComposeDialog.SendWithoutFiles }
        assertEquals(2, sent("POST /api/mail/send").size)
        assertEquals(2, sent("POST /api/mail/attachments").size)
        assertEquals(listOf("plan.pdf"), vm.state.value.missing.map { it.name })
    }

    @Test
    fun `one file gone, the other unreadable but still on the server, the message goes whole`() {
        withFile(readable = false)
        val other = "77777777-7777-4777-8777-777777777777"
        reset("POST /api/mail/attachments")
        on("POST /api/mail/attachments", 201, uploadAnswer(other))
        on("POST /api/mail/attachments", 201, uploadAnswer(newId))
        vm.addFiles(listOf(PickedFile("b.pdf", "application/pdf", 5) { "%PDF-".byteInputStream() }))
        until("both up") { s -> s.attachments.size == 2 && !s.uploading }
        on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts"}""")
        on("POST /api/mail/send", 404, goneAnswer)
        on("POST /api/mail/send", 200, """{"ok":true,"sentFolder":"Sent"}""")
        vm.send()
        until("sent") { it.closed }
        assertEquals(listOf(listOf(oldId, other), listOf(oldId, newId)), sent("POST /api/mail/send").map { it.named() })
    }

    @Test
    fun `no network while the files go up again keeps them, and the next try sends them`() {
        withFile()
        on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts"}""")
        on("POST /api/mail/send", 404, goneAnswer)
        on("POST /api/mail/send", 404, goneAnswer)
        on("POST /api/mail/send", 200, """{"ok":true,"sentFolder":"Sent"}""")
        routes["POST /api/mail/attachments"] = ConcurrentLinkedQueue(listOf(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)))
        vm.send()
        until("cut") { it.phase == SendPhase.Editing && it.error == ComposeError.Network }
        assertTrue(vm.state.value.missing.isEmpty())
        reset("POST /api/mail/attachments")
        on("POST /api/mail/attachments", 201, uploadAnswer(newId))
        vm.send()
        until("sent") { it.closed }
        assertEquals(listOf(newId), sent("POST /api/mail/send").last().named())
    }

    @Test
    fun `a kept message uploads its file again from the phone when the server lost it`() {
        baseRoutes("""{"undoSend":false}""")
        on("POST /api/mail/attachments", 201, uploadAnswer(oldId))
        on("POST /api/mail/attachments", 201, uploadAnswer(newId))
        on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts"}""")
        val locals = phone()
        val first = composer(locals)
        first.start(ComposeMode.New, null)
        first.wait("ready") { !it.loading }
        first.onRecipientInput(RecipientField.To, "luc@exemple.ch ")
        first.onSubject("Plan")
        first.addFiles(listOf(PickedFile("plan.pdf", "application/pdf", 5, source = "content:plan") { "%PDF-".byteInputStream() }))
        first.wait("up") { s -> s.attachments.any { (it as ComposeAttachment.Upload).serverId == oldId } }
        first.end()
        val again = reopened()
        on("POST /api/mail/send", 404, goneAnswer)
        on("POST /api/mail/send", 200, """{"ok":true,"sentFolder":"Sent"}""")
        again.send()
        again.wait("sent") { it.closed }
        assertEquals(listOf(listOf(oldId), listOf(newId)), sent("POST /api/mail/send").map { it.named() })
    }

    @Test
    fun `leaving drops the phone's copy before the uploads it names, and does not wait for a mute server`() {
        baseRoutes()
        on("POST /api/mail/attachments", 201, uploadAnswer(oldId))
        on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts"}""")
        routes["DELETE /api/mail/attachments/$oldId"] = ConcurrentLinkedQueue(listOf(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE)))
        val locals = phone()
        val leaving = composer(locals)
        leaving.written("Avec un fichier", locals)
        leaving.addFiles(listOf(PickedFile("plan.pdf", "application/pdf", 5, source = "content:plan") { "%PDF-".byteInputStream() }))
        leaving.wait("up") { s -> s.attachments.any { (it as ComposeAttachment.Upload).serverId == oldId } }
        leaving.saveAndClose()
        leaving.wait("deleting") { sent("DELETE /api/mail/attachments/$oldId").isNotEmpty() }
        // Killed here, nothing would come back that names a file the server has no more.
        assertTrue(phone().waiting(emptySet()).isEmpty())
        leaving.wait("closed", step = 1_000) { it.closed }
    }

    // ---- One key, one message ----

    private val lostAnswer get() = MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)
    private val sentAnswer = """{"ok":true,"sentFolder":"Sent"}"""
    private fun sendKeys() = sent("POST /api/mail/send").map { it.getHeader("X-Idempotency-Key")!! }

    private fun ready(v: ComposeViewModel, first: MockResponse?) {
        baseRoutes("""{"undoSend":false}""")
        on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts"}""")
        if (first != null) routes["POST /api/mail/send"] = ConcurrentLinkedQueue(listOf(first))
        v.start(ComposeMode.New, null)
        v.wait("ready") { !it.loading }
        v.onRecipientInput(RecipientField.To, "luc@exemple.ch ")
        v.onRecipientInput(RecipientField.To, "lea@exemple.ch ")
        v.onSubject("Prix")
        v.onBody(TextFieldValue("100 francs", TextRange(10)))
    }

    /** Sent once, [first] came back, and the server is well again. */
    private fun afterFirst(v: ComposeViewModel, first: MockResponse) {
        ready(v, first)
        v.send()
        v.wait("first try over") { it.phase == SendPhase.Editing && it.error != null }
        v.dismissError()
        reset("POST /api/mail/send")
        on("POST /api/mail/send", 200, sentAnswer)
    }

    private fun refusal(status: Int, body: String) = MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(body)

    @Test
    fun `a lost answer, then the same message, keeps its key and asks nothing`() {
        afterFirst(vm, lostAnswer)
        vm.send()
        until("sent") { it.closed }
        assertEquals(1, sendKeys().distinct().size)
    }

    @Test
    fun `what does not change the message keeps its key and asks nothing`() {
        afterFirst(vm, lostAnswer)
        // Another order, letter case and a name; spaces.
        vm.removeRecipient(RecipientField.To, Recipient("luc@exemple.ch"))
        vm.pickSuggestion(RecipientField.To, Recipient("Luc@Exemple.CH", "Luc Favre"))
        vm.onSubject(" Prix ")
        vm.onBody(TextFieldValue("100  francs\n", TextRange(0)))
        vm.send()
        assertNull(vm.state.value.dialog)
        until("sent") { it.closed }
        assertEquals(1, sendKeys().distinct().size)
    }

    @Test
    fun `a lost answer, then a correction, asks, and goes under a key of its own or stays`() {
        afterFirst(vm, lostAnswer)
        vm.onBody(TextFieldValue("1000 francs", TextRange(11)))
        vm.send()
        assertEquals(ComposeDialog.SendChanged, vm.state.value.dialog)
        vm.dismissDialog()
        assertEquals("1000 francs", vm.state.value.body.text)
        assertEquals(1, sendKeys().distinct().size)
        vm.send()
        assertEquals(ComposeDialog.SendChanged, vm.state.value.dialog)
        vm.sendAnyway()
        until("sent") { it.closed }
        assertEquals(2, sendKeys().distinct().size)
        assertEquals("1000 francs", json(sent("POST /api/mail/send").last())["body"]!!.jsonPrimitive.content)
    }

    @Test
    fun `everything the reader receives counts as a change`() {
        val changes = listOf<(ComposeViewModel) -> Unit>(
            { it.onFrom(it.state.value.identities[1]) },
            { it.onRecipientInput(RecipientField.Bcc, "noe@exemple.org ") },
            { it.removeRecipient(RecipientField.To, Recipient("lea@exemple.ch")) },
            { it.onSubject("Prix final") },
            { it.toggleSignature() },
            { it.toggleHighPriority() },
            { it.toggleReadReceipt() },
        )
        for ((i, change) in changes.withIndex()) {
            routes.clear()
            val v = composer(NoLocalDrafts)
            afterFirst(v, lostAnswer)
            change(v)
            v.send()
            assertEquals(ComposeDialog.SendChanged, v.state.value.dialog, "change $i")
        }
    }

    @Test
    fun `a definite refusal, then a correction, goes under a new key without a question`() {
        afterFirst(vm, refusal(500, """{"error":"Message was rejected by the mail server."}"""))
        vm.onBody(TextFieldValue("1000 francs", TextRange(11)))
        vm.send()
        assertNull(vm.state.value.dialog)
        until("sent") { it.closed }
        assertEquals(2, sendKeys().distinct().size)
    }

    @Test
    fun `too many requests after a lost answer say nothing of the first one`() {
        afterFirst(vm, lostAnswer)
        reset("POST /api/mail/send")
        on("POST /api/mail/send", 429, """{"error":"Too many messages sent in a short time.","code":"rate_limited"}""")
        vm.send()
        until("limited") { it.phase == SendPhase.Editing && it.error == ComposeError.RateLimited }
        vm.onSubject("Prix final")
        vm.send()
        assertEquals(ComposeDialog.SendChanged, vm.state.value.dialog)
    }

    @Test
    fun `after a lost answer, a refusal while the message is prepared leaves the doubt and the key`() {
        for ((status, body) in listOf(
            400 to """{"error":"Invalid reply header"}""",
            404 to """{"error":"Forwarded message not found"}""",
            502 to """{"error":"Could not fetch attachment: plan.pdf"}""",
            502 to """{"error":"The sign-in of this account has expired.","code":"oauth_reauth"}""",
        )) {
            routes.clear()
            requests.clear()
            val v = composer(NoLocalDrafts)
            afterFirst(v, lostAnswer)
            reset("POST /api/mail/send")
            on("POST /api/mail/send", status, body)
            v.send()
            v.wait("refused") { it.phase == SendPhase.Editing && it.error != null }
            // The same once more: still the first key. Corrected: the first try may have gone.
            v.onSubject("Prix final")
            v.send()
            assertEquals(ComposeDialog.SendChanged, v.state.value.dialog, body)
            v.dismissDialog()
            v.onSubject("Prix")
            reset("POST /api/mail/send")
            on("POST /api/mail/send", 200, sentAnswer)
            v.send()
            v.wait("sent") { it.closed }
            assertEquals(1, sendKeys().distinct().size, body)
        }
    }

    @Test
    fun `not_sent and the mail server's refusal settle the first try too, and a first refusal needs no question`() {
        for (body in listOf("""{"error":"Something new","code":"not_sent"}""", """{"error":"Message was rejected by the mail server."}""")) {
            for (lost in listOf(true, false)) {
                routes.clear()
                requests.clear()
                val v = composer(NoLocalDrafts)
                afterFirst(v, if (lost) lostAnswer else refusal(500, body))
                if (lost) {
                    reset("POST /api/mail/send")
                    on("POST /api/mail/send", 500, body)
                    v.send()
                    v.wait("refused") { it.phase == SendPhase.Editing && it.error != null }
                    reset("POST /api/mail/send")
                    on("POST /api/mail/send", 200, sentAnswer)
                }
                v.onSubject("Prix final")
                v.send()
                assertNull(v.state.value.dialog, "$body, lost $lost")
                v.wait("sent") { it.closed }
                assertEquals(2, sendKeys().distinct().size)
            }
        }
    }

    @Test
    fun `files gone while a first try is in doubt leave the doubt, and the same message its key`() {
        withFile(readable = false)
        on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts"}""")
        routes["POST /api/mail/send"] = ConcurrentLinkedQueue(listOf(lostAnswer))
        vm.send()
        until("lost") { it.phase == SendPhase.Editing && it.error != null }
        reset("POST /api/mail/send")
        on("POST /api/mail/send", 404, goneAnswer)
        vm.send()
        until("asked for the file") { it.dialog == ComposeDialog.SendWithoutFiles }
        vm.withoutFiles()
        // Without its file it is another message, and the first one may have gone.
        assertEquals(ComposeDialog.SendChanged, vm.state.value.dialog)
    }

    @Test
    fun `a scheduled send the server has in an earlier version says so, not that it failed`() {
        val at = Instant.parse("2026-12-04T08:00:00Z")
        val zone = ZoneId.of("Europe/Zurich")
        ready(vm, null)
        on("POST /api/mail/scheduled", 409, """{"error":"An earlier version","code":"send_changed"}""")
        vm.schedule(at, zone)
        until("said") { it.dialog == ComposeDialog.ScheduleExists }
        assertNull(vm.state.value.error)
        assertEquals("100 francs", vm.state.value.body.text)
        vm.dismissDialog()
        vm.schedule(at, zone)
        assertEquals(ComposeDialog.ScheduleExists, vm.state.value.dialog)
        assertEquals(1, sent("POST /api/mail/scheduled").size)
        reset("POST /api/mail/scheduled")
        on("POST /api/mail/scheduled", 201, """{"id":"66666666-6666-4666-8666-666666666666","sendAt":"2026-12-04T08:00:00Z","status":"scheduled"}""")
        vm.sendAnyway()
        until("scheduled") { it.phase is SendPhase.Scheduled }
        assertEquals(2, sent("POST /api/mail/scheduled").map { json(it)["clientKey"]!!.jsonPrimitive.content }.distinct().size)
    }

    @Test
    fun `back from the scheduled mails, the server says whether the earlier version is still there`() {
        val at = Instant.parse("2026-12-04T08:00:00Z")
        val zone = ZoneId.of("Europe/Zurich")
        ready(vm, null)
        on("POST /api/mail/scheduled", 409, """{"error":"An earlier version","code":"send_changed"}""")
        vm.schedule(at, zone)
        until("said") { it.dialog == ComposeDialog.ScheduleExists }
        vm.seeScheduled()
        assertNull(vm.state.value.dialog)
        // Still there.
        vm.schedule(at, zone)
        until("asked again") { it.dialog == ComposeDialog.ScheduleExists }
        assertEquals(2, sent("POST /api/mail/scheduled").size)
        vm.seeScheduled()
        // Deleted there: its key is free.
        reset("POST /api/mail/scheduled")
        on("POST /api/mail/scheduled", 201, """{"id":"66666666-6666-4666-8666-666666666666","sendAt":"2026-12-04T08:00:00Z","status":"scheduled"}""")
        vm.schedule(at, zone)
        until("scheduled") { it.phase is SendPhase.Scheduled }
        assertEquals(1, sent("POST /api/mail/scheduled").map { json(it)["clientKey"]!!.jsonPrimitive.content }.distinct().size)
    }

    @Test
    fun `send_changed asks and keeps the text, check_sent asks for the same message too`() {
        for ((body, question) in listOf(
            """{"error":"This message changed.","code":"send_changed"}""" to ComposeDialog.SendChanged,
            """{"error":"This message may already have been sent.","code":"check_sent"}""" to ComposeDialog.SendAgain,
        )) {
            routes.clear()
            requests.clear()
            val v = composer(NoLocalDrafts)
            ready(v, refusal(409, body))
            v.send()
            v.wait("answered") { it.phase == SendPhase.Editing && (it.dialog != null || it.error != null) }
            if (question == ComposeDialog.SendAgain) {
                assertEquals(ComposeError.SendUnknown, v.state.value.error)
                assertNull(v.state.value.dialog)
                v.send()
            }
            assertEquals(question, v.state.value.dialog)
            assertEquals("100 francs", v.state.value.body.text)
            reset("POST /api/mail/send")
            on("POST /api/mail/send", 200, sentAnswer)
            v.sendAnyway()
            v.wait("sent") { it.closed }
            assertEquals(2, sendKeys().distinct().size)
        }
    }

    @Test
    fun `killed after a lost answer, the message taken back keeps its key, and a correction asks`() {
        for (corrected in listOf(false, true)) {
            routes.clear()
            requests.clear()
            val v = composer(phone())
            afterFirst(v, lostAnswer)
            v.end()
            drafts(41)
            val again = reopened()
            assertEquals(ComposeError.SendUnknown, again.state.value.error)
            if (corrected) again.onSubject("Prix final")
            // Killed once more after the change: still known.
            val last = if (corrected) { again.end(); reopened() } else again
            last.send()
            if (corrected) {
                assertEquals(ComposeDialog.SendChanged, last.state.value.dialog)
                last.sendAnyway()
            }
            last.wait("sent") { it.closed }
            assertEquals(if (corrected) 2 else 1, sendKeys().distinct().size)
        }
    }

    @Test
    fun `a file uploaded again after a lost answer is the same file, another one is a change`() {
        for (same in listOf(true, false)) {
            routes.clear()
            requests.clear()
            val v = composer(NoLocalDrafts)
            baseRoutes("""{"undoSend":false}""")
            on("POST /api/mail/attachments", 201, uploadAnswer(oldId))
            on("POST /api/mail/attachments", 201, uploadAnswer(newId))
            on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts"}""")
            routes["POST /api/mail/send"] = ConcurrentLinkedQueue(listOf(lostAnswer))
            v.start(ComposeMode.New, null)
            v.wait("ready") { !it.loading }
            v.onRecipientInput(RecipientField.To, "luc@exemple.ch ")
            v.onSubject("Plan")
            fun pick(bytes: String) = v.addFiles(listOf(PickedFile("plan.pdf", "application/pdf", 5) { bytes.byteInputStream() }))
            pick("%PDF-")
            v.wait("up") { s -> s.attachments.any { (it as ComposeAttachment.Upload).serverId == oldId } }
            v.send()
            v.wait("lost") { it.phase == SendPhase.Editing && it.error != null }
            v.removeAttachment(v.state.value.attachments.single().key)
            pick(if (same) "%PDF-" else "%PDF2")
            v.wait("up again") { s -> s.attachments.any { (it as ComposeAttachment.Upload).serverId == newId } }
            reset("POST /api/mail/send")
            on("POST /api/mail/send", 200, sentAnswer)
            v.send()
            if (same) {
                v.wait("sent") { it.closed }
                assertEquals(1, sendKeys().distinct().size)
            } else {
                assertEquals(ComposeDialog.SendChanged, v.state.value.dialog)
            }
        }
    }

    @Test
    fun `a quote read again in another form is no change`() {
        val id = "11111111-1111-4111-8111-111111111111"
        fun reply(picture: String) {
            baseRoutes("""{"undoSend":false}""")
            on("GET /api/mail/messages/$id", 200, MESSAGE)
            on("GET /api/mail/messages/$id/body", 200, BODY)
            on("GET /api/mail/messages/$id/reply-draft", 200, """{"draft":null}""")
            on("GET /api/mail/messages/$id/quote", 200, """{"html":"<p>${"x".repeat(500_001)}<img src='$picture'></p>","inline":[]}""")
            on("POST /api/mail/draft", 500, """{"error":"x"}""")
        }
        reply("data:image/png;base64,AAAA")
        routes["POST /api/mail/send"] = ConcurrentLinkedQueue(listOf(lostAnswer))
        val v = composer(phone())
        v.start(ComposeMode.Reply, id)
        v.wait("ready") { !it.loading }
        v.onBody(TextFieldValue("Oui", TextRange(3)))
        v.send()
        v.wait("lost") { it.phase == SendPhase.Editing && it.error != null }
        v.end()
        routes.clear()
        // Too large to be kept, the quote is read again: its picture has another address.
        reply("cid:logo")
        on("POST /api/mail/send", 200, sentAnswer)
        val again = reopened()
        assertTrue(again.state.value.quote!!.html.contains("cid:logo"))
        again.send()
        assertNull(again.state.value.dialog)
        again.wait("sent") { it.closed }
        assertEquals(1, sendKeys().distinct().size)
    }

    @Test
    fun `a scheduled send follows the same rule, its time included`() {
        val at = Instant.parse("2026-12-04T08:00:00Z")
        val zone = ZoneId.of("Europe/Zurich")
        fun keys() = sent("POST /api/mail/scheduled").map { json(it)["clientKey"]!!.jsonPrimitive.content }
        ready(vm, null)
        routes["POST /api/mail/scheduled"] = ConcurrentLinkedQueue(listOf(lostAnswer))
        vm.schedule(at, zone)
        until("lost") { it.phase == SendPhase.Editing && it.error != null }
        reset("POST /api/mail/scheduled")
        on("POST /api/mail/scheduled", 503, """{"error":"Sending mail is turned off","code":"smtp_disabled"}""")
        // The same once more: the same key.
        vm.schedule(at, zone)
        until("off") { it.phase == SendPhase.Editing && it.error == ComposeError.ScheduleFailed }
        reset("POST /api/mail/scheduled")
        on("POST /api/mail/scheduled", 201, """{"id":"66666666-6666-4666-8666-666666666666","sendAt":"2026-12-04T09:00:00Z","status":"scheduled"}""")
        // Another time would be answered with the first one.
        vm.schedule(at.plusSeconds(3_600), zone)
        assertEquals(ComposeDialog.ScheduleChanged, vm.state.value.dialog)
        // Sent now instead: the scheduled one may be there all the same.
        vm.dismissDialog()
        vm.send()
        assertEquals(ComposeDialog.SendChanged, vm.state.value.dialog)
        vm.dismissDialog()
        vm.schedule(at.plusSeconds(3_600), zone)
        vm.sendAnyway()
        until("scheduled") { it.phase is SendPhase.Scheduled }
        // One key for the first and its retry, another for the other time.
        val used = keys()
        assertEquals(2, used.distinct().size)
        assertEquals(1, used.dropLast(1).distinct().size)
    }

    @Test
    fun `a send that may have gone, opened again, keeps its key as it is and asks once touched`() {
        val key = "99999999-9999-4999-8999-999999999999"
        val draftId = "33333333-3333-4333-8333-333333333333"
        for (touched in listOf(false, true)) {
            routes.clear()
            requests.clear()
            baseRoutes("""{"undoSend":false}""")
            val row = MESSAGE.replace("11111111-1111-4111-8111-111111111111", draftId).replace("\"uid\":\"7\"", "\"uid\":\"41\"").replace("INBOX", "Drafts")
                .replace("\"has_attachments\":true", "\"has_attachments\":false")
            on("GET /api/mail/messages", 200, """{"messages":[${row.trimEnd().dropLast(1)},"is_bulk":false,"reaction_emoji":null,"has_contact_photo":false}],"total":1,"nextCursor":null}""")
            on("GET /api/mail/messages/$draftId", 200, row)
            on("GET /api/mail/messages/$draftId/body", 200, BODY.replace(Regex("\"attachments\":\\[.*\\]"), "\"attachments\":[]"))
            on("POST /api/mail/draft", 200, """{"uid":42,"folder":"Drafts"}""")
            on("POST /api/mail/send", 200, sentAnswer)
            val v = composer(NoLocalDrafts)
            v.start(ComposeMode.New, null, draft = DraftRef(41, "Drafts", "a1"), options = ReopenOptions(sendKey = key))
            v.wait("opened") { !it.loading }
            if (touched) v.onSubject("Corrigé")
            v.send()
            if (touched) {
                assertEquals(ComposeDialog.SendChanged, v.state.value.dialog)
                v.sendAnyway()
            }
            v.wait("sent") { it.closed }
            assertEquals(!touched, sendKeys().single() == key)
        }
    }

    @Test
    fun `sending switched off, a dead server, and leaving with a draft`() {
        baseRoutes()
        on("POST /api/mail/send", 503, """{"error":"Sending mail is turned off on this server (SMTP_DISABLED).","code":"smtp_disabled"}""")
        on("POST /api/mail/draft", 200, """{"uid":9,"folder":"Drafts"}""")
        on("DELETE /api/mail/draft/9", 200, """{"ok":true}""")
        vm.start(ComposeMode.New, null)
        until("accounts") { !it.loading }
        vm.onRecipientInput(RecipientField.To, "luc@exemple.ch,")
        vm.send()
        assertEquals(ComposeDialog.NoSubject, vm.state.value.dialog)
        vm.confirmSend()
        until("refused") { it.error != null }
        assertEquals(ComposeError.SmtpDisabled, vm.state.value.error)
        assertEquals(SendPhase.Editing, vm.state.value.phase)

        vm.cancel()
        assertEquals(ComposeDialog.Discard, vm.state.value.dialog)
        vm.saveAndClose()
        until("saved and closed") { it.closed }
        assertEquals(DraftRef(9, "Drafts", "a1"), vm.state.value.draft)
    }

    @Test
    fun `discarding deletes the draft`() {
        baseRoutes()
        on("POST /api/mail/draft", 200, """{"uid":9,"folder":"Drafts"}""")
        on("DELETE /api/mail/draft/9", 200, """{"ok":true}""")
        vm.start(ComposeMode.New, null)
        until("accounts") { !it.loading }
        vm.onSubject("Brouillon")
        advance(3_000)
        until("saved") { it.draft != null }
        vm.cancel()
        vm.discard()
        until("closed") { it.closed }
        val delete = sent("DELETE /api/mail/draft/9").single().requestUrl!!
        assertEquals("a1", delete.queryParameter("accountId"))
        assertEquals("Drafts", delete.queryParameter("folder"))
    }

    @Test
    fun `an encrypted draft is said so, never deleted nor asked again`() {
        baseRoutes()
        on("POST /api/mail/draft", 200, """{"uid":9,"folder":"Drafts"}""")
        on("DELETE /api/mail/draft/9", 409, """{"error":"This draft is encrypted","code":"draft_encrypted"}""")
        vm.start(ComposeMode.New, null)
        until("accounts") { !it.loading }
        vm.onSubject("Brouillon")
        advance(3_000)
        until("saved") { it.draft != null }
        vm.cancel()
        vm.discard()
        until("said") { it.error != null }
        assertEquals(ComposeError.DraftEncrypted, vm.state.value.error)
        // Not closed, and the copy is no longer named: a second discard asks nothing.
        assertNull(vm.state.value.draft)
        assertFalse(vm.state.value.closed)
        assertEquals(1, sent("DELETE /api/mail/draft/9").size)
    }

    @Test
    fun `a save refused as encrypted is said once and the draft is not named again`() {
        baseRoutes()
        on("POST /api/mail/draft", 200, """{"uid":9,"folder":"Drafts"}""")
        vm.start(ComposeMode.New, null)
        until("accounts") { !it.loading }
        vm.onSubject("Un")
        advance(3_000)
        until("saved") { it.draft != null }
        reset("POST /api/mail/draft")
        on("POST /api/mail/draft", 409, """{"error":"This draft is encrypted","code":"draft_encrypted"}""")
        vm.onSubject("Deux")
        advance(3_000)
        until("refused") { it.error == ComposeError.DraftEncrypted }
        assertNull(vm.state.value.draft)
    }

    @Test
    fun `a message that cannot be loaded can be retried`() {
        baseRoutes()
        on("GET /api/mail/messages/11111111-1111-4111-8111-111111111111", 404, """{"error":"Message not found"}""")
        vm.start(ComposeMode.Reply, "11111111-1111-4111-8111-111111111111")
        until("error") { !it.loading }
        assertEquals(ComposeError.LoadFailed, vm.state.value.loadError)
        reset("GET /api/mail/messages/11111111-1111-4111-8111-111111111111")
        on("GET /api/mail/messages/11111111-1111-4111-8111-111111111111", 200, MESSAGE)
        vm.retry()
        until("loaded") { !it.loading && it.loadError == null }
        // The body failed (404): the snippet is quoted instead.
        assertTrue(vm.state.value.quote!!.text.endsWith("> Bonjour"))
    }

    @Test
    fun `one idempotency key per message, the same on a retry`() {
        baseRoutes(prefs = """{"undoSend":false}""")
        on("POST /api/mail/send", 500, """{"error":"Could not connect to the mail server."}""")
        vm.start(ComposeMode.New, null)
        until("accounts") { !it.loading }
        vm.onRecipientInput(RecipientField.To, "luc@exemple.ch,")
        vm.onSubject("Jeudi")
        vm.send()
        until("failed") { it.error != null && it.phase == SendPhase.Editing }
        reset("POST /api/mail/send")
        on("POST /api/mail/send", 200, """{"ok":true,"sentFolder":"Sent"}""")
        vm.send()
        until("sent") { it.closed }
        val keys = sent("POST /api/mail/send").map { it.getHeader("X-Idempotency-Key") }
        assertEquals(2, keys.size)
        assertTrue(Regex("^[0-9a-f-]{36}$").matches(keys[0]!!), keys[0])
        assertEquals(keys[0], keys[1])
    }

    @Test
    fun `a reply reopens its saved draft as it was, files and options included`() {
        baseRoutes(prefs = """{"undoSend":false}""")
        on("GET /api/mail/messages/11111111-1111-4111-8111-111111111111", 200, MESSAGE)
        on("GET /api/mail/messages/11111111-1111-4111-8111-111111111111/body", 200, BODY)
        on(
            "GET /api/mail/messages/11111111-1111-4111-8111-111111111111/reply-draft",
            200,
            """{"draft":{"id":"44444444-4444-4444-8444-444444444444","account_id":"a1","folder":"Drafts","uid":17,
            "uid_validity":3,"message_id":"<d@exemple.ch>","subject":"Re: Réunion de jeudi","from_email":"support@exemple.ch",
            "to_addresses":[{"name":"Camille Rochat","email":"camille@exemple.ch"}],"cc_addresses":[],
            "bcc_addresses":[{"name":"","email":"archives@exemple.ch"}],"in_reply_to":"<m2@exemple.ch>",
            "thread_references":"<m1@exemple.ch> <m2@exemple.ch>","thread_id":null,"has_attachments":true,"attachments_complete":true},
            "body":{"html":null,"text":"Oui, à jeudi.\n\n-- \nNoé\n\nLe 1 décembre, Camille a écrit :\n> On se voit jeudi ?",
            "attachments":[{"part":"2","filename":"plan.pdf","type":"application/pdf","size":8,"encoding":"base64"}],"priority":"high","readReceipt":true}}""",
        )
        on("GET /api/mail/messages/44444444-4444-4444-8444-444444444444/attachments/2", 200, "%PDF-")
        on(
            "POST /api/mail/attachments",
            201,
            """{"id":"55555555-5555-4555-8555-555555555555","filename":"plan.pdf","contentType":"application/pdf","size":5,"expiresAt":"2026-12-05T10:00:00Z"}""",
        )
        on("POST /api/mail/draft", 200, """{"uid":18,"folder":"Drafts"}""")
        on("POST /api/mail/send", 200, """{"ok":true,"sentFolder":"Sent"}""")
        vm.start(ComposeMode.Reply, "11111111-1111-4111-8111-111111111111")
        until("draft") { !it.loading }
        val s = vm.state.value
        assertEquals("open=true", sent("GET /api/mail/messages/11111111-1111-4111-8111-111111111111/reply-draft").single().requestUrl!!.query)
        assertEquals(listOf(Recipient("camille@exemple.ch", "Camille Rochat")), s.to)
        assertEquals(listOf("archives@exemple.ch"), s.bcc.map { it.email })
        assertTrue(s.body.text.startsWith("Oui, à jeudi."))
        assertEquals(DraftRef(17, "Drafts", "a1"), s.draft)
        assertEquals("support@exemple.ch", s.from?.email)
        assertTrue(s.highPriority)
        assertTrue(s.readReceipt)
        // The text holds the signature: none is shown or added.
        assertNull(s.signature)

        // The draft's file is read from the server and uploaded again as the composer's own.
        until("file") { st -> st.attachments.any { (it as ComposeAttachment.Upload).serverId != null } }
        assertEquals("%PDF-", sent("POST /api/mail/attachments").single().body.readUtf8())
        // The autosave starts once the upload is done, on the test thread's virtual clock.
        val end = System.currentTimeMillis() + 5_000
        while (vm.state.value.draft?.uid != 18L) {
            check(System.currentTimeMillis() < end) { "timed out waiting for the save: ${vm.state.value}" }
            advance(3_000)
            Thread.sleep(10)
        }
        val save = json(sent("POST /api/mail/draft").single())
        assertEquals("17", save["existingUid"]!!.jsonPrimitive.content)
        assertEquals("high", save["priority"]!!.jsonPrimitive.content)
        assertEquals(true, save["readReceipt"]!!.jsonPrimitive.content.toBoolean())
        assertEquals("", save["editedSignature"]!!.jsonPrimitive.content)
        assertNull(save["quotedBody"])

        vm.send()
        until("sent") { it.closed }
        val body = json(sent("POST /api/mail/send").single())
        assertEquals("<m2@exemple.ch>", body["inReplyTo"]!!.jsonPrimitive.content)
        assertEquals("<m1@exemple.ch> <m2@exemple.ch>", body["references"]!!.jsonPrimitive.content)
        assertEquals("", body["editedSignature"]!!.jsonPrimitive.content)
        assertEquals("high", body["priority"]!!.jsonPrimitive.content)
        assertEquals("18", body["draft"]!!.jsonObject["uid"]!!.jsonPrimitive.content)
    }

    @Test
    fun `a reply opened with the assistant's text starts with it in the body`() {
        baseRoutes()
        on("GET /api/mail/messages/11111111-1111-4111-8111-111111111111", 200, MESSAGE)
        on("GET /api/mail/messages/11111111-1111-4111-8111-111111111111/body", 200, BODY)
        on("GET /api/mail/messages/11111111-1111-4111-8111-111111111111/reply-draft", 200, """{"draft":null}""")
        vm.start(ComposeMode.Reply, "11111111-1111-4111-8111-111111111111", "Bonjour Camille,\nJeudi me convient.")
        until("message") { !it.loading }
        val s = vm.state.value
        assertEquals("Bonjour Camille,\nJeudi me convient.", s.body.text)
        assertEquals("Re: Réunion de jeudi", s.subject)
        assertEquals(listOf("camille@exemple.ch"), s.to.map { it.email })
    }

    @Test
    fun `a saved reply draft keeps what was typed and gets the assistant's text under it`() {
        baseRoutes()
        on("GET /api/mail/messages/11111111-1111-4111-8111-111111111111", 200, MESSAGE)
        on("GET /api/mail/messages/11111111-1111-4111-8111-111111111111/body", 200, BODY)
        on(
            "GET /api/mail/messages/11111111-1111-4111-8111-111111111111/reply-draft",
            200,
            """{"draft":{"id":"44444444-4444-4444-8444-444444444444","account_id":"a1","folder":"Drafts","uid":17,
            "uid_validity":3,"message_id":"<d@exemple.ch>","subject":"Re: Réunion de jeudi","from_email":"support@exemple.ch",
            "to_addresses":[{"name":"Camille Rochat","email":"camille@exemple.ch"}],"cc_addresses":[],"bcc_addresses":[],
            "in_reply_to":"<m2@exemple.ch>","thread_references":"<m2@exemple.ch>","thread_id":null,"has_attachments":false,
            "attachments_complete":true},"body":{"html":null,"text":"Déjà écrit.\n","attachments":[]}}""",
        )
        vm.start(ComposeMode.Reply, "11111111-1111-4111-8111-111111111111", "Texte de l'assistant")
        until("draft") { !it.loading }
        assertEquals("Déjà écrit.\n\nTexte de l'assistant", vm.state.value.body.text)
    }

    private val aiSettings = """{"enabled":true,"source":"personal","instance":null,"provider":"mistral","model":null,"baseUrl":null,"hasKey":true,"translateTo":"fr",
        "providers":[{"id":"mistral","label":"Mistral","local":false,"needsKey":true,"needsBaseUrl":false,"defaultModel":"mistral-small"}]}"""

    @Test
    fun `Corriger runs on the text, and the answer replaces it only when asked`() {
        baseRoutes()
        on("GET /api/ai/settings", 200, aiSettings)
        on("POST /api/ai/run", 200, """{"action":"fix","text":"Bonjour Camille, c'est noté."}""")
        vm.start(ComposeMode.New, null)
        until("ai ready") { !it.loading && it.aiReady }
        vm.onBody(TextFieldValue("bonjour camille cest note", TextRange(25)))
        vm.openAi()
        vm.runAi(DraftAction.Fix)
        until("answer") { it.ai?.answer != null }
        assertEquals("Bonjour Camille, c'est noté.", vm.state.value.ai!!.answer)
        // Nothing changes in the message until "Remplacer mon texte".
        assertEquals("bonjour camille cest note", vm.state.value.body.text)
        val run = json(sent("POST /api/ai/run").single())
        assertEquals("fix", run["action"]!!.jsonPrimitive.content)
        assertEquals("bonjour camille cest note", run["text"]!!.jsonPrimitive.content)
        assertNull(run["messageId"])

        vm.applyAi()
        assertNull(vm.state.value.ai)
        assertEquals("Bonjour Camille, c'est noté.", vm.state.value.body.text)
    }

    @Test
    fun `Reformuler and Raccourcir send their actions, and nothing runs on an empty text`() {
        baseRoutes()
        on("GET /api/ai/settings", 200, aiSettings)
        on("POST /api/ai/run", 200, """{"action":"improve","text":"Mieux."}""")
        vm.start(ComposeMode.New, null)
        until("ai ready") { !it.loading && it.aiReady }
        vm.openAi()
        vm.runAi(DraftAction.Improve)
        assertNull(vm.state.value.ai!!.action)
        assertTrue(sent("POST /api/ai/run").isEmpty())

        vm.onBody(TextFieldValue("Un texte un peu long.", TextRange(0)))
        vm.runAi(DraftAction.Improve)
        until("improved") { it.ai?.answer == "Mieux." }
        vm.runAi(DraftAction.Shorten)
        until("shortened") { sent("POST /api/ai/run").size == 2 && it.ai?.running == false }
        assertEquals(listOf("improve", "shorten"), sent("POST /api/ai/run").map { json(it)["action"]!!.jsonPrimitive.content })
    }

    @Test
    fun `an assistant error is shown, and no answer is offered`() {
        baseRoutes()
        on("GET /api/ai/settings", 200, aiSettings)
        on("POST /api/ai/run", 429, """{"error":"quota","code":"ai_quota","retryAfter":30}""")
        vm.start(ComposeMode.New, null)
        until("ai ready") { !it.loading && it.aiReady }
        vm.onBody(TextFieldValue("Texte", TextRange(5)))
        vm.openAi()
        vm.runAi(DraftAction.Shorten)
        until("failure") { it.ai?.failure != null }
        assertEquals(AiFailure.Quota, vm.state.value.ai!!.failure)
        assertNull(vm.state.value.ai!!.answer)
        vm.applyAi()
        assertEquals("Texte", vm.state.value.body.text)
    }

    // ---- The copy the phone keeps -------------------------------------------------------------------------

    private val keptDir = Files.createTempDirectory("kept").toFile()
    private val picked = object : PickedSources {
        override fun open(source: String) = if (source == "content:plan") "%PDF-".byteInputStream() else throw java.io.FileNotFoundException(source)
        override fun release(sources: Collection<String>) = Unit
        override fun releaseAll() = Unit
    }

    /** What a new process finds: nothing in memory, the files of the phone. */
    private fun phone() = FileLocalDraftStore(keptDir, picked)

    private fun composer(locals: LocalDraftStore, handle: SavedStateHandle = SavedStateHandle(), watcher: SendWatcher? = null) = ComposeViewModel(
        ComposeRepository(mock.api(), mock.api(), mock.api(), mock.api(), mock.api(), mock.api(), client),
        HttpAttachmentUploader(client),
        ComposeTimings(autosaveMs = 3_000, suggestMs = 200, pollMs = 2_000, pollForMs = 10_000, now = { LocalTime.of(10, 42) }),
        this.kept, shares, watcher, locals, handle,
    )

    /** [most]: how far the clock of the app may go; the disk and the network are then waited for with the clock stopped. */
    private fun ComposeViewModel.wait(what: String, step: Long = 0, most: Long = Long.MAX_VALUE, condition: (ComposeUiState) -> Boolean) {
        val end = System.currentTimeMillis() + 8_000
        var gone = 0L
        while (!condition(state.value)) {
            check(System.currentTimeMillis() < end) { "timed out waiting for $what: ${state.value}" }
            if (step > 0 && gone + step <= most) {
                advance(step)
                gone += step
            }
            Thread.sleep(10)
        }
    }

    /** Started, with a new message written and kept on the phone. */
    private fun ComposeViewModel.written(text: String, locals: LocalDraftStore) {
        start(ComposeMode.New, null)
        wait("ready") { !it.loading }
        onRecipientInput(RecipientField.To, "luc@exemple.ch ")
        onRecipientInput(RecipientField.Cc, "lea@exem")
        onSubject("Devis")
        toggleReadReceipt()
        onBody(TextFieldValue(text, TextRange(text.length)))
        wait("kept", step = 100, most = BEFORE_AUTOSAVE) { keptText() == text }
        assertTrue(locals.waiting(emptySet()).isEmpty())
    }

    /** Its process is over: it neither saves nor writes any more. */
    private fun ComposeViewModel.end() = ViewModelStore().also { it.put("vm", this) }.clear()

    /**
     * Read only, unlike [LocalDraftStore.waiting]: that one deletes a copy it cannot read, and from a second store it
     * would take away the file the app is in the middle of writing (the app has one store, whose lock prevents it).
     */
    private fun keptText() = keptDir.list().orEmpty().filter { it.endsWith(".json") }
        .mapNotNull { phone().read(it.removeSuffix(".json")) }.maxByOrNull { it.at }?.body

    /** The next start of the app, with the message it finds. */
    private fun reopened(locals: LocalDraftStore = phone(), watcher: SendWatcher? = null) = composer(locals, watcher = watcher).also {
        it.start(ComposeMode.New, null, localId = locals.waiting(emptySet()).first())
        it.wait("taken back") { s -> !s.loading || s.closed }
    }

    private fun offline() {
        routes.clear()
        for (r in listOf("GET /api/accounts", "GET /api/auth/preferences", "POST /api/mail/draft", "POST /api/mail/send", "GET /api/mail/messages")) {
            routes[r] = ConcurrentLinkedQueue(listOf(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AT_START)))
        }
    }

    private fun drafts(vararg uids: Int) {
        reset("GET /api/mail/messages")
        val rows = uids.joinToString(",") {
            MESSAGE.replace("\"uid\":\"7\"", "\"uid\":\"$it\"").replace("INBOX", "Drafts").trimEnd().dropLast(1) + ""","is_bulk":false,"reaction_emoji":null,"has_contact_photo":false}"""
        }
        on("GET /api/mail/messages", 200, """{"messages":[$rows],"total":${uids.size},"nextCursor":null}""")
    }

    @Test
    fun `killed in the middle of typing, without a network, the whole message comes back`() {
        baseRoutes()
        val before = phone()
        composer(before).written("Bonjour Luc, voici", before)
        offline()
        val s = reopened().state.value
        assertEquals("Bonjour Luc, voici", s.body.text)
        assertEquals("Devis", s.subject)
        assertEquals(listOf("luc@exemple.ch"), s.to.map { it.email })
        assertEquals("lea@exem", s.input(RecipientField.Cc))
        assertTrue(s.readReceipt)
        assertEquals("noe@exemple.ch", s.from?.email)
        assertTrue(s.editable)
        assertNull(s.error)
    }

    /** The server has the draft [uid] « Devis » with [text], stored now. */
    private fun stored(uid: Int, text: String) {
        reset("GET /api/mail/messages")
        val row = MESSAGE.replace("\"uid\":\"7\"", "\"uid\":\"$uid\"").replace("INBOX", "Drafts").replace("Réunion de jeudi", "Devis").replace("2026-12-01T13:05:00Z", Instant.now().toString())
            .trimEnd().dropLast(1) + ""","is_bulk":false,"reaction_emoji":null,"has_contact_photo":false}"""
        on("GET /api/mail/messages", 200, """{"messages":[$row],"total":1,"nextCursor":null}""")
        reset("GET /api/mail/messages/11111111-1111-4111-8111-111111111111/body")
        on("GET /api/mail/messages/11111111-1111-4111-8111-111111111111/body", 200, BODY.replace("Bonjour,\\nOn se voit jeudi ?", text))
    }

    private fun draftsFolder() = on(
        "GET /api/accounts/a1/folders", 200,
        """[{"id":"f1","account_id":"a1","path":"Drafts","name":"Drafts","delimiter":"/","special_use":"\\Drafts","no_select":false,
        "total_count":1,"unread_count":0,"cached_total_count":1,"cached_unread_count":0,"counts_known":true,"counts_stale":false}]""",
    )

    /** The server reads the whole save, acts, and the connection drops before its answer. */
    private fun savesWithoutAnswer() {
        routes["POST /api/mail/draft"] = ConcurrentLinkedQueue(listOf(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)))
    }

    @Test
    fun `a draft nobody answered for is saved once more by itself, one refused is not`() {
        baseRoutes()
        draftsFolder()
        savesWithoutAnswer()
        val locals = phone()
        val vm = composer(locals)
        vm.written("Un", locals)
        vm.wait("not saved", step = 1_000) { it.draftStatus == DraftStatus.Failed }
        stored(41, "Un")
        reset("POST /api/mail/draft")
        on("POST /api/mail/draft", 200, """{"uid":42,"folder":"Drafts"}""")
        vm.wait("saved without another letter", step = 1_000) { it.draftStatus is DraftStatus.Saved }

        reset("POST /api/mail/draft")
        on("POST /api/mail/draft", 400, """{"error":"No"}""")
        vm.onSubject("Deux")
        vm.wait("refused", step = 1_000) { it.draftStatus == DraftStatus.Failed }
        val asked = sent("POST /api/mail/draft").size
        advance(20_000)
        Thread.sleep(200)
        assertEquals(asked, sent("POST /api/mail/draft").size)
    }

    @Test
    fun `a save whose answer is lost is written once, and the next one replaces the draft it left`() {
        baseRoutes()
        draftsFolder()
        for (killed in listOf(false, true)) {
            savesWithoutAnswer()
            val locals = phone()
            var vm = composer(locals)
            vm.written("Un", locals)
            val before = sent("POST /api/mail/draft").size
            vm.wait("not saved", step = 1_000) { it.draftStatus == DraftStatus.Failed }
            assertEquals(before + 1, sent("POST /api/mail/draft").size)
            stored(41, "Un")
            reset("POST /api/mail/draft")
            on("POST /api/mail/draft", 200, """{"uid":42,"folder":"Drafts"}""")
            if (killed) {
                vm.end()
                vm = reopened()
                assertEquals(41L, vm.state.value.draft?.uid)
                assertNull(vm.state.value.error)
            }
            vm.onBody(TextFieldValue("Un deux", TextRange(7)))
            vm.wait("saved", step = 1_000) { it.draft?.uid == 42L }
            assertEquals("41", json(sent("POST /api/mail/draft").last())["existingUid"]!!.jsonPrimitive.content)
            locals.clear()
            vm.end()
            reset("GET /api/mail/messages")
        }
    }

    @Test
    fun `another draft is not taken for the one that had no answer`() {
        baseRoutes()
        draftsFolder()
        savesWithoutAnswer()
        val locals = phone()
        val vm = composer(locals)
        vm.written("Un", locals)
        vm.wait("not saved", step = 1_000) { it.draftStatus == DraftStatus.Failed }
        stored(41, "Tout autre chose")
        reset("POST /api/mail/draft")
        on("POST /api/mail/draft", 200, """{"uid":42,"folder":"Drafts"}""")
        vm.onBody(TextFieldValue("Un deux", TextRange(7)))
        val end = System.currentTimeMillis() + 15_000
        // Looked for as long as a slow mail server may still be storing it.
        while (vm.state.value.draft?.uid != 42L) { check(System.currentTimeMillis() < end) { "not saved" }; advance(1_000); Thread.sleep(20) }
        assertNull(json(sent("POST /api/mail/draft").last())["existingUid"])
    }

    @Test
    fun `a message that goes after a save without an answer takes the draft it left with it`() {
        baseRoutes("""{"undoSend":false}""")
        draftsFolder()
        savesWithoutAnswer()
        on("POST /api/mail/send", 200, """{"ok":true,"sentFolder":"Sent"}""")
        val locals = phone()
        val vm = composer(locals)
        vm.written("Un", locals)
        vm.onRecipientInput(RecipientField.Cc, "")
        stored(41, "Un")
        vm.send()
        vm.wait("sent") { it.closed }
        assertEquals("41", json(sent("POST /api/mail/send").single())["draft"]!!.jsonObject["uid"]!!.jsonPrimitive.content)
        assertEquals(1, sent("POST /api/mail/draft").size)
    }

    @Test
    fun `the system bringing the screen back brings the message back, and going to the background writes it at once`() {
        baseRoutes()
        val handle = SavedStateHandle()
        val vm = composer(phone(), handle)
        vm.start(ComposeMode.New, null)
        vm.wait("ready") { !it.loading }
        vm.onBody(TextFieldValue("Sans attendre", TextRange(13)))
        vm.keepNow()
        val again = composer(phone(), handle)
        again.start(ComposeMode.New, null)
        again.wait("back") { !it.loading }
        assertEquals("Sans attendre", again.state.value.body.text)
    }

    @Test
    fun `a message sent, scheduled or thrown away leaves no copy, even to a screen brought back`() {
        baseRoutes("""{"undoSend":false}""")
        on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts"}""")
        on("DELETE /api/mail/draft/41", 200, """{"ok":true}""")
        on("POST /api/mail/send", 200, """{"ok":true,"sentFolder":"Sent"}""")
        for (end in listOf<(ComposeViewModel) -> Unit>({ it.send() }, { it.discard() })) {
            val handle = SavedStateHandle()
            val locals = phone()
            val vm = composer(locals, handle)
            vm.written("Fini", locals)
            vm.onRecipientInput(RecipientField.Cc, "")
            end(vm)
            vm.wait("closed") { it.closed }
            // A write that was on its way changes nothing.
            advance(2_000)
            vm.keepNow()
            assertTrue(phone().waiting(emptySet()).isEmpty())
            val again = composer(phone(), handle)
            again.start(ComposeMode.New, null)
            again.wait("closed at once") { it.closed }
        }
    }

    @Test
    fun `sent just before the kill, the message does not come back`() {
        baseRoutes("""{"undoSend":false}""")
        on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts"}""")
        routes["POST /api/mail/send"] = ConcurrentLinkedQueue(listOf(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE)))
        val locals = phone()
        val vm = composer(locals)
        vm.written("Parti", locals)
        vm.onRecipientInput(RecipientField.Cc, "")
        vm.send()
        vm.wait("on its way") { sent("POST /api/mail/send").isNotEmpty() }
        // Killed there. The server delivered it, and deleted its draft with it.
        drafts()
        assertTrue(reopened().state.value.closed)
        assertTrue(phone().waiting(emptySet()).isEmpty())
    }

    @Test
    fun `sent just before the kill, the next opening says that it went`() {
        baseRoutes("""{"undoSend":false}""")
        on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts"}""")
        on("GET /api/accounts/a1/folders", 200, """[{"id":"f1","account_id":"a1","path":"Envoyes","name":"Envoyes","delimiter":"/","special_use":"\\Sent","no_select":false,
            "total_count":1,"unread_count":0,"cached_total_count":1,"cached_unread_count":0,"counts_known":true,"counts_stale":false}]""")
        routes["POST /api/mail/send"] = ConcurrentLinkedQueue(listOf(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE)))
        val scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Job() + kotlinx.coroutines.Dispatchers.IO)
        val repo = ComposeRepository(mock.api(), mock.api(), mock.api(), mock.api(), mock.api(), mock.api(), client)
        val inSent = MESSAGE.replace("Réunion de jeudi", "Devis").replace("""{"name":"","email":"support@exemple.ch"},{"name":"Luc","email":"luc@exemple.ch"}""", """{"name":"Luc","email":"Luc@exemple.ch"}""")
            .trimEnd().dropLast(1) + ""","is_bulk":false,"reaction_emoji":null,"has_contact_photo":false}"""
        val now = Instant.now().toString()
        // Found in Sent; another of that name, older: the draft may have been deleted by hand.
        for ((row, said) in listOf(inSent.replace("2026-12-01T13:05:00Z", now) to R.string.compose_sent, inSent.replace("2026-12-01T13:05:00Z", "2020-01-01T00:00:00Z") to R.string.compose_probably_sent)) {
            val locals = phone()
            val vm = composer(locals)
            vm.written("Parti", locals)
            vm.onRecipientInput(RecipientField.Cc, "")
            val before = sent("POST /api/mail/send").size
            vm.send()
            vm.wait("on its way") { sent("POST /api/mail/send").size > before }
            reset("GET /api/mail/messages")
            on("GET /api/mail/messages", 200, """{"messages":[$row],"total":1,"nextCursor":null}""")
            val undo = io.selfhostr.plimail.core.ui.UndoCenter()
            val next = phone()
            assertTrue(reopened(next, SendWatcher({ error("not asked") }, undo, scope, 1, 1, NoHeldSends, next, repo::whereabouts)).state.value.closed)
            val end = System.currentTimeMillis() + 5_000
            while (undo.toast.value == null) { check(System.currentTimeMillis() < end) { "nothing said" }; Thread.sleep(10) }
            assertEquals(said, undo.toast.value!!.text.res)
            assertEquals("Devis", undo.toast.value!!.text.subject)
        }
        scope.cancel()
    }

    @Test
    fun `killed while the send had no answer and its draft is still there, it says so and keeps the same key`() {
        baseRoutes("""{"undoSend":false}""")
        on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts"}""")
        routes["POST /api/mail/send"] = ConcurrentLinkedQueue(listOf(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE)))
        val locals = phone()
        val vm = composer(locals)
        vm.written("Peut-être", locals)
        vm.onRecipientInput(RecipientField.Cc, "")
        vm.send()
        vm.wait("on its way") { sent("POST /api/mail/send").isNotEmpty() }
        drafts(41)
        val again = reopened()
        assertEquals(ComposeError.SendUnknown, again.state.value.error)
        reset("POST /api/mail/send")
        on("POST /api/mail/send", 200, """{"ok":true,"sentFolder":"Sent"}""")
        again.send()
        again.wait("sent") { it.closed }
        assertEquals(1, sent("POST /api/mail/send").map { it.getHeader("X-Idempotency-Key") }.distinct().size)
        assertTrue(phone().waiting(emptySet()).isEmpty())
    }

    @Test
    fun `a held send has one way back, the server's draft, or the phone's copy when there is none`() {
        baseRoutes()
        on("POST /api/mail/send", 202, HELD)
        val sends = object : HeldSendStore by NoHeldSends {
            val entries = CopyOnWriteArrayList<HeldEntry>()
            override fun all() = entries.toList()
            override fun put(entry: HeldEntry) { entries.removeIf { it.pendingId == entry.pendingId }; entries += entry }
            override fun remove(pendingId: String) { entries.removeIf { it.pendingId == pendingId } }
        }
        val scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Job())
        fun watcher(locals: LocalDraftStore) =
            SendWatcher({ error("not asked") }, io.selfhostr.plimail.core.ui.UndoCenter(), scope, 2_000, POLL_FOR_MS, sends, locals)
        on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts"}""")
        for (saved in listOf(true, false)) {
            if (!saved) {
                reset("POST /api/mail/draft")
                on("POST /api/mail/draft", 422, """{"error":"No Drafts folder found for this account"}""")
            }
            val locals = phone()
            val vm = composer(locals, watcher = watcher(locals))
            vm.written("Tenu", locals)
            vm.onRecipientInput(RecipientField.Cc, "")
            vm.send()
            vm.wait("held") { it.phase is SendPhase.Held && sends.entries.isNotEmpty() }
            val way = sends.entries.single().draft
            if (saved) assertEquals(DraftRef(41, "Drafts", "a1"), way) else assertEquals("Tenu", phone().read(way.keptId!!)?.body)
            // The options (a receipt is asked for) go with the ids only where the way back cannot tell them.
            assertEquals(ReopenOptions(readReceipt = saved, sendKey = if (saved) sent("POST /api/mail/send").last().getHeader("X-Idempotency-Key") else null), sends.entries.single().options)
            if (!saved) assertTrue(phone().read(way.keptId!!)!!.readReceipt)
            // Killed there: the start offers nothing by itself, the notice of the send does.
            assertTrue(watcher(phone()).unfinished().isEmpty())
            assertEquals(if (saved) 0 else 1, keptDir.list().orEmpty().size)
            sends.entries.clear()
        }
        // Its send forgotten between two writes, it is offered all the same.
        assertEquals(1, watcher(phone()).unfinished().size)
        // The person was told and did not tap: the next start offers it.
        val id = keptDir.list()!!.single().removeSuffix(".json")
        phone().settle(id, failed = true)
        assertEquals(listOf(id), phone().waiting(emptySet()))
        assertFalse(phone().read(id)!!.sending)
        scope.cancel()
    }

    @Test
    fun `undone, the message is kept again`() {
        baseRoutes()
        on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts"}""")
        on("POST /api/mail/send", 202, HELD)
        on("POST /api/mail/send/$PENDING_ID/cancel", 200, """{"cancelled":true}""")
        val locals = phone()
        val vm = composer(locals)
        vm.written("Encore", locals)
        vm.onRecipientInput(RecipientField.Cc, "")
        vm.send()
        vm.wait("held") { it.phase is SendPhase.Held }
        assertNull(keptText())
        vm.undo()
        vm.wait("undone") { it.phase == SendPhase.Editing }
        vm.wait("kept again", step = 100, most = BEFORE_AUTOSAVE) { keptText() == "Encore" }
    }

    @Test
    fun `a draft changed elsewhere is never replaced, one the server had whole and has no more does not come back`() {
        baseRoutes()
        on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts"}""")
        val locals = phone()
        val vm = composer(locals)
        vm.written("Un", locals)
        vm.wait("saved", step = 1_000) { it.draft?.uid == 41L }
        vm.wait("kept as saved", step = 600) { phone().let { p -> p.read(p.waiting(emptySet()).single())!!.saved } }
        // The server's copy is there, whole: the message opens on it.
        drafts(41)
        val same = reopened()
        assertEquals(41L, same.state.value.draft?.uid)
        // Two processes never write the same message: that one ends here.
        same.end()
        // Written on here after, while the web saved another copy of it (43).
        vm.onBody(TextFieldValue("Un deux", TextRange(7)))
        vm.wait("kept", step = 100, most = BEFORE_AUTOSAVE) { keptText() == "Un deux" }
        vm.end()
        drafts(43)
        val mine = reopened()
        assertEquals("Un deux", mine.state.value.body.text)
        assertEquals(ComposeError.DraftElsewhere, mine.state.value.error)
        val saves = sent("POST /api/mail/draft").size
        mine.wait("saved as another", step = 1_000) { sent("POST /api/mail/draft").size > saves }
        assertNull(json(sent("POST /api/mail/draft").last())["existingUid"])
    }

    @Test
    fun `saved whole then sent or deleted from the web, it does not come back`() {
        baseRoutes()
        on("POST /api/mail/draft", 200, """{"uid":41,"folder":"Drafts"}""")
        val locals = phone()
        val vm = composer(locals)
        vm.written("Un", locals)
        vm.wait("saved", step = 1_000) { it.draft?.uid == 41L }
        vm.wait("kept as saved", step = 600) { phone().let { p -> p.read(p.waiting(emptySet()).single())!!.saved } }
        drafts()
        assertTrue(reopened().state.value.closed)
        assertTrue(phone().waiting(emptySet()).isEmpty())
    }

    @Test
    fun `a reply taken back leaves its place to a newer one written elsewhere, not to an older one`() {
        val id = "11111111-1111-4111-8111-111111111111"
        val other = "44444444-4444-4444-8444-444444444444"
        fun routesOfReply(there: String?, date: String = "2026-12-01T13:05:00Z") {
            routes.clear()
            baseRoutes()
            on("GET /api/mail/messages/$id", 200, MESSAGE)
            on("GET /api/mail/messages/$id/body", 200, BODY)
            on("GET /api/mail/messages/$other", 200, MESSAGE.replace("2026-12-01T13:05:00Z", date))
            on("GET /api/mail/messages/$id/reply-draft", 200, if (there == null) """{"draft":null}""" else
                """{"draft":{"id":"$other","account_id":"a1","folder":"Drafts","uid":17,"message_id":"<d@exemple.ch>","subject":"Re: Réunion de jeudi",
                "from_email":"noe@exemple.ch","to_addresses":[{"name":"","email":"camille@exemple.ch"}],"cc_addresses":[],"bcc_addresses":[]},
                "body":{"html":null,"text":"$there","attachments":[]}}""")
        }
        routesOfReply(null)
        val locals = phone()
        val vm = composer(locals)
        vm.start(ComposeMode.Reply, id)
        vm.wait("ready") { !it.loading }
        vm.onBody(TextFieldValue("Oui, à jeudi.", TextRange(13)))
        vm.wait("kept", step = 100, most = BEFORE_AUTOSAVE) { keptText() == "Oui, à jeudi." }
        routesOfReply("Une autre réponse")
        val mine = reopened().state.value
        assertEquals("Oui, à jeudi.", mine.body.text)
        assertEquals("<m2@exemple.ch>", mine.quote?.inReplyTo)
        assertTrue(mine.quote!!.text.contains("On se voit jeudi ?"))
        assertNull(mine.draft)
        // The phone's own save, whose answer never came: the next one replaces it.
        routesOfReply("Oui, à jeudi.\\n\\nLe 1 décembre")
        assertEquals(17L, reopened().state.value.draft?.uid)
        routesOfReply("Écrite au bureau", date = "2099-01-01T00:00:00Z")
        val newer = reopened()
        assertEquals("Écrite au bureau", newer.state.value.body.text)
        assertEquals(17L, newer.state.value.draft?.uid)
        assertNull(keptText())
    }

    @Test
    fun `a save refused, whose trace is still on the phone, does not hide the reply that is on the server`() {
        val id = "11111111-1111-4111-8111-111111111111"
        baseRoutes()
        on("GET /api/mail/messages/$id", 200, MESSAGE)
        on("GET /api/mail/messages/$id/body", 200, BODY)
        on("GET /api/mail/messages/$id/reply-draft", 200, """{"draft":null}""")
        val vm = composer(phone())
        vm.start(ComposeMode.Reply, id)
        vm.wait("ready") { !it.loading }
        vm.onBody(TextFieldValue("Oui, à jeudi.", TextRange(13)))
        // No route for the save nor for the list of the drafts: the server answers 404 to both.
        vm.wait("refused", step = 1_000) { it.draftStatus == DraftStatus.Failed }
        assertNotNull(phone().let { p -> p.read(p.waiting(emptySet()).single())!!.unanswered })
        reset("GET /api/mail/messages/$id/reply-draft")
        on("GET /api/mail/messages/$id/reply-draft", 200, """{"draft":{"id":"44444444-4444-4444-8444-444444444444","account_id":"a1","folder":"Drafts","uid":17,
            "message_id":"<d@exemple.ch>","subject":"Re: Réunion de jeudi","from_email":"noe@exemple.ch",
            "to_addresses":[{"name":"","email":"camille@exemple.ch"}],"cc_addresses":[],"bcc_addresses":[]},
            "body":{"html":null,"text":"Oui, à jeudi.","attachments":[]}}""")
        assertEquals(17L, reopened().state.value.draft?.uid)
    }

    @Test
    fun `the files come back from the server, from the phone, or are named`() {
        baseRoutes()
        val upload = { id: String, name: String -> """{"id":"$id","filename":"$name","contentType":"application/pdf","size":5,"expiresAt":"2026-12-24T10:00:00Z"}""" }
        on("POST /api/mail/attachments", 201, upload("33333333-3333-4333-8333-333333333333", "a.pdf"))
        val locals = phone()
        val vm = composer(locals)
        vm.written("Avec", locals)
        vm.addFiles(listOf(PickedFile("a.pdf", "application/pdf", 5) { "%PDF-".byteInputStream() }))
        vm.wait("up") { s -> s.attachments.any { (it as ComposeAttachment.Upload).serverId != null } }
        routes["POST /api/mail/attachments"] = ConcurrentLinkedQueue(listOf(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE)))
        vm.addFiles(
            listOf(
                PickedFile("plan.pdf", "application/pdf", 5, source = "content:plan") { "%PDF-".byteInputStream() },
                PickedFile("perdu.pdf", "application/pdf", 5) { "%PDF-".byteInputStream() },
            ),
        )
        vm.wait("all kept", step = 100) { phone().let { p -> p.read(p.waiting(emptySet()).single())!!.files }.let { f -> f.size == 3 && f[0].serverId != null } }
        reset("POST /api/mail/attachments")
        on("POST /api/mail/attachments", 201, upload("55555555-5555-4555-8555-555555555555", "plan.pdf"))
        val again = reopened()
        assertEquals(ComposeError.FilesLost("perdu.pdf"), again.state.value.error)
        again.wait("read again from the phone") { s -> s.attachments.mapNotNull { (it as ComposeAttachment.Upload).serverId } == listOf("33333333-3333-4333-8333-333333333333", "55555555-5555-4555-8555-555555555555") }
        assertEquals("%PDF-", sent("POST /api/mail/attachments").last().body.readUtf8())
        // The lost one is not forgotten: it is still asked about.
        assertEquals(listOf("perdu.pdf"), again.state.value.missing.map { it.name })
    }

    @Test
    fun `the person who leaves takes the message with them, and what was on its way is not written`() {
        baseRoutes()
        val locals = phone()
        val vm = composer(locals)
        vm.written("Secret", locals)
        locals.clear()
        vm.onBody(TextFieldValue("Secret encore", TextRange(13)))
        advance(1_000)
        vm.keepNow()
        ViewModelStore().also { it.put("vm", vm) }.clear()
        assertFalse(keptDir.exists())
    }

    @Test
    fun `the store has its limits, and a damaged file is no message`() {
        var now = 1_000L
        val store = FileLocalDraftStore(keptDir, picked) { now }
        val ids = List(12) { "%08d-0000-4000-8000-000000000000".format(it) }
        ids.forEachIndexed { i, id ->
            assertFalse(store.put(LocalDraft(id, now)))
            assertTrue(store.hold(id, 0))
            assertTrue(store.put(LocalDraft(id, now + i)))
            java.io.File(keptDir, "$id.json").setLastModified(1_000L * (i + 1))
            store.leave(id)
        }
        assertEquals(10, store.waiting(emptySet()).size)
        assertEquals(ids.last(), store.waiting(emptySet()).first())
        store.hold(ids.last(), 0)
        assertFalse(store.put(LocalDraft(ids.last(), now, body = "x".repeat(2_000_001))))
        assertEquals("", store.read(ids.last())?.body)
        java.io.File(keptDir, "${ids[5]}.json").writeText("{\"id\":")
        assertEquals(8, store.waiting(emptySet()).size)
        now += 31L * 24 * 60 * 60 * 1000
        assertTrue(store.waiting(emptySet()).isEmpty())
        assertNull(store.read("../../etc/passwd"))
    }

    @Test
    fun `the instance's own assistant is ready without a personal key`() {
        baseRoutes()
        on(
            "GET /api/ai/settings", 200,
            """{"enabled":true,"source":"instance","instance":{"provider":"mistral","label":"Mistral","model":"mistral-small","local":false},
            "provider":null,"model":null,"baseUrl":null,"hasKey":false,"translateTo":"fr","providers":[]}""",
        )
        vm.start(ComposeMode.New, null)
        until("ai ready") { !it.loading && it.aiReady }
    }

    @Test
    fun `no assistant without a usable provider`() {
        baseRoutes()
        on("GET /api/ai/settings", 200, aiSettings.replace("\"hasKey\":true", "\"hasKey\":false"))
        vm.start(ComposeMode.New, null)
        until("accounts") { !it.loading }
        until("settings read") { sent("GET /api/ai/settings").isNotEmpty() }
        Thread.sleep(50)
        assertFalse(vm.state.value.aiReady)
        vm.openAi()
        assertNull(vm.state.value.ai)
    }
}

/** The phone's addresses in memory, with the rules of the real store. */
internal class MemoryRecipientCache : RecipientCache {
    private var list = emptyList<Recipient>()

    @Synchronized
    override fun remember(recipients: List<Recipient>) {
        list = rememberedRecipients(list, recipients)
    }

    @Synchronized
    override fun matches(query: String, limit: Int): List<Recipient> = matchingRecipients(list, query, limit)

    @Synchronized
    override fun clear() {
        list = emptyList()
    }
}
