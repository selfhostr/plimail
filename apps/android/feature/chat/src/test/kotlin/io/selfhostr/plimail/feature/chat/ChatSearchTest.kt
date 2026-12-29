package io.selfhostr.plimail.feature.chat

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ChatSearchTest {
    private fun team(id: String, name: String, hidden: Boolean = false) = ConversationRow(ChatConversation(id, "team", name, hidden = hidden))
    private val lea = ChatMember("u1", "lea.m", "Léa Martin")
    private val omar = ChatMember("u2", "omar", "Omar Benali")
    private val state = ChatListUiState(
        loading = false,
        myId = "me",
        members = listOf(lea, omar),
        rows = listOf(
            ConversationRow(ChatConversation("d1", "direct", "Léa Martin", peer = lea)),
            team("t1", "général"),
            team("t2", "lessive", hidden = true),
            ConversationRow(ChatConversation("b", "team", "bots", bots = true)),
        ),
        bots = listOf(ChatBot("1", "Le DJ", "!")),
    )

    @Test
    fun `people, channels and bots by their names, without accents`() {
        val found = ChatSearch.find(state, "le")
        assertEquals(listOf("c:d1"), found.people.map { it.key })
        // A hidden channel is found by its name.
        assertEquals(listOf("t2"), found.teams.map { it.conversation.id })
        assertEquals(listOf("Le DJ"), found.bots.map { it.conversation.name })
        assertEquals(listOf("t1"), ChatSearch.find(state, "gene").teams.map { it.conversation.id })
    }

    @Test
    fun `a person without a conversation is found, by the user name too`() {
        assertEquals(listOf("m:u2"), ChatSearch.find(state, "benali").people.map { it.key })
        assertEquals(listOf("c:d1"), ChatSearch.find(state, "lea.m").people.map { it.key })
    }

    @Test
    fun `nothing asked is the list, without what is hidden`() {
        val found = ChatSearch.find(state, "")
        assertEquals(2, found.people.size)
        assertEquals(listOf("t1"), found.teams.map { it.conversation.id })
        assertTrue(ChatSearch.find(state, "zzz").isEmpty)
    }
}
