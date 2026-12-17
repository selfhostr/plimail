package io.selfhostr.plimail.feature.chat

import androidx.lifecycle.SavedStateHandle
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

private val strings = ChatStrings(you = "Vous")

class ChatListViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val repository = ChatRepository(mock.api<ChatApi>())
    private val files = FakeFiles()

    private fun listVm() = ChatListViewModel(repository, strings, files, NoMedia)

    @AfterEach
    fun close() = mock.close()

    private fun conversations(vararg c: String) = """{"conversations":[${c.joinToString(",")}]}"""

    @Test
    fun `without an organisation the list says so and reads nothing else`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_NO_ORG)
        val vm = listVm()
        vm.sync()
        val s = vm.state.until { !it.loading }
        assertTrue(s.noOrg)
        assertTrue(s.rows.isEmpty())
        assertFalse(s.empty)
        assertTrue(routes.calls("GET /api/chat/conversations").isEmpty())
    }

    @Test
    fun `teams and directs come with their unread counts and the server's last message, no read per conversation`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_ADMIN)
        routes.on(
            "GET /api/chat/conversations",
            200,
            conversations(
                conversation(TEAM, "team", "support", unread = 2, lastMessage = lastOf(OMAR, "Omar", "Le serveur est revenu")),
                conversation(DM, "direct", "Léa Martin", unread = 1, peer = member(LEA, "Léa Martin", "lea"), lastMessage = lastOf(LEA, "Léa Martin", "📎 devis.pdf")),
            ),
        )
        val vm = listVm()
        vm.sync()
        val s = vm.state.until { it.rows.size == 2 }
        assertEquals("Atelier Lac", s.org!!.name)
        assertEquals(listOf("support"), s.teams.map { it.conversation.name })
        assertEquals(listOf("Léa Martin"), s.directs.map { it.conversation.name })
        assertEquals(3, s.unread)
        // The badge of the tab is the server's own total.
        assertEquals(4, s.unreadTotal)
        assertEquals("Omar : Le serveur est revenu", s.teams.single().preview)
        assertEquals("📎 devis.pdf", s.directs.single().preview)
        // No `limit=1` read per conversation any more.
        assertTrue(routes.requests.none { it.requestUrl!!.encodedPath.endsWith("/messages") })
    }

    @Test
    fun `my own last message says Vous, and a conversation without one has no preview`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on(
            "GET /api/chat/conversations",
            200,
            conversations(
                conversation(TEAM, "team", "support", lastMessage = lastOf(ME, "Noé", "Merci")),
                conversation(DM, "direct", "Léa", last = null, peer = member(LEA, "Léa", "lea")),
            ),
        )
        val vm = listVm()
        vm.sync()
        val s = vm.state.until { it.rows.size == 2 }
        assertEquals("Vous : Merci", s.teams.single().preview)
        assertNull(s.directs.single().preview)
    }

    @Test
    fun `only an organisation admin is offered the group`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/chat/conversations", 200, conversations())
        val member = listVm()
        member.sync()
        assertFalse(member.state.until { !it.loading }.isAdmin)

        routes.reset("GET /api/chat/me")
        routes.on("GET /api/chat/me", 200, ME_ADMIN)
        val admin = listVm()
        admin.sync()
        assertTrue(admin.state.until { !it.loading }.isAdmin)
    }

    @Test
    fun `who is on and who has a photo come with the list, a server without them is not an error`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/chat/conversations", 200, conversations(conversation(DM, "direct", "Léa", peer = member(LEA, "Léa", "lea"))))
        routes.on("GET /api/chat/presence", 200, """{"presence":[{"userId":"$LEA","status":"dnd","source":"calendar"},{"userId":"$OMAR","status":"bogus","source":"auto"}]}""")
        routes.on("GET /api/chat/profiles", 200, """{"profiles":[{"userId":"$LEA","photoUrl":"/api/chat/photos/$LEA?v=1"},{"userId":"$OMAR","photoUrl":null}]}""")
        val vm = listVm()
        vm.sync()
        val s = vm.state.until { it.presence.isNotEmpty() }
        assertEquals(mapOf(LEA to ChatStatus.Dnd), s.presence)
        assertEquals(mapOf(LEA to "/api/chat/photos/$LEA?v=1"), s.photos)

        routes.reset("GET /api/chat/presence")
        routes.on("GET /api/chat/presence", 404, """{"error":"Not found","code":"chat_not_found"}""")
        routes.reset("GET /api/chat/profiles")
        routes.on("GET /api/chat/profiles", 404, """{"error":"Not found"}""")
        vm.sync()
        val after = vm.state.until { it.presence.isEmpty() && !it.loading }
        assertTrue(after.photos.isEmpty())
        assertEquals(1, after.rows.size)
        assertNull(after.error)
    }

    private fun settings(status: String?, calendarDnd: Boolean, effective: String) =
        """{"status":${status?.let { "\"$it\"" } ?: "null"},"calendarDnd":$calendarDnd,"effective":{"userId":"$ME","status":"$effective","source":"manual"}}"""

    @Test
    fun `my status and the calendar switch are read, then changed with only what changed in the body`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/chat/conversations", 200, conversations())
        routes.on("GET /api/chat/presence/settings", 200, settings(null, true, "online"))
        routes.on("PATCH /api/chat/presence/settings", 200, settings("dnd", true, "dnd"))
        val vm = listVm()
        vm.sync()
        val s = vm.state.until { it.mine.userId == ME }
        assertNull(s.mine.chosen)
        assertEquals(ChatStatus.Online, s.mine.effective)
        assertTrue(s.mine.calendarDnd)

        vm.setStatus(ChatStatus.Dnd)
        val changed = vm.state.until { !it.mine.busy && it.mine.chosen == ChatStatus.Dnd }
        assertEquals(ChatStatus.Dnd, changed.mine.effective)
        assertEquals("""{"status":"dnd"}""", routes.calls("PATCH /api/chat/presence/settings").single().body.readUtf8())

        routes.reset("PATCH /api/chat/presence/settings")
        routes.on("PATCH /api/chat/presence/settings", 200, settings(null, true, "online"))
        vm.setStatus(null)
        vm.state.until { !it.mine.busy && it.mine.chosen == null }
        // Automatique is `null` on the wire, which is not the same as leaving the key out.
        assertEquals("""{"status":null}""", routes.calls("PATCH /api/chat/presence/settings").last().body.readUtf8())

        routes.reset("PATCH /api/chat/presence/settings")
        routes.on("PATCH /api/chat/presence/settings", 200, settings(null, false, "online"))
        vm.setCalendarDnd(false)
        val off = vm.state.until { !it.mine.busy && !it.mine.calendarDnd }
        assertFalse(off.mine.calendarDnd)
        assertEquals("""{"calendarDnd":false}""", routes.calls("PATCH /api/chat/presence/settings").last().body.readUtf8())
    }

    @Test
    fun `a status that could not be saved goes back and says so`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/chat/conversations", 200, conversations())
        routes.on("GET /api/chat/presence/settings", 200, settings("away", true, "away"))
        routes.on("PATCH /api/chat/presence/settings", 500, """{"error":"boom"}""")
        val vm = listVm()
        vm.sync()
        vm.state.until { it.mine.chosen == ChatStatus.Away }
        vm.setStatus(ChatStatus.Offline)
        val s = vm.state.until { !it.mine.busy && it.mine.error != null }
        assertEquals(ChatStatus.Away, s.mine.chosen)
        assertEquals(ChatError.Profile, s.mine.error)
    }

    @Test
    fun `the profile photo is sent as a JPEG, shown in the chat, and can be removed`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/chat/conversations", 200, conversations())
        routes.on("PUT /api/chat/profile/photo", 200, """{"profile":{"userId":"$ME","photoUrl":"/api/chat/photos/$ME?v=7"}}""")
        routes.on("DELETE /api/chat/profile/photo", 200, """{"ok":true}""")
        val vm = listVm()
        vm.sync()
        vm.state.until { it.mine.userId == ME }
        vm.setPhoto("content://photo/1")
        val s = vm.state.until { !it.mine.busy && it.mine.photo != null }
        assertEquals("/api/chat/photos/$ME?v=7", s.mine.photo)
        assertEquals(listOf("content://photo/1"), files.photoCalls)
        val put = routes.calls("PUT /api/chat/profile/photo").single()
        assertEquals("image/jpeg", put.getHeader("Content-Type"))
        assertEquals(listOf<Byte>(1, 2, 3), put.body.readByteArray().toList())

        vm.removePhoto()
        val gone = vm.state.until { !it.mine.busy && it.mine.photo == null }
        assertTrue(gone.photos.isEmpty())
        assertEquals(1, routes.calls("DELETE /api/chat/profile/photo").size)
    }

    @Test
    fun `a photo the server refuses says so and keeps the old one`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/chat/conversations", 200, conversations())
        routes.on("PUT /api/chat/profile/photo", 413, """{"error":"The photo may be at most 5 MB","maxBytes":5242880}""")
        val vm = listVm()
        vm.sync()
        vm.state.until { it.mine.userId == ME }
        vm.setPhoto("content://photo/2")
        val s = vm.state.until { !it.mine.busy && it.mine.error != null }
        assertEquals(ChatError.TooLarge, s.mine.error)
        assertNull(s.mine.photo)
    }

    @Test
    fun `no conversation yet is an empty list, not an error`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/chat/conversations", 200, conversations())
        val vm = listVm()
        vm.sync()
        assertTrue(vm.state.until { !it.loading }.empty)
    }

    @Test
    fun `a failed refresh keeps the rows, a first failure offers a retry`() = runTest {
        routes.on("GET /api/chat/me", 500, """{"error":"boom"}""")
        val vm = listVm()
        vm.sync()
        assertEquals(ChatError.Load, vm.state.until { !it.loading }.error)

        routes.reset("GET /api/chat/me")
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/chat/conversations", 200, conversations(conversation(TEAM, "team", "support", last = null)))
        vm.retry()
        vm.state.until { it.rows.size == 1 && it.error == null }

        routes.reset("GET /api/chat/conversations")
        routes.on("GET /api/chat/conversations", 500, """{"error":"boom"}""")
        vm.refresh()
        val s = vm.state.until { !it.refreshing && routes.calls("GET /api/chat/conversations").size >= 2 }
        assertEquals(1, s.rows.size)
        assertNull(s.error)
    }

    @Test
    fun `an organisation left meanwhile empties the chat`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/chat/conversations", 404, """{"error":"Not found","code":"chat_not_found"}""")
        val vm = listVm()
        vm.sync()
        assertTrue(vm.state.until { !it.loading }.noOrg)
    }
}

class ChatThreadViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val repository = ChatRepository(mock.api<ChatApi>())
    private val messages = "GET /api/chat/conversations/$TEAM/messages"

    @AfterEach
    fun close() = mock.close()

    private val picked = mutableMapOf<String, PickedFile>()

    private fun vm(kind: String = "team") =
        ChatThreadViewModel(SavedStateHandle(mapOf("id" to TEAM, "name" to "support", "kind" to kind)), repository, FakeFiles(picked), NoMedia)

    private fun open(): ChatThreadViewModel {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("POST /api/chat/conversations/$TEAM/read", 200, """{"ok":true}""")
        routes.on(messages, 200, page(message("m8", 8, LEA, "Léa", "Bonjour"), message("m9", 9, OMAR, "Omar", "Salut"), hasMore = true))
        return vm()
    }

    @Test
    fun `the newest page is read, shown oldest first, and marked read up to the last seq`() = runTest {
        val vm = open()
        vm.sync()
        val s = vm.state.until { !it.loading }
        val reads = routes.awaitCalls("POST /api/chat/conversations/$TEAM/read")
        assertEquals("support", s.title)
        assertEquals(ME, s.myId)
        assertEquals(listOf("m8", "m9"), s.messages.map { it.id })
        assertTrue(s.hasMore)
        val body = reads.single().body.readUtf8()
        assertEquals("""{"seq":"9"}""", body)
        assertNull(routes.calls(messages).single().requestUrl!!.queryParameter("before"))
    }

    @Test
    fun `older messages are asked before the oldest seq and put in front`() = runTest {
        val vm = open()
        vm.sync()
        vm.state.until { !it.loading }
        routes.reset(messages)
        routes.on(messages, 200, page(message("m6", 6, LEA, "Léa", "Avant"), message("m7", 7, LEA, "Léa", "Avant 2"), hasMore = false))
        vm.loadOlder()
        val s = vm.state.until { it.messages.size == 4 && !it.loadingMore }
        assertEquals(listOf("m6", "m7", "m8", "m9"), s.messages.map { it.id })
        assertFalse(s.hasMore)
        assertEquals("8", routes.calls(messages).last().requestUrl!!.queryParameter("before"))
        // Nothing older: the top of the list asks for nothing more.
        val before = routes.calls(messages).size
        vm.loadOlder()
        assertEquals(before, routes.calls(messages).size)
    }

    @Test
    fun `a later tick adds the new messages without duplicating or forgetting the old ones`() = runTest {
        val vm = open()
        vm.sync()
        vm.state.until { !it.loading }
        routes.reset(messages)
        routes.on(messages, 200, page(message("m9", 9, OMAR, "Omar", "Salut"), message("m10", 10, LEA, "Léa", "Encore"), hasMore = false))
        vm.sync()
        val s = vm.state.until { it.messages.size == 3 }
        assertEquals(listOf("m8", "m9", "m10"), s.messages.map { it.id })
        // `hasMore` is the first read's: a tick of the poll does not forget older messages exist.
        assertTrue(s.hasMore)
    }

    @Test
    fun `sending posts the trimmed text, shows the message and clears the draft`() = runTest {
        val vm = open()
        vm.sync()
        vm.state.until { !it.loading }
        routes.on("POST /api/chat/conversations/$TEAM/messages", 201, """{"message":${message("m10", 10, ME, "Noé", "Merci")}}""")
        vm.onDraft("  Merci \n")
        assertTrue(vm.state.value.canSend)
        vm.send()
        val s = vm.state.until { !it.sending && it.messages.size == 3 }
        assertEquals("", s.draft)
        assertEquals("m10", s.messages.last().id)
        assertEquals("""{"text":"Merci"}""", routes.calls("POST /api/chat/conversations/$TEAM/messages").single().body.readUtf8())
    }

    @Test
    fun `a blank draft or one over 4000 characters cannot be sent`() = runTest {
        val vm = open()
        vm.onDraft("   \n ")
        assertFalse(vm.state.value.canSend)
        vm.onDraft("a".repeat(4001))
        assertFalse(vm.state.value.canSend)
        assertTrue(vm.state.value.tooLong)
        vm.onDraft("a".repeat(4000))
        assertTrue(vm.state.value.canSend)
        vm.onDraft("a".repeat(4001))
        vm.send()
        assertTrue(routes.calls("POST /api/chat/conversations/$TEAM/messages").isEmpty())
    }

    @Test
    fun `a failed send keeps the draft and says so`() = runTest {
        val vm = open()
        vm.sync()
        vm.state.until { !it.loading }
        routes.on("POST /api/chat/conversations/$TEAM/messages", 500, """{"error":"boom"}""")
        vm.onDraft("Bonjour")
        vm.send()
        val s = vm.state.until { !it.sending && it.notice != null }
        assertEquals("Bonjour", s.draft)
        assertEquals(ChatError.Send, s.notice)
        assertEquals(2, s.messages.size)
    }

    @Test
    fun `a direct message whose other person left refuses to send`() = runTest {
        val vm = open()
        vm.sync()
        vm.state.until { !it.loading }
        routes.on(
            "POST /api/chat/conversations/$TEAM/messages",
            409,
            """{"error":"The other person is no longer in this conversation","code":"chat_direct_closed"}""",
        )
        vm.onDraft("Coucou")
        vm.send()
        val s = vm.state.until { !it.sending && it.notice != null }
        assertEquals(ChatError.DirectClosed, s.notice)
        assertEquals("Coucou", s.draft)
        assertFalse(s.canSend)
    }

    private val send = "POST /api/chat/conversations/$TEAM/messages"
    private val uploads = "POST /api/chat/conversations/$TEAM/attachments"

    private fun uploaded(id: String, name: String, type: String = "image/png", inline: Boolean = true) =
        """{"attachment":${attachment(id, name, type, inline = inline)}}"""

    @Test
    fun `a picked file uploads with its name and type, then goes with the message by id`() = runTest {
        val vm = open()
        picked["content://p/1"] = pickedFile("été 2026.png", "image/png", byteArrayOf(9, 8, 7))
        routes.on(uploads, 201, uploaded("a1", "été 2026.png"))
        routes.on(send, 201, """{"message":${message("m10", 10, ME, "Noé", "", attachments = listOf(attachment("a1", "été 2026.png")))}}""")
        vm.sync()
        vm.state.until { !it.loading }
        vm.addFiles(listOf("content://p/1"))
        val up = vm.state.until { it.attachments.singleOrNull()?.uploaded != null }
        assertEquals("a1", up.attachments.single().uploaded!!.id)
        val request = routes.calls(uploads).single()
        assertEquals("image/png", request.getHeader("Content-Type"))
        // `encodeURIComponent` of the name: accents and spaces escaped, no `+`.
        assertEquals("%C3%A9t%C3%A9%202026.png", request.getHeader("X-Filename"))
        assertEquals(listOf<Byte>(9, 8, 7), request.body.readByteArray().toList())

        // A file alone is a message: no text needed.
        assertTrue(vm.state.value.canSend)
        vm.send()
        val s = vm.state.until { !it.sending && it.attachments.isEmpty() && it.messages.size == 3 }
        assertEquals("""{"text":"","attachmentIds":["a1"]}""", routes.calls(send).single().body.readUtf8())
        assertEquals("a1", s.messages.last().attachments.single().id)
        assertTrue(s.messages.last().attachments.single().inline)
    }

    @Test
    fun `a message cannot go while a file is still uploading or failed, and a failed one is taken off`() = runTest {
        val vm = open()
        picked["content://p/2"] = pickedFile("plan.pdf", "application/pdf", ByteArray(10))
        routes.on(uploads, 500, """{"error":"boom"}""")
        vm.sync()
        vm.state.until { !it.loading }
        vm.onDraft("Voici le plan")
        vm.addFiles(listOf("content://p/2"))
        val failed = vm.state.until { it.attachments.singleOrNull()?.failed == true }
        assertFalse(failed.canSend)
        assertEquals(ChatError.Attach, failed.notice)
        vm.removeAttachment(failed.attachments.single().key)
        val s = vm.state.value
        assertTrue(s.attachments.isEmpty())
        assertTrue(s.canSend)
        // Nothing was on the server: nothing to delete.
        assertTrue(routes.calls("DELETE /api/chat/conversations/$TEAM/attachments/a1").isEmpty())
    }

    @Test
    fun `taking off an uploaded file deletes it from the server`() = runTest {
        val vm = open()
        picked["content://p/3"] = pickedFile("a.png", "image/png", ByteArray(4))
        routes.on(uploads, 201, uploaded("a9", "a.png"))
        routes.on("DELETE /api/chat/conversations/$TEAM/attachments/a9", 200, """{"ok":true}""")
        vm.addFiles(listOf("content://p/3"))
        val up = vm.state.until { it.attachments.singleOrNull()?.uploaded != null }
        vm.removeAttachment(up.attachments.single().key)
        assertTrue(vm.state.value.attachments.isEmpty())
        routes.awaitCalls("DELETE /api/chat/conversations/$TEAM/attachments/a9")
    }

    @Test
    fun `a file over the server's limit is refused before it is sent, and ten files at most`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_ADMIN)
        routes.on("POST /api/chat/conversations/$TEAM/read", 200, """{"ok":true}""")
        routes.on(messages, 200, page())
        val vm = vm()
        vm.sync()
        vm.state.until { !it.loading }
        // The limit of ME_ADMIN is 1000 bytes.
        picked["content://big"] = pickedFile("gros.zip", "application/zip", ByteArray(1001))
        vm.addFiles(listOf("content://big"))
        val s = vm.state.until { it.notice != null }
        assertEquals(ChatError.TooLarge, s.notice)
        assertTrue(s.attachments.isEmpty())
        assertTrue(routes.calls(uploads).isEmpty())

        routes.on(uploads, 201, uploaded("a1", "x.bin", "application/octet-stream", inline = false))
        val many = (1..11).map { "content://many/$it".also { u -> picked[u] = pickedFile("f$it.bin", "application/octet-stream", ByteArray(2)) } }
        vm.addFiles(many)
        val full = vm.state.until { it.notice == ChatError.TooMany }
        assertEquals(ChatThreadUiState.ATTACHMENTS_MAX, full.attachments.size)
    }

    @Test
    fun `a reaction shows at once, then what the server says, and a second tap takes it off`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("POST /api/chat/conversations/$TEAM/read", 200, """{"ok":true}""")
        routes.on(messages, 200, page(message("m9", 9, OMAR, "Omar", "Salut", reactions = """[{"emoji":"👍","count":1,"me":false}]""")))
        val add = "PUT /api/chat/conversations/$TEAM/messages/m9/reactions/%F0%9F%91%8D"
        val remove = "DELETE /api/chat/conversations/$TEAM/messages/m9/reactions/%F0%9F%91%8D"
        routes.on(add, 200, """{"reactions":[{"emoji":"👍","count":2,"me":true}]}""")
        routes.on(remove, 200, """{"reactions":[{"emoji":"👍","count":1,"me":false}]}""")
        val vm = vm()
        vm.sync()
        vm.state.until { !it.loading }

        vm.toggleReaction("m9", "👍")
        // Before the answer: the optimistic count.
        assertEquals(listOf(ChatReaction("👍", 2, true)), vm.state.value.messages.single().reactions)
        routes.awaitCalls(add)
        vm.state.until { !it.messages.single().reactions.single().let { r -> r.count != 2 || !r.me } }

        vm.toggleReaction("m9", "👍")
        routes.awaitCalls(remove)
        val s = vm.state.until { it.messages.single().reactions.single().let { r -> r.count == 1 && !r.me } }
        assertNull(s.notice)
    }

    @Test
    fun `a reaction the server refuses goes back`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("POST /api/chat/conversations/$TEAM/read", 200, """{"ok":true}""")
        routes.on(messages, 200, page(message("m9", 9, OMAR, "Omar", "Salut")))
        routes.on("PUT /api/chat/conversations/$TEAM/messages/m9/reactions/%F0%9F%8E%89", 409, """{"error":"Too many reactions","code":"chat_reaction_limit"}""")
        val vm = vm()
        vm.sync()
        vm.state.until { !it.loading }
        vm.toggleReaction("m9", "🎉")
        val s = vm.state.until { it.notice != null }
        assertTrue(s.messages.single().reactions.isEmpty())
        assertEquals(ChatError.React, s.notice)
    }

    @Test
    fun `the GIF button needs the server's feature, a search lists results and a pick sends the link`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_ADMIN)
        routes.on("POST /api/chat/conversations/$TEAM/read", 200, """{"ok":true}""")
        routes.on(messages, 200, page())
        val gif = """{"id":"g1","title":"chat","url":"https://media.giphy.com/media/x/giphy.gif","src":"/api/chat/gifs/media?u=a","previewSrc":"/api/chat/gifs/media?u=b","width":200,"height":100}"""
        routes.on("GET /api/chat/gifs", 200, """{"gifs":[$gif],"nextOffset":24}""")
        routes.on(send, 201, """{"message":${message("m1", 1, ME, "Noé", "https://media.giphy.com/media/x/giphy.gif", gifs = """[{"url":"https://media.giphy.com/media/x/giphy.gif","src":"/api/chat/gifs/media?u=a"}]""")}}""")
        val vm = vm()
        vm.sync()
        assertTrue(vm.state.until { !it.loading }.features.gifs)

        vm.openGifs()
        val s = vm.state.until { it.gif?.gifs?.size == 1 }
        assertEquals(24, s.gif!!.nextOffset)
        // The trending GIFs: no `q`.
        assertNull(routes.calls("GET /api/chat/gifs").first().requestUrl!!.queryParameter("q"))
        vm.searchGifs("chat")
        vm.state.until { it.gif?.query == "chat" && it.gif?.gifs?.size == 1 }
        assertEquals("chat", routes.calls("GET /api/chat/gifs").last().requestUrl!!.queryParameter("q"))

        vm.sendGif(s.gif!!.gifs.single())
        val sent = vm.state.until { !it.sending && it.messages.size == 1 }
        assertNull(sent.gif)
        assertEquals("""{"text":"https://media.giphy.com/media/x/giphy.gif"}""", routes.calls(send).single().body.readUtf8())
        // The bubble shows the animated GIF, not its link.
        assertEquals("", sent.messages.single().shownText())
        assertEquals(1, sent.messages.single().gifs.size)
    }

    @Test
    fun `a server without GIF search keeps the sheet closed`() = runTest {
        val vm = open()
        vm.sync()
        assertFalse(vm.state.until { !it.loading }.features.gifs)
        vm.openGifs()
        assertNull(vm.state.value.gif)
        assertTrue(routes.calls("GET /api/chat/gifs").isEmpty())
    }

    @Test
    fun `a conversation opened from a notification learns its kind and its other person`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("POST /api/chat/conversations/$TEAM/read", 200, """{"ok":true}""")
        routes.on(messages, 200, page(message("m9", 9, LEA, "Léa", "Salut")))
        routes.on("GET /api/chat/conversations", 200, """{"conversations":[${conversation(TEAM, "direct", "Léa", peer = member(LEA, "Léa", "lea"))}]}""")
        val vm = vm(kind = "")
        vm.sync()
        val s = vm.state.until { it.peerId != null }
        assertTrue(s.direct)
        assertEquals(LEA, s.peerId)
    }

    @Test
    fun `a message with a webhook card or files shows the right text`() {
        val gifOnly = ChatMessage("m", "1", TEAM, ME, "Noé", text = "https://i.giphy.com/x.gif", createdAt = "t", gifs = listOf(ChatGifLink("https://i.giphy.com/x.gif", "/p")))
        assertEquals("", gifOnly.shownText())
        assertEquals("regarde https://i.giphy.com/x.gif", gifOnly.copy(text = "regarde https://i.giphy.com/x.gif").shownText())
        assertEquals("Salut", gifOnly.copy(text = "Salut", gifs = emptyList()).shownText())
    }

    @Test
    fun `a conversation that is gone says so`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on(messages, 404, """{"error":"Not found","code":"chat_not_found"}""")
        val vm = vm()
        vm.sync()
        val s = vm.state.until { !it.loading }
        assertEquals(ChatError.Gone, s.error)
        assertNotNull(s.error)
    }
}

class NewDirectViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val repository = ChatRepository(mock.api<ChatApi>())

    @AfterEach
    fun close() = mock.close()

    private fun members() = """{"members":[${member(ME, "Noé", "noe")},${member(OMAR, "Émile Roux", "emile")},${member(LEA, null, "lea", online = true)}]}"""

    @Test
    fun `the people are the organisation without the user, sorted, and the field narrows them without accents`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/chat/members", 200, members())
        val vm = NewDirectViewModel(repository, NoMedia)
        val s = vm.state.until { !it.loading }
        assertEquals(listOf("Émile Roux", "lea"), s.people.map { it.label })
        vm.onQuery("emile")
        assertEquals(listOf("Émile Roux"), vm.state.value.shown.map { it.label })
        vm.onQuery("zz")
        assertTrue(vm.state.value.shown.isEmpty())
    }

    @Test
    fun `choosing someone opens the conversation of the pair`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/chat/members", 200, members())
        routes.on("POST /api/chat/directs", 200, """{"conversation":${conversation(DM, "direct", "lea", peer = member(LEA, null, "lea"))}}""")
        val vm = NewDirectViewModel(repository, NoMedia)
        val lea = vm.state.until { !it.loading }.people.first { it.id == LEA }
        vm.open(lea)
        val s = vm.state.until { it.opened != null }
        assertEquals(DM, s.opened!!.id)
        assertEquals("""{"userId":"$LEA"}""", routes.calls("POST /api/chat/directs").single().body.readUtf8())
        vm.openedHandled()
        assertNull(vm.state.value.opened)
    }

    @Test
    fun `a person who left the organisation meanwhile is an error, not a crash`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/chat/members", 200, members())
        routes.on("POST /api/chat/directs", 404, """{"error":"Not found","code":"chat_not_found"}""")
        val vm = NewDirectViewModel(repository, NoMedia)
        vm.open(vm.state.until { !it.loading }.people.first())
        val s = vm.state.until { it.error != null }
        assertEquals(ChatError.Gone, s.error)
        assertNull(s.opening)
    }
}

class NewGroupViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val repository = ChatRepository(mock.api<ChatApi>())

    @AfterEach
    fun close() = mock.close()

    private fun members() = """{"members":[${member(ME, "Noé", "noe")},${member(OMAR, "Émile Roux", "emile")},${member(LEA, null, "lea")}]}"""

    private fun vm(): NewGroupViewModel {
        routes.on("GET /api/chat/me", 200, ME_ADMIN)
        routes.on("GET /api/chat/members", 200, members())
        return NewGroupViewModel(repository, NoMedia)
    }

    @Test
    fun `a name and at least one person are needed, a search narrows, picks become chips in order and toggle off`() = runTest {
        val vm = vm()
        val s = vm.state.until { !it.loading }
        assertEquals(listOf("Émile Roux", "lea"), s.people.map { it.label })
        assertFalse(s.canCreate)
        vm.onName("  #Projet Lac ")
        assertFalse(vm.state.value.canCreate)
        assertEquals("Projet Lac", vm.state.value.cleanName)
        vm.onQuery("emile")
        assertEquals(listOf("Émile Roux"), vm.state.value.shown.map { it.label })
        vm.toggle(s.people.first { it.id == LEA })
        vm.toggle(s.people.first { it.id == OMAR })
        assertEquals(listOf("lea", "Émile Roux"), vm.state.value.chips.map { it.label })
        assertTrue(vm.state.value.canCreate)
        vm.toggle(s.people.first { it.id == LEA })
        assertEquals(listOf("Émile Roux"), vm.state.value.chips.map { it.label })
        vm.onName("   ")
        assertFalse(vm.state.value.canCreate)
    }

    @Test
    fun `creating sends the name and the people, the creator among them, and opens the group`() = runTest {
        val vm = vm()
        routes.on("POST /api/chat/teams", 201, """{"team":{"id":"$TEAM","name":"Projet Lac","memberIds":["$ME","$OMAR","$LEA"]}}""")
        val s = vm.state.until { !it.loading }
        vm.onName("Projet Lac")
        vm.toggle(s.people.first { it.id == OMAR })
        vm.toggle(s.people.first { it.id == LEA })
        vm.create()
        val done = vm.state.until { it.created != null }
        assertEquals(TEAM, done.created!!.id)
        assertEquals("""{"name":"Projet Lac","memberIds":["$ME","$OMAR","$LEA"]}""", routes.calls("POST /api/chat/teams").single().body.readUtf8())
        vm.createdHandled()
        assertNull(vm.state.value.created)
    }

    @Test
    fun `a name already used and a member who is not an admin are told apart`() = runTest {
        val vm = vm()
        val s = vm.state.until { !it.loading }
        vm.onName("support")
        vm.toggle(s.people.first())
        routes.on("POST /api/chat/teams", 409, """{"error":"A team with this name already exists","code":"chat_team_exists"}""")
        vm.create()
        assertEquals(ChatError.TeamExists, vm.state.until { it.error != null }.error)

        routes.reset("POST /api/chat/teams")
        routes.on("POST /api/chat/teams", 403, """{"error":"Organisation admin required","code":"chat_admin_required"}""")
        vm.onName("autre")
        vm.create()
        assertEquals(ChatError.NotAdmin, vm.state.until { it.error == ChatError.NotAdmin }.error)
        assertFalse(vm.state.value.creating)
    }
}
