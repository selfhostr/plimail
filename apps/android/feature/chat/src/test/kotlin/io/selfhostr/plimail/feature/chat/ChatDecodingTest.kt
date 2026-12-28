package io.selfhostr.plimail.feature.chat

import io.selfhostr.plimail.core.network.PlimailHttp
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** The answers of specs/api/chat.md, read with the app's own Json (extra keys fine, a missing nullable key null). */
class ChatDecodingTest {
    private val json = PlimailHttp.json

    @Test
    fun `chat me lists the decorations that have an animation, an older server does not`() {
        fun me(decorations: String) = json.decodeFromString<ChatMe>("""{"userId":"u1","features":{"decorations":$decorations}}""").features.decorations!!
        assertEquals(listOf("or", "cyber"), me("""{"version":"v1","available":["or","cyber","argent"],"animated":["or","cyber"]}""").animated)
        assertNull(me("""{"version":"v1","available":["or"]}""").animated)
        assertNull(me("""{"version":"v1","available":["or"],"animated":null}""").animated)
    }

    @Test
    fun `chat me with no organisation`() {
        val me = json.decodeFromString<ChatMe>(ME_NO_ORG)
        assertNull(me.org)
        assertNull(me.role)
        assertEquals(ME, me.userId)
    }

    @Test
    fun `chat me in an organisation`() {
        val me = json.decodeFromString<ChatMe>(ME_IN_ORG)
        assertEquals(ChatOrg("o1", "Atelier Lac"), me.org)
        assertEquals("member", me.role)
    }

    @Test
    fun `chat me says whether the server has voice rooms, an older one does not`() {
        val on = json.decodeFromString<ChatMe>("""{"org":{"id":"o1","name":"A"},"role":"member","userId":"$ME","features":{"gifs":false,"maxAttachmentBytes":1000,"rooms":true}}""")
        assertTrue(on.features.rooms)
        val off = json.decodeFromString<ChatMe>("""{"org":{"id":"o1","name":"A"},"role":"member","userId":"$ME","features":{"gifs":true,"rooms":false}}""")
        assertFalse(off.features.rooms)
        // A server from before the rooms: the key is absent.
        val old = json.decodeFromString<ChatMe>("""{"org":{"id":"o1","name":"A"},"role":"member","userId":"$ME","features":{"gifs":true,"maxAttachmentBytes":1000}}""")
        assertFalse(old.features.rooms)
        assertTrue(old.features.gifs)
        assertFalse(json.decodeFromString<ChatMe>(ME_IN_ORG).features.rooms)
    }

    @Test
    fun `a team and a direct message`() {
        val body = """{"conversations":[
            ${conversation(TEAM, "team", "support", unread = 3, mentioned = true)},
            ${conversation(DM, "direct", "Léa Martin", last = null, peer = member(LEA, "Léa Martin", "lea", online = true))}]}"""
        val list = json.decodeFromString<ConversationsResponse>(body).conversations
        assertTrue(list[0].isTeam)
        assertEquals(3, list[0].unread)
        assertTrue(list[0].mentioned)
        assertNull(list[0].peer)
        assertFalse(list[1].isTeam)
        assertNull(list[1].lastMessageAt)
        assertEquals("Léa Martin", list[1].peer!!.label)
        assertTrue(list[1].peer!!.online)
    }

    @Test
    fun `a member without a display name is called by the username`() {
        val m = json.decodeFromString<ChatMember>(member(OMAR, null, "omar"))
        assertEquals("omar", m.label)
        assertEquals("omar", json.decodeFromString<ChatMember>(member(OMAR, "  ", "omar")).label)
    }

    @Test
    fun `a message page with a webhook card, unknown keys ignored`() {
        val card = """{"title":"dev VM","status":"warn","fields":[{"label":"Host","value":"dev"}],"extra":1}"""
        val body = """{"messages":[${message("m1", 41, null, "Monitoring", "Disque à 91 %", card = card)}],"hasMore":true,"cursor":"x"}"""
        val page = json.decodeFromString<MessagesPage>(body)
        assertTrue(page.hasMore)
        val m = page.messages.single()
        assertNull(m.authorId)
        assertEquals(41L, m.order)
        assertEquals("warn", m.card!!.status)
        assertEquals(ChatCardField("Host", "dev"), m.card!!.fields.single())
    }

    @Test
    fun `the bodies sent are the ones of the spec`() {
        assertEquals("""{"text":"Salut"}""", PlimailHttp.requestJson.encodeToString(SendBody.serializer(), SendBody("Salut")))
        assertEquals("""{"userId":"$LEA"}""", PlimailHttp.requestJson.encodeToString(OpenDirectBody.serializer(), OpenDirectBody(LEA)))
        assertEquals("""{"seq":"42"}""", PlimailHttp.requestJson.encodeToString(ReadBody.serializer(), ReadBody("42")))
    }

    @Test
    fun `chat me v2 carries the features and the unread total, v1 still reads`() {
        val me = json.decodeFromString<ChatMe>(ME_ADMIN)
        assertEquals(ChatFeatures(gifs = true, maxAttachmentBytes = 1000), me.features)
        assertEquals(4, me.unreadTotal)
        val old = json.decodeFromString<ChatMe>("""{"org":null,"role":null,"userId":"$ME"}""")
        assertFalse(old.features.gifs)
        assertEquals(DEFAULT_MAX_ATTACHMENT, old.features.maxAttachmentBytes)
        assertEquals(0, old.unreadTotal)
    }

