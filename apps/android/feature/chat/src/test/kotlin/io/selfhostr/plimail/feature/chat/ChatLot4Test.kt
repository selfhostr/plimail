package io.selfhostr.plimail.feature.chat

import androidx.lifecycle.SavedStateHandle
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.core.ui.ChatFocus
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

private val AUTH = """{"user":{"id":"$ME","username":"noe","displayName":"Noé","avatar":null,"isAdmin":false,"totpEnabled":false,
       "hasPassword":true,"hasLockPin":false,"lockPinLength":null,"locked":false}}"""

/** The status of a member and its end: shown until `expiresAt`, then hidden by the client itself. */
class ChatCustomStatusTest {
    private val now = Instant.parse("2026-12-18T10:00:00Z")
    private val zone = ZoneId.of("Europe/Zurich")

    @Test
    fun `a status is hidden from its end on, and one with no end or an unreadable end stays`() {
        val s = ChatCustomStatus("🌴", "En vacances", "2026-12-18T10:00:00Z")
        assertNull(s.activeAt(now))
        assertNull(s.activeAt(now.plusSeconds(60)))
        assertNotNull(s.activeAt(now.minusSeconds(1)))
        assertNotNull(s.copy(expiresAt = null).activeAt(now))
        assertNotNull(s.copy(expiresAt = "bientôt").activeAt(now))
        assertNull(null.activeAt(now))
    }

    @Test
    fun `the line is the emoji and the text, either of them alone`() {
        assertEquals("🌴 En vacances", ChatCustomStatus("🌴", "En vacances").line())
        assertEquals("🌴", ChatCustomStatus("🌴", "").line())
        assertEquals("En vacances", ChatCustomStatus(null, "En vacances").line())
        assertEquals("", ChatCustomStatus(null, "  ").line())
    }

    @Test
    fun `a person's line is the job title then the status that has not ended`() {
        val lea = ChatMember(LEA, "lea", "Léa", jobTitle = " Gérante ", customStatus = ChatCustomStatus("🍽️", "Déjeuner", "2026-12-18T11:00:00Z"))
        assertEquals("Gérante · 🍽️ Déjeuner", lea.subtitle(now))
        assertEquals("Gérante", lea.subtitle(now.plusSeconds(3600)))
        assertNull(lea.copy(jobTitle = null, customStatus = null).subtitle(now))
    }

    @Test
    fun `the ends offered are an hour, tonight, the end of the week and the end of a day, in the user's own zone`() {
        // Friday 18 December 2026, 11:00 in Zurich.
        assertNull(expiryAt(StatusExpiry.Never, now, zone))
        assertEquals(now.plusSeconds(3600), expiryAt(StatusExpiry.OneHour, now, zone))
        assertEquals(Instant.parse("2026-12-18T23:00:00Z"), expiryAt(StatusExpiry.Today, now, zone))
        // The week ends with Sunday 20 December: Monday 21 at midnight.
        assertEquals(Instant.parse("2026-12-20T23:00:00Z"), expiryAt(StatusExpiry.ThisWeek, now, zone))
        assertEquals(Instant.parse("2027-01-03T23:00:00Z"), expiryAt(StatusExpiry.Date, now, zone, LocalDate.of(2027, 1, 3)))
        assertNull(expiryAt(StatusExpiry.Date, now, zone, null))
    }

    @Test
    fun `on a Sunday the week ends at the end of that same day, never in the past`() {
        val sunday = Instant.parse("2026-12-20T10:00:00Z")
        val end = expiryAt(StatusExpiry.ThisWeek, sunday, zone)!!
        assertEquals(Instant.parse("2026-12-20T23:00:00Z"), end)
        assertTrue(end.isAfter(sunday))
    }

    @Test
    fun `the last day the editor offers is still within the server's 365 days`() {
        val last = lastExpiryDay(now, zone)
        assertEquals(LocalDate.of(2027, 12, 17), last)
        val end = expiryAt(StatusExpiry.Date, now, zone, last)!!
        assertTrue(end.isBefore(now.plusSeconds(365L * 24 * 3600)))
    }

