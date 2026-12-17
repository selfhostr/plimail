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
}
