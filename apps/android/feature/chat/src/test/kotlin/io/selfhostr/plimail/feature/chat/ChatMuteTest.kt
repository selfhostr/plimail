package io.selfhostr.plimail.feature.chat

import io.selfhostr.plimail.core.network.PlimailHttp
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** Muted and hidden conversations, the badge and the user's own order (specs/api/chat.md, Mute and hide). */
class ChatMuteTest {
    private val json = PlimailHttp.json

    private fun team(id: String, unread: Int = 0, notifications: String = NOTIFY_ALL, hidden: Boolean = false, hasNew: Boolean = false, bots: Boolean = false) =
        ChatConversation(id, "team", id, unread = unread, notifications = notifications, hidden = hidden, hasNew = hasNew, bots = bots)

    private fun direct(id: String, peer: String, hidden: Boolean = false, unread: Int = 0) =
        ChatConversation(id, "direct", id, peer = ChatMember(peer, peer), unread = unread, hidden = hidden)

    private fun rows(vararg c: ChatConversation) = c.map { ConversationRow(it) }

    @Test
    fun `the choices decode, and an older server means everything on and shown`() {
        val c = json.decodeFromString<ChatConversation>(
            """{"id":"a","kind":"team","name":"x","peer":null,"unread":0,"mentioned":false,"lastMessageAt":null,"lastReadSeq":"0","lastMessage":null,
            "notifications":"none","hidden":true,"hasNew":true}""",
        )
        assertEquals(NOTIFY_NONE, c.notifications)
        assertTrue(c.hidden && c.hasNew && c.muted && c.silent)
        val old = json.decodeFromString<ConversationsResponse>("""{"conversations":[${conversation(TEAM, "team", "x")}]}""").conversations.single()
        assertEquals(NOTIFY_ALL, old.notifications)
        assertFalse(old.hidden || old.hasNew || old.muted || old.silent)
    }

    @Test
    fun `the hidden ones leave the list and go to the hidden section, teams then directs`() {
        val s = ChatSections.of(rows(team("a"), team("b", hidden = true), direct("d1", "p1"), direct("d2", "p2", hidden = true)), ChatOrder())
        assertEquals(listOf("a"), s.teams.map { it.conversation.id })
        assertEquals(listOf("d1"), s.directs.map { it.conversation.id })
        assertEquals(listOf("b", "d2"), s.hidden.map { it.conversation.id })
    }

    @Test
    fun `a muted conversation stays in the list, crossed bell, not hidden`() {
        val c = team("a", notifications = NOTIFY_NONE, hasNew = true)
        assertTrue(c.muted)
        assertFalse(c.hidden)
        assertEquals(listOf("a"), ChatSections.of(rows(c), ChatOrder()).teams.map { it.conversation.id })
        // Computer only and phone only are not muted.
        assertFalse(team("b", notifications = NOTIFY_PHONE).muted)
        assertFalse(team("b", notifications = NOTIFY_COMPUTER).muted)
    }

    @Test
    fun `the badge counts what is neither muted nor hidden, as the web does`() {
        val list = listOf(
            team("a", unread = 3),
            team("b", unread = 5, notifications = NOTIFY_NONE),
            team("c", unread = 2, hidden = true),
            team("d", unread = 4, notifications = NOTIFY_PHONE),
            direct("e", "p", unread = 1),
        )
        assertEquals(3 + 4 + 1, badgeCount(list))
        assertEquals(0, badgeCount(emptyList()))
    }

    @Test
    fun `muting or hiding at once counts nothing and keeps a dot, showing again counts as the server will`() {
        val c = team("a", unread = 3).copy(mentioned = true)
        val muted = c.withSettings(notifications = NOTIFY_NONE)
        assertEquals(0, muted.unread)
        assertFalse(muted.mentioned)
        assertTrue(muted.hasNew)
        val hidden = c.withSettings(hidden = true)
        assertEquals(0, hidden.unread)
        assertTrue(hidden.hasNew && hidden.hidden)
        // Nothing unread: no dot.
        assertFalse(team("a").withSettings(hidden = true).hasNew)
        // The phone only keeps its count.
        assertEquals(3, c.withSettings(notifications = NOTIFY_PHONE).unread)
        // The choice not given stays.
        assertEquals(NOTIFY_NONE, muted.withSettings(hidden = false).notifications)
    }

    @Test
    fun `the order puts the listed first, as listed, the absent ones at the end in their own order`() {
        val teams = rows(team("a"), team("b"), team("c"), team("d"))
        val sorted = ChatSections.of(teams, ChatOrder(teams = listOf("c", "gone", "a"))).teams
        assertEquals(listOf("c", "a", "b", "d"), sorted.map { it.conversation.id })
        // No order: the server's.
        assertEquals(listOf("a", "b", "c", "d"), ChatSections.of(teams, ChatOrder()).teams.map { it.conversation.id })
    }