    @Test
    fun `an emoji field keeps one emoji, a flag and a family included`() {
        assertEquals("🌴", firstGrapheme("🌴🏠"))
        assertEquals("🇨🇭", firstGrapheme("🇨🇭☕"))
        assertEquals("👨‍👩‍👧", firstGrapheme("👨‍👩‍👧x"))
        assertEquals("", firstGrapheme("   "))
    }
}

class ChatLot4DecodingTest {
    private val json = PlimailHttp.json

    @Test
    fun `a message edited and a message deleted, reaction names, a member with photo status and profile`() {
        val edited = json.decodeFromString<ChatMessage>(message("m1", 1, ME, "Noé", "Salut", editedAt = "2026-12-18T10:00:00.000Z"))
        assertEquals("2026-12-18T10:00:00.000Z", edited.editedAt)
        assertFalse(edited.deleted)
        val gone = json.decodeFromString<ChatMessage>(message("m2", 2, ME, "Noé", "", deletedAt = "2026-12-18T10:05:00.000Z"))
        assertTrue(gone.deleted)
        val r = json.decodeFromString<ChatMessage>(
            message("m3", 3, ME, "Noé", "x", reactions = """[{"emoji":"👍","count":12,"me":false,"users":[{"userId":"$LEA","name":"Léa"},{"userId":"$OMAR","name":"Omar"}]}]"""),
        ).reactions.single()
        assertEquals(12, r.count)
        assertEquals(listOf("Léa", "Omar"), r.users.map { it.name })
        // An older server sends no names.
        assertTrue(json.decodeFromString<ChatReaction>("""{"emoji":"👍","count":1,"me":true}""").users.isEmpty())

        val m = json.decodeFromString<ChatMember>(
            member(LEA, "Léa", "lea", extra = """"photoUrl":"/api/chat/photos/$LEA?v=2","status":"away","jobTitle":"Gérante","customStatus":{"text":"Déjeuner","emoji":"🍽️","expiresAt":null},"""),
        )
        assertEquals(ChatStatus.Away, m.presence)
        assertEquals("/api/chat/photos/$LEA?v=2", m.photoUrl)
        assertEquals(ChatCustomStatus("🍽️", "Déjeuner", null), m.customStatus)
        assertEquals("Gérante", m.jobTitle)
        val c = json.decodeFromString<ChatConversation>(conversation(TEAM, "team", "support").replace("\"peer\":null", "\"peer\":null,\"createdBy\":\"$ME\""))
        assertEquals(ME, c.createdBy)
    }
}

