package io.selfhostr.plimail.feature.chat

import io.selfhostr.plimail.core.network.PlimailHttp
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** « Personnes »: every member listed, existing conversations first, then by name; external people (specs/api/chat.md). */
class ChatPeopleTest {
    private val json = PlimailHttp.json

    private fun person(id: String, name: String?, username: String = id, external: Boolean = false) =
        ChatMember(id, username, name, external = external)

    private fun dm(id: String, peer: ChatMember, hidden: Boolean = false) =
        ConversationRow(ChatConversation(id, "direct", peer.label, peer = peer, hidden = hidden))

    private fun keys(l: List<PersonEntry>) = l.map { if (it is PersonEntry.Existing) "dm:" + it.row.conversation.peer?.id else "m:" + (it as PersonEntry.Other).member.id }

    @Test
    fun `existing conversations first as the server sent them, then the others by name, accents and case ignored`() {
        val zoe = person("zoe", "Zoé")
        val abel = person("abel", "abel")
        val eric = person("eric", "Éric")
        val lea = person("lea", "Léa")
        val omar = person("omar", "Omar")
        val directs = listOf(dm("d1", omar), dm("d2", lea))
        val list = peopleEntries(directs, emptyList(), listOf(zoe, abel, eric, lea, omar, person("me", "Moi")), "me")
        assertEquals(listOf("dm:omar", "dm:lea", "m:abel", "m:eric", "m:zoe"), keys(list))
    }

    @Test
    fun `the user is not in the list, nor anybody twice`() {
        val lea = person("lea", "Léa")
        val list = peopleEntries(listOf(dm("d", lea)), emptyList(), listOf(lea, person("me", "Moi")), "me")
        assertEquals(listOf("dm:lea"), keys(list))
    }

    @Test
    fun `a member whose conversation is hidden is not listed again`() {
        val lea = person("lea", "Léa")
        val omar = person("omar", "Omar")
        val list = peopleEntries(emptyList(), listOf(dm("d", lea, hidden = true)), listOf(lea, omar), "me")
        assertEquals(listOf("m:omar"), keys(list))
    }

    @Test
    fun `without a display name the username sorts, and a tie goes by username`() {
        val list = peopleEntries(emptyList(), emptyList(), listOf(person("2", null, "bob"), person("1", "Bob", "bob2"), person("3", null, "amy")), "me")
        assertEquals(listOf("m:3", "m:2", "m:1"), keys(list))
    }

    @Test
    fun `no member and no conversation is an empty list`() {
        assertTrue(peopleEntries(emptyList(), emptyList(), emptyList(), "me").isEmpty())
    }

    @Test
    fun `an external person is listed like the others, and the key tells them apart`() {
        val ext = person("ext", "Claire (client)", external = true)
        val list = peopleEntries(emptyList(), emptyList(), listOf(person("lea", "Léa"), ext), "me")
        assertEquals(listOf("m:ext", "m:lea"), keys(list))
        assertEquals("m:ext", list.first().key)
    }

    @Test
    fun `chat members flags an external person, an older server flags nobody`() {
        val members = json.decodeFromString<MembersResponse>(
            """{"members":[${member(LEA, "Léa", "lea")},${member(OMAR, "Omar", "omar", extra = "\"external\":true,")}]}""",
        ).members
        assertFalse(members[0].external)
        assertTrue(members[1].external)
    }

    @Test
    fun `an external caller is told they create no group nor room, and an older server allows it`() {
        val external = json.decodeFromString<ChatMe>("""{"org":{"id":"o1","name":"A"},"role":"member","userId":"$ME","features":{"createChannels":false}}""")
        assertFalse(external.features.createChannels)
        assertTrue(json.decodeFromString<ChatMe>(ME_IN_ORG).features.createChannels)
    }

    private fun peerless(id: String, unread: Int) = ConversationRow(ChatConversation(id, "direct", "Ancien", peer = null, unread = unread))

    @Test
    fun `every shown direct message stays listed with no member list at all`() {
        val lea = person("lea", "Léa")
        val list = peopleEntries(listOf(dm("d", lea)), emptyList(), emptyList(), "me")
        assertEquals(listOf("dm:lea"), keys(list))
    }

    @Test
    fun `a conversation whose person left the organisation is still listed`() {
        val gone = person("gone", "Parti")
        val list = peopleEntries(listOf(dm("d", gone)), emptyList(), listOf(person("lea", "Léa")), "me")
        assertEquals(listOf("dm:gone", "m:lea"), keys(list))
    }

    @Test
    fun `a conversation with no peer and unread messages is listed, as its badge counts it`() {
        val rows = listOf(peerless("d", unread = 2))
        val list = peopleEntries(rows, emptyList(), listOf(person("lea", "Léa")), "me")
        assertEquals(2, list.filterIsInstance<PersonEntry.Existing>().single().row.conversation.unread)
        assertEquals(2, badgeCount(rows.map { it.conversation }))
        assertEquals(2, list.size)
    }
}