    @Test
    fun `a conversation carries its last message`() {
        val c = json.decodeFromString<ChatConversation>(
            conversation(TEAM, "team", "support", lastMessage = lastOf(OMAR, "Omar", "📎 plan.pdf", seq = 12)),
        )
        assertEquals(ChatLastMessage("12", OMAR, "Omar", "📎 plan.pdf", "2026-12-17T09:30:00.000Z"), c.lastMessage)
        assertNull(json.decodeFromString<ChatConversation>(conversation(DM, "direct", "Léa", last = null)).lastMessage)
    }

    @Test
    fun `a message with files, reactions and GIF links`() {
        val m = json.decodeFromString<ChatMessage>(
            message(
                "m1", 1, LEA, "Léa", "regarde",
                attachments = listOf(attachment("a1", "plan.png"), attachment("a2", "devis.pdf", "application/pdf", 9000, inline = false, w = null, h = null)),
                reactions = """[{"emoji":"👍","count":2,"me":true},{"emoji":"🎉","count":1,"me":false}]""",
                gifs = """[{"url":"https://media.giphy.com/media/x/giphy.gif","src":"/api/chat/gifs/media?u=x"}]""",
            ),
        )
        assertEquals(listOf("plan.png", "devis.pdf"), m.attachments.map { it.filename })
        assertTrue(m.attachments[0].inline)
        assertEquals(640, m.attachments[0].width)
        assertFalse(m.attachments[1].inline)
        assertNull(m.attachments[1].height)
        assertEquals(9000L, m.attachments[1].size)
        assertEquals(listOf(ChatReaction("👍", 2, true), ChatReaction("🎉", 1, false)), m.reactions)
        assertEquals("/api/chat/gifs/media?u=x", m.gifs.single().src)
    }

    @Test
    fun `a message of v1 has no files, reactions or GIFs`() {
        val m = json.decodeFromString<ChatMessage>("""{"id":"m","seq":"1","conversationId":"c","authorId":null,"authorName":"x","text":"t","createdAt":"2026-12-17T09:30:00Z"}""")
        assertTrue(m.attachments.isEmpty() && m.reactions.isEmpty() && m.gifs.isEmpty())
    }

    @Test
    fun `gifs, presence, profiles and a team`() {
        val gifs = json.decodeFromString<GifsPage>(
            """{"gifs":[{"id":"g","title":"t","url":"https://media.giphy.com/x.gif","src":"/s","previewSrc":"/p","width":200,"height":100}],"nextOffset":null}""",
        )
        assertEquals("/p", gifs.gifs.single().previewSrc)
        assertNull(gifs.nextOffset)
        val settings = json.decodeFromString<ChatPresenceSettings>(
            """{"status":null,"calendarDnd":true,"effective":{"userId":"$ME","status":"dnd","source":"calendar"}}""",
        )
        assertNull(ChatStatus.of(settings.status))
        assertEquals(ChatStatus.Dnd, ChatStatus.of(settings.effective!!.status))
        assertNull(ChatStatus.of("bogus"))
        assertEquals(listOf("online", "away", "dnd", "offline"), ChatStatus.entries.map { it.wire })
        val profiles = json.decodeFromString<ProfilesResponse>("""{"profiles":[{"userId":"$LEA","photoUrl":"/api/chat/photos/$LEA?v=2"},{"userId":"$OMAR","photoUrl":null}]}""")
        assertEquals("/api/chat/photos/$LEA?v=2", profiles.profiles[0].photoUrl)
        assertNull(profiles.profiles[1].photoUrl)
        val team = json.decodeFromString<TeamResponse>("""{"team":{"id":"$TEAM","name":"support","memberIds":["$ME"]}}""").team
        assertEquals(ChatTeam(TEAM, "support", listOf(ME)), team)
    }

    @Test
    fun `a full upload store is not a file over the limit`() {
        val full = io.selfhostr.plimail.core.network.ApiException(413, io.selfhostr.plimail.core.network.ErrorPayload("Too many files waiting to be sent", "chat_attachment_storage_full"))
        assertEquals(ChatError.Attach, full.toChatError(ChatError.Attach))
        val big = io.selfhostr.plimail.core.network.ApiException(413, io.selfhostr.plimail.core.network.ErrorPayload("File too large", "chat_attachment_too_large"))
        assertEquals(ChatError.TooLarge, big.toChatError(ChatError.Attach))
    }

    @Test
    fun `a file lost in a restore is said as that, an older server has none`() {
        val gone = io.selfhostr.plimail.core.network.ApiException(404, io.selfhostr.plimail.core.network.ErrorPayload("Gone", "chat_file_missing"))
        assertEquals(ChatError.FileMissing, gone.toChatError(ChatError.Open))
        assertFalse(json.decodeFromString<ChatAttachment>("""{"id":"a","filename":"b","url":"/u"}""").missing)
    }

    @Test
    fun `an organisation with no room left for files is said so and never retried`() {
        val full = io.selfhostr.plimail.core.network.ApiException(413, io.selfhostr.plimail.core.network.ErrorPayload("No room left", "chat_files_full"))
        assertEquals(ChatError.FilesFull, full.toChatError(ChatError.Attach))
        assertEquals(io.selfhostr.plimail.core.ui.share.ShareFailure.FilesFull, full.permanent())
    }

    @Test
    fun `createChannels is false only when the server says so`() {
        val external = json.decodeFromString<ChatMe>("""{"org":{"id":"o1","name":"A"},"role":"member","userId":"$ME","createChannels":false}""")
        assertFalse(external.createChannels)
        assertTrue(json.decodeFromString<ChatMe>(ME_IN_ORG).createChannels)
    }
}