class ChatLot4ThreadTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val repository = ChatRepository(mock.api<ChatApi>())
    private val messages = "GET /api/chat/conversations/$TEAM/messages"
    private val one = "/api/chat/conversations/$TEAM/messages/m9"

    @AfterEach
    fun close() {
        mock.close()
        ChatFocus.reset()
    }

    private fun vm(kind: String = "team", id: String = TEAM, handle: Map<String, Any?> = emptyMap()) =
        ChatThreadViewModel(SavedStateHandle(mapOf("id" to id, "name" to "support", "kind" to kind) + handle), repository, FakeFiles(), NoMedia, NoVoiceCapture, idlePlayback())

    private fun open(): ChatThreadViewModel {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("POST /api/chat/conversations/$TEAM/read", 200, """{"ok":true}""")
        routes.on(messages, 200, page(message("m8", 8, LEA, "Léa", "Bonjour"), message("m9", 9, ME, "Noé", "Salut Léa")))
        return vm()
    }

    @Test
    fun `only my own live message can be edited or deleted, not another's, a webhook's or a deleted one`() = runTest {
        val vm = open()
        vm.sync()
        val s = vm.state.until { !it.loading }
        assertTrue(s.canChange(s.messages.first { it.id == "m9" }))
        assertFalse(s.canChange(s.messages.first { it.id == "m8" }))
        assertFalse(s.canChange(s.messages.first { it.id == "m9" }.copy(webhook = true)))
        assertFalse(s.canChange(s.messages.first { it.id == "m9" }.copy(deletedAt = "2026-12-18T10:00:00Z")))
        vm.startEdit("m8")
        assertNull(vm.state.value.editing)
    }

    @Test
    fun `editing puts the text in the composer, saving sends it and shows the edited message, the draft comes back`() = runTest {
        val vm = open()
        vm.sync()
        vm.state.until { !it.loading }
        vm.onDraft("brouillon")
        vm.startEdit("m9")
        assertEquals("m9", vm.state.value.editing)
        assertEquals("Salut Léa", vm.state.value.draft)
        routes.on("PATCH $one", 200, """{"message":${message("m9", 9, ME, "Noé", "Salut Léa !", editedAt = "2026-12-18T10:00:00.000Z")}}""")
        vm.onDraft("  Salut Léa !  ")
        assertTrue(vm.state.value.canSend)
        vm.send()
        val s = vm.state.until { it.editing == null && !it.sending }
        assertEquals("""{"text":"Salut Léa !"}""", routes.calls("PATCH $one").single().body.readUtf8())
        assertEquals("Salut Léa !", s.messages.first { it.id == "m9" }.text)
        assertNotNull(s.messages.first { it.id == "m9" }.editedAt)
        assertEquals("brouillon", s.draft)
        assertTrue(routes.calls("POST /api/chat/conversations/$TEAM/messages").isEmpty())
    }

    @Test
    fun `cancelling an edit gives the draft back and sends nothing`() = runTest {
        val vm = open()
        vm.sync()
        vm.state.until { !it.loading }
        vm.onDraft("brouillon")
        vm.startEdit("m9")
        vm.cancelEdit()
        assertNull(vm.state.value.editing)
        assertEquals("brouillon", vm.state.value.draft)
        assertTrue(routes.calls("PATCH $one").isEmpty())
    }

    @Test
    fun `an edit the server refuses says why and a message deleted meanwhile ends the edit`() = runTest {
        val vm = open()
        vm.sync()
        vm.state.until { !it.loading }
        vm.startEdit("m9")
        routes.on("PATCH $one", 403, """{"error":"Only the author","code":"chat_not_author"}""")
        vm.send()
        val refused = vm.state.until { !it.sending && it.notice != null }
        assertEquals(ChatError.NotAuthor, refused.notice)
        assertNull(refused.editing)

        vm.startEdit("m9")
        routes.reset("PATCH $one")
        routes.on("PATCH $one", 409, """{"error":"Deleted","code":"chat_message_deleted"}""")
        vm.send()
        assertEquals(ChatError.MessageDeleted, vm.state.until { !it.sending && it.notice == ChatError.MessageDeleted }.notice)

        vm.startEdit("m9")
        routes.reset("PATCH $one")
        routes.on("PATCH $one", 500, """{"error":"boom"}""")
        vm.send()
        val failed = vm.state.until { !it.sending && it.notice == ChatError.Edit }
        // A failure that may pass keeps the edit and its text.
        assertEquals("m9", failed.editing)
        assertEquals("Salut Léa", failed.draft)
    }

    @Test
    fun `an empty text cannot be saved over a message with no file`() = runTest {
        val vm = open()
        vm.sync()
        vm.state.until { !it.loading }
        vm.startEdit("m9")
        vm.onDraft("   ")
        assertFalse(vm.state.value.canSend)
    }

    @Test
    fun `deleting leaves the message as a deleted one, and what the server refuses is said`() = runTest {
        val vm = open()
        vm.sync()
        vm.state.until { !it.loading }
        routes.on("DELETE $one", 200, """{"message":${message("m9", 9, ME, "Noé", "", deletedAt = "2026-12-18T10:05:00.000Z", editedAt = "2026-12-18T10:00:00.000Z")}}""")
        vm.deleteMessage("m9")
        val s = vm.state.until { it.messages.first { m -> m.id == "m9" }.deleted }
        assertEquals(2, s.messages.size)
        assertEquals("", s.messages.first { it.id == "m9" }.text)
        // Someone else's message is never sent to the server.
        vm.deleteMessage("m8")
        assertTrue(routes.calls("DELETE /api/chat/conversations/$TEAM/messages/m8").isEmpty())
        assertEquals(1, routes.calls("DELETE $one").size)
    }

    @Test
    fun `a delete the server refuses is said, the message stays`() = runTest {
        val vm = open()
        vm.sync()
        vm.state.until { !it.loading }
        routes.on("DELETE $one", 500, """{"error":"boom"}""")
        vm.deleteMessage("m9")
        val s = vm.state.until { it.notice != null }
        assertEquals(ChatError.Delete, s.notice)
        assertFalse(s.messages.first { it.id == "m9" }.deleted)
    }

    @Test
    fun `a later tick brings the message another device edited or deleted`() = runTest {
        val vm = open()
        vm.sync()
        vm.state.until { !it.loading }
        routes.reset(messages)
        routes.on(messages, 200, page(message("m8", 8, LEA, "Léa", "Bonjour", editedAt = "2026-12-18T10:00:00.000Z"), message("m9", 9, ME, "Noé", "", deletedAt = "2026-12-18T10:05:00.000Z")))
        vm.sync()
        val s = vm.state.until { it.messages.any { m -> m.deleted } }
        assertNotNull(s.messages.first { it.id == "m8" }.editedAt)
    }

    @Test
    fun `the members of the conversation fill the photos, statuses and the other person in one read`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        val dm = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        routes.on("GET /api/chat/conversations/$dm/messages", 200, page(message("m9", 9, LEA, "Léa", "Salut", conversation = dm)))
        routes.on("POST /api/chat/conversations/$dm/read", 200, """{"ok":true}""")
        val lea = member(LEA, "Léa", "lea", extra = """"photoUrl":"/api/chat/photos/$LEA?v=1","status":"online","jobTitle":"Gérante","customStatus":{"text":"Au bureau","emoji":"💻","expiresAt":null},""")
        routes.on("GET /api/chat/conversations/$dm/members", 200, """{"members":[${member(ME, "Noé", "noe")},$lea]}""")
        val vm = vm(kind = "direct", id = dm)
        vm.sync()
        val s = vm.state.until { it.peerId != null }
        assertEquals(LEA, s.peerId)
        assertEquals("Gérante", s.peer!!.jobTitle)
        assertEquals("Gérante · 💻 Au bureau", s.peer!!.subtitle(Instant.now()))
        assertEquals("/api/chat/photos/$LEA?v=1", s.photos[LEA])
        assertEquals(ChatStatus.Online, s.presence[LEA])
        // One read of the members; no presence, no profiles, no list of conversations to find the peer.
        assertTrue(routes.calls("GET /api/chat/presence").isEmpty())
        assertTrue(routes.calls("GET /api/chat/profiles").isEmpty())
        assertTrue(routes.calls("GET /api/chat/conversations").isEmpty())
        assertEquals(1, routes.calls("GET /api/chat/conversations/$dm/members").size)
    }

    @Test
    fun `a push swallowed because the thread is open reads the thread again at once`() = runTest {
        val vm = open()
        vm.sync()
        vm.state.until { !it.loading }
        routes.awaitCalls(messages, 1)
        routes.reset(messages)
        routes.on(messages, 200, page(message("m8", 8, LEA, "Léa", "Bonjour"), message("m9", 9, ME, "Noé", "Salut Léa"), message("m10", 10, LEA, "Léa", "Tu as vu ?")))
        ChatFocus.opened(TEAM)
        assertTrue(ChatFocus.swallow(TEAM))
        val s = vm.state.until { it.messages.size == 3 }
        assertEquals("m10", s.messages.last().id)
    }

    @Test
    fun `a push for another conversation does not reload this thread`() = runTest {
        val vm = open()
        vm.sync()
        vm.state.until { !it.loading }
        val before = routes.awaitCalls(messages, 1).size
        ChatFocus.opened(TEAM)
        assertFalse(ChatFocus.swallow(DM))
        kotlinx.coroutines.delay(150)
        assertEquals(before, routes.calls(messages).size)
    }

    @Test
    fun `a group renamed from its page gives the thread its new title`() = runTest {
        val handle = SavedStateHandle(mapOf("id" to TEAM, "name" to "support", "kind" to "team"))
        val vm = ChatThreadViewModel(handle, repository, FakeFiles(), NoMedia, NoVoiceCapture, idlePlayback())
        assertEquals("support", vm.state.value.title)
        handle[RENAMED_KEY] = "assistance"
        assertEquals("assistance", vm.state.until { it.title == "assistance" }.title)
    }
}

