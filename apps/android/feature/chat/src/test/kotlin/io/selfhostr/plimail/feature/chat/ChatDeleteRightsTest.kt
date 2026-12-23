package io.selfhostr.plimail.feature.chat

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ChatDeleteRightsTest {
    private val me = "u-me"
    private val other = "u-other"

    private fun team(posts: Boolean = false, creator: String? = other) =
        ChatConversation(id = "c1", kind = "team", name = "t", createdBy = creator, posts = posts)

    private val direct = ChatConversation(id = "d1", kind = "direct", name = "d")

    private fun message(author: String? = other, webhookId: String? = null, parent: String? = null, id: String = "m1", deleted: Boolean = false) =
        ChatMessage(
            id = id, seq = "1", conversationId = "c1", authorId = author, authorName = "x", webhookId = webhookId,
            webhook = webhookId != null, text = "t", createdAt = "2026-12-23T00:00:00Z", parentId = parent,
            deletedAt = if (deleted) "2026-12-23T01:00:00Z" else null,
        )

    private fun prompt(
        m: ChatMessage,
        c: ChatConversation? = team(),
        admin: Boolean = false,
        mine: Set<String> = emptySet(),
        replies: Int = 0,
        botChannel: String? = null,
    ) = ChatDeleteRights.prompt(m, c, botChannel, me, admin, mine, replies)

    @Test
    fun `an author deletes their own message, never another person's in an ordinary channel`() {
        assertEquals(ChatDeletePrompt.Message, prompt(message(author = me)))
        assertNull(prompt(message(author = other)))
        // Even a manager has no such right outside a posts channel.
        assertNull(prompt(message(author = other), admin = true))
        assertNull(prompt(message(author = other), team(creator = me)))
    }

    @Test
    fun `a manager deletes a webhook's message, the maker of the webhook too, anyone else not`() {
        val hook = message(author = null, webhookId = "w1")
        assertEquals(ChatDeletePrompt.Message, prompt(hook, admin = true))
        assertEquals(ChatDeletePrompt.Message, prompt(hook, team(creator = me)))
        assertEquals(ChatDeletePrompt.Message, prompt(hook, mine = setOf("w1")))
        assertNull(prompt(hook))
        assertNull(prompt(hook, mine = setOf("w2")))
    }

    @Test
    fun `never in the bot channel for a webhook, nor in a direct message`() {
        val hook = message(author = null, webhookId = "w1")
        assertNull(prompt(hook, admin = true, botChannel = "c1"))
        assertNull(prompt(hook, direct, admin = true, mine = setOf("w1")))
        assertNull(prompt(message(author = other), team(posts = true), admin = true, botChannel = "c1"))
        assertNull(prompt(message(author = other), direct, admin = true))
        assertEquals(ChatDeletePrompt.Message, prompt(message(author = me), direct))
    }

    @Test
    fun `in a posts channel a manager deletes anyone's post or reply, a post with its replies`() {
        val posts = team(posts = true)
        assertEquals(ChatDeletePrompt.PostWithReplies(3), prompt(message(author = other), posts, admin = true, replies = 3))
        assertEquals(ChatDeletePrompt.PostWithReplies(0), prompt(message(author = other), team(posts = true, creator = me)))
        assertEquals(ChatDeletePrompt.Reply, prompt(message(author = other, parent = "p"), posts, admin = true))
        // A webhook's post: a manager takes its replies with it.
        assertEquals(ChatDeletePrompt.PostWithReplies(2), prompt(message(author = null, webhookId = "w1"), posts, admin = true, replies = 2))
    }

    @Test
    fun `in a posts channel an author who is no manager deletes only their own, the replies of others stay`() {
        val posts = team(posts = true)
        assertEquals(ChatDeletePrompt.Post, prompt(message(author = me), posts, replies = 4))
        assertEquals(ChatDeletePrompt.Reply, prompt(message(author = me, parent = "p"), posts))
        assertNull(prompt(message(author = other), posts))
        // The maker of a webhook deletes its post alone.
        assertEquals(ChatDeletePrompt.Post, prompt(message(author = null, webhookId = "w1"), posts, mine = setOf("w1"), replies = 5))
    }

    @Test
    fun `a deleted message, and a bot's, offers nothing`() {
        assertNull(prompt(message(author = me, deleted = true)))
        val bot = message(author = null).copy(botId = "b1")
        assertNull(prompt(bot, admin = true))
    }

    @Test
    fun `webhooks are read only where a webhook's message can be seen by someone who is no manager`() {
        val hook = message(author = null, webhookId = "w1")
        val plain = message(author = other)
        assertTrue(ChatDeleteRights.needsWebhooks(team(), null, me, false, listOf(plain, hook)))
        assertFalse(ChatDeleteRights.needsWebhooks(team(), null, me, false, listOf(plain)))
        assertTrue(ChatDeleteRights.needsWebhooks(team(posts = true), null, me, false, listOf(plain)))
        assertFalse(ChatDeleteRights.needsWebhooks(team(), null, me, true, listOf(hook)))
        assertFalse(ChatDeleteRights.needsWebhooks(team(creator = me), null, me, false, listOf(hook)))
        assertFalse(ChatDeleteRights.needsWebhooks(team(), "c1", me, false, listOf(hook)))
        assertFalse(ChatDeleteRights.needsWebhooks(direct, null, me, false, listOf(hook)))
        assertFalse(ChatDeleteRights.needsWebhooks(null, null, me, false, listOf(hook)))
    }
}
