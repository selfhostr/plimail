package io.selfhostr.plimail.feature.chat

import androidx.annotation.StringRes

/** What the confirmation of a delete says, with the web's words. */
internal sealed interface ChatDeletePrompt {
    @get:StringRes
    val title: Int

    /** A message of an ordinary channel. */
    data object Message : ChatDeletePrompt {
        override val title = R.string.chat_delete_title
    }

    /** A post of a posts channel: the author's own, or a webhook's for the person who made it. */
    data object Post : ChatDeletePrompt {
        override val title = R.string.chat_delete_post_title
    }

    /** A post that a manager deletes: its live replies ([replies]) go with it. */
    data class PostWithReplies(val replies: Int) : ChatDeletePrompt {
        override val title = R.string.chat_delete_post_title
    }

    /** A reply of a posts channel. */
    data object Reply : ChatDeletePrompt {
        override val title = R.string.chat_delete_reply_title
    }
}

/**
 * Who may delete which message: what the server decides (`chat.deleteMessage`), asked in advance so that the menu only
 * offers what will work. The server stays the judge: a refusal is shown as an error. Pure, so unit tested.
 */
internal object ChatDeleteRights {
    private fun ChatConversation.botChannel(botChannelId: String?) = botChannelId != null && botChannelId == id

    /**
     * Whether the webhooks of [conversation] have to be read: a team that is not the bot channel, for someone who does
     * not manage it (a manager needs no list), and only where a webhook's message can be on screen.
     */
    fun needsWebhooks(conversation: ChatConversation?, botChannelId: String?, userId: String?, isAdmin: Boolean, messages: List<ChatMessage>): Boolean {
        if (conversation == null || !conversation.isTeam || conversation.botChannel(botChannelId) || conversation.canBeManaged(userId, isAdmin)) return false
        return conversation.posts || messages.any { it.webhook }
    }

    /**
     * The confirmation for deleting [message], null when the user may not. [mineWebhooks] holds the ids of the webhooks
     * the user made; [loadedReplies] the replies of the post that are on the phone.
     */
    fun prompt(
        message: ChatMessage,
        conversation: ChatConversation?,
        botChannelId: String?,
        userId: String?,
        isAdmin: Boolean,
        mineWebhooks: Set<String>,
        loadedReplies: Int,
    ): ChatDeletePrompt? {
        if (message.deleted || message.fromBot) return null
        val team = conversation != null && conversation.isTeam && !conversation.botChannel(botChannelId)
        val manager = team && conversation!!.canBeManaged(userId, isAdmin)
        val inPosts = team && conversation!!.posts
        val allowed = if (message.webhook) {
            // A webhook's message: teams only, never the bot channel; a manager, or the person who made the webhook.
            team && (manager || message.webhookId?.let { it in mineWebhooks } == true)
        } else {
            val author = message.authorId != null && message.authorId == userId
            // A manager may also delete anyone's post or reply, in a posts channel only.
            author || (inPosts && manager)
        }
        if (!allowed) return null
        if (!inPosts) return ChatDeletePrompt.Message
        if (message.parentId != null) return ChatDeletePrompt.Reply
        return if (manager) ChatDeletePrompt.PostWithReplies(loadedReplies) else ChatDeletePrompt.Post
    }
}