class ChatLot4ReactionsTest {
    @Test
    fun `who put an emoji reads as a sentence, with the others counted`() {
        assertEquals("Claire", reactorNames(listOf("Claire"), "et"))
        assertEquals("Claire et Julien", reactorNames(listOf("Claire", "Julien"), "et"))
        assertEquals("Claire, Julien et Omar", reactorNames(listOf("Claire", "Julien", "Omar"), "et"))
        // With others counted after them, the names are only separated by commas: « Claire, Julien et 3 autres ».
        assertEquals("Claire, Julien", reactorNames(listOf("Claire", "Julien"), null))
    }
}

class ChatLot4ProfileTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val repository = ChatRepository(mock.api<ChatApi>())

    @AfterEach
    fun close() = mock.close()

    private fun vm(): MyProfileViewModel {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/auth/me", 200, AUTH)
        return MyProfileViewModel(repository, mock.api<AuthApi>(), FakeFiles(), NoMedia)
    }

    private fun profile(status: String, job: String?) =
        """{"profile":{"userId":"$ME","photoUrl":null,"customStatus":$status,"jobTitle":${job?.let { "\"$it\"" } ?: "null"}}}"""

    @Test
    fun `my status and job title are read with my profile, a status that has ended is not shown`() = runTest {
        val soon = Instant.now().plusSeconds(3600)
        routes.on(
            "GET /api/chat/profiles", 200,
            """{"profiles":[{"userId":"$LEA","photoUrl":null,"customStatus":null,"jobTitle":"Autre"},
                {"userId":"$ME","photoUrl":"/api/chat/photos/$ME?v=2","customStatus":{"text":"En vacances","emoji":"🌴","expiresAt":"$soon"},"jobTitle":"Gérant"}]}""",
        )
        val vm = vm()
        vm.refresh()
        val s = vm.state.until { it.extras.any }
        assertEquals(ChatCustomStatus("🌴", "En vacances", soon.toString()), s.extras.customStatus)
        assertEquals("Gérant", s.extras.jobTitle)
        assertEquals("/api/chat/photos/$ME?v=2", s.mine.photo)

        routes.reset("GET /api/chat/profiles")
        routes.on(
            "GET /api/chat/profiles", 200,
            """{"profiles":[{"userId":"$ME","photoUrl":null,"customStatus":{"text":"Déjeuner","emoji":"🍽️","expiresAt":"2020-01-01T00:00:00Z"},"jobTitle":null}]}""",
        )
        vm.refresh()
        val ended = vm.state.until { it.extras.customStatus == null && it.mine.photo == null }
        assertFalse(ended.extras.any)
    }

    @Test
    fun `saving sends the status whole and the job title, and shows what the server answers`() = runTest {
        val vm = vm()
        val end = "2026-12-19T00:00:00Z"
        routes.on("PATCH /api/chat/profile", 200, profile("""{"text":"Déjeuner","emoji":"🍽️","expiresAt":"${Instant.now().plusSeconds(7200)}"}""", "Gérant"))
        vm.saveExtras(ChatCustomStatus(" 🍽️ ", "  Déjeuner ", end), " Gérant ")
        val s = vm.state.until { !it.extrasBusy && it.extras.any }
        assertEquals("""{"customStatus":{"text":"Déjeuner","emoji":"🍽️","expiresAt":"$end"},"jobTitle":"Gérant"}""", routes.calls("PATCH /api/chat/profile").single().body.readUtf8())
        assertEquals("Gérant", s.extras.jobTitle)
        assertEquals("🍽️", s.extras.customStatus!!.emoji)
        assertNull(s.extrasError)
    }

    @Test
    fun `a status with no end sends null, and an emoji alone is a status with an empty text`() = runTest {
        val vm = vm()
        routes.on("PATCH /api/chat/profile", 200, profile("""{"text":"","emoji":"🌴","expiresAt":null}""", null))
        vm.saveExtras(ChatCustomStatus("🌴", "", null), null)
        vm.state.until { !it.extrasBusy && it.extras.customStatus != null }
        assertEquals("""{"customStatus":{"text":"","emoji":"🌴","expiresAt":null},"jobTitle":null}""", routes.calls("PATCH /api/chat/profile").single().body.readUtf8())
    }

    @Test
    fun `a blank status clears it, a blank job title clears the title`() = runTest {
        val vm = vm()
        routes.on("PATCH /api/chat/profile", 200, profile("null", null))
        vm.saveExtras(ChatCustomStatus("  ", "   ", null), "   ")
        vm.state.until { !it.extrasBusy && it.extrasError == null && routes.calls("PATCH /api/chat/profile").isNotEmpty() }
        assertEquals("""{"customStatus":null,"jobTitle":null}""", routes.calls("PATCH /api/chat/profile").single().body.readUtf8())
        assertFalse(vm.state.value.extras.any)
    }

    @Test
    fun `each 400 of the server has its own clear message`() = runTest {
        val vm = vm()
        val cases = mapOf(
            "chat_status_too_long" to ChatError.StatusTooLong,
            "chat_status_emoji_invalid" to ChatError.StatusEmoji,
            "chat_status_empty" to ChatError.StatusEmpty,
            "chat_status_expired" to ChatError.StatusExpired,
            "chat_status_expiry_too_far" to ChatError.StatusTooFar,
            "chat_job_title_too_long" to ChatError.JobTooLong,
        )
        for ((code, error) in cases) {
            routes.reset("PATCH /api/chat/profile")
            routes.on("PATCH /api/chat/profile", 400, """{"error":"English text","code":"$code"}""")
            vm.saveExtras(ChatCustomStatus("🌴", "x", null), null)
            assertEquals(error, vm.state.until { !it.extrasBusy && it.extrasError == error }.extrasError, code)
            vm.dismissExtrasError()
            assertNull(vm.state.value.extrasError)
        }
        // A 400 without a code (the schema's own) and a network failure fall back to the generic line.
        routes.reset("PATCH /api/chat/profile")
        routes.on("PATCH /api/chat/profile", 400, """{"error":"Invalid body"}""")
        vm.saveExtras(ChatCustomStatus("🌴", "x", null), null)
        assertEquals(ChatError.Profile, vm.state.until { !it.extrasBusy && it.extrasError != null }.extrasError)
    }

    @Test
    fun `a refused save keeps what was shown`() = runTest {
        val soon = Instant.now().plusSeconds(3600)
        routes.on("GET /api/chat/profiles", 200, """{"profiles":[{"userId":"$ME","photoUrl":null,"customStatus":{"text":"Au bureau","emoji":"💻","expiresAt":"$soon"},"jobTitle":null}]}""")
        val vm = vm()
        vm.refresh()
        vm.state.until { it.extras.any }
        routes.on("PATCH /api/chat/profile", 400, """{"error":"x","code":"chat_status_expired"}""")
        vm.saveExtras(ChatCustomStatus("💻", "Au bureau", "2020-01-01T00:00:00Z"), null)
        val s = vm.state.until { !it.extrasBusy && it.extrasError != null }
        assertEquals("Au bureau", s.extras.customStatus!!.text)
    }
}