    @Test
    fun `a hidden team keeps its place in the order for when it is shown again`() {
        val teams = rows(team("a"), team("b", hidden = true), team("c"))
        val s = ChatSections.of(teams, ChatOrder(teams = listOf("c", "b", "a")))
        assertEquals(listOf("c", "a"), s.teams.map { it.conversation.id })
        assertEquals(listOf("b"), s.hidden.map { it.conversation.id })
    }

    @Test
    fun `the bot channel is no channel among the others`() {
        val s = ChatSections.of(rows(team("b").copy(bots = true), team("a")), ChatOrder())
        assertEquals(listOf("a"), s.teams.map { it.conversation.id })
        assertEquals(listOf("b"), s.bots.map { it.conversation.id })
    }

    @Test
    fun `each enabled bot is a person who opens the bot channel, and what waits is said once`() {
        val channel = ConversationRow(team("b", unread = 2).copy(bots = true, mentioned = true), "DJ : Lecture lancée.")
        val shown = botRows(listOf(channel), listOf(ChatBot("1", "DJ", "!"), ChatBot("2", "Old", "?", enabled = false), ChatBot("3", "Veille", "/")))
        assertEquals(listOf("DJ", "Veille"), shown.map { it.conversation.name })
        assertEquals(listOf("b", "b"), shown.map { it.conversation.id })
        assertEquals(listOf(2, 0), shown.map { it.conversation.unread })
        assertEquals(2, shown.map { it.key }.toSet().size)
        // Bots not read: the channel itself.
        assertEquals(listOf(channel), botRows(listOf(channel), emptyList()))
        assertEquals(emptyList<ConversationRow>(), botRows(emptyList(), listOf(ChatBot("1", "DJ", "!"))))
    }

    @Test
    fun `the directs are not reordered by the teams' order`() {
        val s = ChatSections.of(rows(direct("d1", "p1"), direct("d2", "p2")), ChatOrder(teams = listOf("d2", "d1")))
        assertEquals(listOf("d1", "d2"), s.directs.map { it.conversation.id })
    }

    @Test
    fun `chatOrder reads lists of ids and nothing else`() {
        fun parse(s: String) = ChatOrder.of(json.parseToJsonElement(s))
        assertEquals(ChatOrder(listOf("a", "b"), listOf("r")), parse("""{"teams":["a","b","a"],"rooms":["r",""]}"""))
        assertEquals(ChatOrder(listOf("a"), emptyList()), parse("""{"teams":["a",3,null,""],"rooms":"x"}"""))
        assertEquals(ChatOrder(), parse("""{}"""))
        assertEquals(ChatOrder(), parse("""[1]"""))
        assertEquals(ChatOrder(), ChatOrder.of(null))
    }

    @Test
    fun `sortByOrder skips an id that is not there and keeps an empty order as is`() {
        assertEquals(listOf("x", "y"), sortByOrder(listOf("x", "y"), emptyList()) { it })
        assertEquals(listOf("y", "x"), sortByOrder(listOf("x", "y"), listOf("zz", "y", "x")) { it })
    }

    @Test
    fun `a refused mute gives back its choice and what it counted`() {
        val old = team("a", unread = 3).copy(mentioned = true)
        val shown = old.withSettings(notifications = NOTIFY_NONE)
        val back = shown.restoringChoices(old)
        assertEquals(NOTIFY_ALL, back.notifications)
        assertEquals(3, back.unread)
        assertTrue(back.mentioned)
        assertFalse(back.hasNew)
        // A refused hide too.
        assertFalse(old.withSettings(hidden = true).restoringChoices(old).hidden)
    }
}

/** The menu of a conversation and the bell of its top bar. */
class ChatBellTest {
    private fun c() = ChatConversation("a", "team", "a")

    @Test
    fun `there is something to mark as read only with a message to read, or in a channel never opened`() {
        assertFalse(c().canBeRead)
        assertTrue(c().copy(unread = 1).canBeRead)
        assertTrue(c().copy(hasNew = true).canBeRead)
        assertTrue(c().copy(isNew = true).canBeRead)
        assertFalse(c().copy(unread = 2, mentioned = true, hasNew = true, isNew = true).read().canBeRead)
    }

    @Test
    fun `no bell in an open post, nor before the settings are known`() {
        assertTrue(bellShown(c(), null))
        assertFalse(bellShown(c(), "post1"))
        assertFalse(bellShown(null, null))
    }
}