class ChatLot4GroupTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val repository = ChatRepository(mock.api<ChatApi>())
    private val third = "44444444-4444-4444-8444-444444444444"

    @AfterEach
    fun close() = mock.close()

    private fun team(createdBy: String?) = conversation(TEAM, "team", "support").replace("\"peer\":null", "\"peer\":null,\"createdBy\":${createdBy?.let { "\"$it\"" } ?: "null"}")

    private fun vm(me: String, createdBy: String?): GroupInfoViewModel {
        routes.on("GET /api/chat/me", 200, me)
        routes.on("GET /api/chat/conversations", 200, """{"conversations":[${team(createdBy)}]}""")
        routes.on("GET /api/chat/conversations/$TEAM/members", 200, """{"members":[${member(ME, "Noé", "noe")},${member(LEA, "Léa", "lea")}]}""")
        routes.on("GET /api/chat/members", 200, """{"members":[${member(ME, "Noé", "noe")},${member(LEA, "Léa", "lea")},${member(OMAR, "Omar", "omar")},${member(third, "Sam", "sam")}]}""")
        return GroupInfoViewModel(SavedStateHandle(mapOf("id" to TEAM, "name" to "support")), repository, NoMedia)
    }

    @Test
    fun `the creator manages the group`() = runTest {
        val s = vm(ME_IN_ORG, ME).state.until { !it.loading }
        assertTrue(s.canManage)
        assertEquals(listOf("Léa", "Noé"), s.members.map { it.label })
        assertEquals(listOf("Omar", "Sam"), s.others.map { it.label })
    }

    @Test
    fun `an organisation admin manages every group, whoever made it`() = runTest {
        assertTrue(vm(ME_ADMIN, LEA).state.until { !it.loading }.canManage)
    }

    @Test
    fun `any other member only reads the group, and every write is refused on the phone`() = runTest {
        val vm = vm(ME_IN_ORG, LEA)
        val s = vm.state.until { !it.loading }
        assertFalse(s.canManage)
        vm.onName("autre")
        assertFalse(vm.state.value.canRename)
        vm.rename()
        vm.add(s.others.first())
        vm.remove(s.members.first { it.id == LEA })
        vm.delete()
        assertTrue(routes.requests.none { it.method in setOf("PATCH", "DELETE") })
    }

    @Test
    fun `a group made by nobody is for the admins only`() = runTest {
        assertFalse(vm(ME_IN_ORG, null).state.until { !it.loading }.canManage)
    }

    @Test
    fun `renaming sends only the name, a leading hash dropped, and the page shows the answer`() = runTest {
        val vm = vm(ME_IN_ORG, ME)
        vm.state.until { !it.loading }
        assertFalse(vm.state.value.canRename)
        routes.on("PATCH /api/chat/teams/$TEAM", 200, """{"team":{"id":"$TEAM","name":"assistance","memberIds":["$ME","$LEA"],"createdBy":"$ME"}}""")
        vm.onName(" #assistance ")
        assertTrue(vm.state.value.canRename)
        vm.rename()
        val s = vm.state.until { !it.busy && it.savedName == "assistance" }
        assertEquals("""{"name":"assistance"}""", routes.calls("PATCH /api/chat/teams/$TEAM").single().body.readUtf8())
        assertEquals("assistance", s.name)
        assertFalse(s.canRename)
    }

    @Test
    fun `adding and removing send the whole list of members, and never take the user out`() = runTest {
        val vm = vm(ME_IN_ORG, ME)
        val s = vm.state.until { !it.loading }
        routes.on("PATCH /api/chat/teams/$TEAM", 200, """{"team":{"id":"$TEAM","name":"support","memberIds":["$LEA","$ME","$OMAR"],"createdBy":"$ME"}}""")
        vm.add(s.others.first { it.id == OMAR })
        vm.state.until { !it.busy && routes.calls("PATCH /api/chat/teams/$TEAM").size == 1 }
        // The members go in the page's order (by name), the new one last.
        assertEquals("""{"memberIds":["$LEA","$ME","$OMAR"]}""", routes.calls("PATCH /api/chat/teams/$TEAM").single().body.readUtf8())
        routes.reset("PATCH /api/chat/teams/$TEAM")
        routes.on("PATCH /api/chat/teams/$TEAM", 200, """{"team":{"id":"$TEAM","name":"support","memberIds":["$ME"],"createdBy":"$ME"}}""")
        vm.remove(s.members.first { it.id == LEA })
        vm.state.until { !it.busy && routes.calls("PATCH /api/chat/teams/$TEAM").size == 2 }
        assertEquals("""{"memberIds":["$ME"]}""", routes.calls("PATCH /api/chat/teams/$TEAM").last().body.readUtf8())
        vm.remove(s.members.first { it.id == ME })
        assertEquals(2, routes.calls("PATCH /api/chat/teams/$TEAM").size)
    }

    @Test
    fun `the server's refusal for a non-manager is told, and a failed rename keeps the field`() = runTest {
        val vm = vm(ME_IN_ORG, ME)
        vm.state.until { !it.loading }
        routes.on("PATCH /api/chat/teams/$TEAM", 403, """{"error":"Team creator or organisation admin required","code":"chat_team_manager_required"}""")
        vm.onName("assistance")
        vm.rename()
        val s = vm.state.until { !it.busy && it.error != null }
        assertEquals(ChatError.NotManager, s.error)
        assertEquals("assistance", s.name)
        assertEquals("support", s.savedName)

        routes.reset("PATCH /api/chat/teams/$TEAM")
        routes.on("PATCH /api/chat/teams/$TEAM", 409, """{"error":"exists","code":"chat_team_exists"}""")
        vm.rename()
        assertEquals(ChatError.TeamExists, vm.state.until { !it.busy && it.error == ChatError.TeamExists }.error)
    }

    @Test
    fun `deleting asks the server and says the group is gone, a refusal is told`() = runTest {
        val vm = vm(ME_ADMIN, LEA)
        vm.state.until { !it.loading }
        routes.on("DELETE /api/chat/teams/$TEAM", 403, """{"error":"x","code":"chat_team_manager_required"}""")
        vm.delete()
        assertEquals(ChatError.NotManager, vm.state.until { !it.busy && it.error != null }.error)
        routes.reset("DELETE /api/chat/teams/$TEAM")
        routes.on("DELETE /api/chat/teams/$TEAM", 200, """{"ok":true}""")
        vm.delete()
        assertTrue(vm.state.until { it.deleted }.deleted)
        assertEquals(2, routes.calls("DELETE /api/chat/teams/$TEAM").size)
    }

    @Test
    fun `anyone may create a group, and the creator is among its members`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/chat/members", 200, """{"members":[${member(ME, "Noé", "noe")},${member(LEA, "Léa", "lea")}]}""")
        routes.on("POST /api/chat/teams", 201, """{"team":{"id":"$TEAM","name":"Projet","memberIds":["$ME","$LEA"],"createdBy":"$ME"}}""")
        val vm = NewGroupViewModel(repository, NoMedia)
        val s = vm.state.until { !it.loading }
        vm.onName("Projet")
        vm.toggle(s.people.single())
        vm.create()
        assertEquals(ME, vm.state.until { it.created != null }.created!!.createdBy)
        assertEquals("""{"name":"Projet","memberIds":["$ME","$LEA"]}""", routes.calls("POST /api/chat/teams").single().body.readUtf8())
    }
}
