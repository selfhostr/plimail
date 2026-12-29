package io.selfhostr.plimail.feature.chat

import kotlinx.serialization.Serializable

// Bots of the team chat (specs/api/chat-bots.md): programs the organisation runs, that take commands in its bot channel
// and may play sound in a voice room. The app only reads them: creating or changing a bot is the web's.

@Serializable
data class ChatBotCommand(
    /** Without the prefix, lower case. */
    val name: String,
    val description: String = "",
    /** What follows the name, for the help: `<link or search>`. */
    val usage: String? = null,
)

@Serializable
data class ChatBot(
    val id: String,
    val name: String,
    /** One or two characters that start every command. */
    val prefix: String,
    val commands: List<ChatBotCommand> = emptyList(),
    /** The bot spoke to the server in the last minute. */
    val online: Boolean = false,
    val enabled: Boolean = true,
)

/** `chat.bots`: the bots by name, and the bot channel (null: none yet, or the caller is not in it). */
@Serializable
internal data class ChatBotList(val bots: List<ChatBot> = emptyList(), val channelId: String? = null)

/**
 * The bots as the list shows them, each a person by its own name. They share one conversation, the bot channel, which each
 * opens; what waits in it is said once, on the first. The channel itself when its bots are not known.
 */
internal fun botRows(channels: List<ConversationRow>, bots: List<ChatBot>): List<ConversationRow> {
    val enabled = bots.filter { it.enabled }
    val channel = channels.firstOrNull() ?: return emptyList()
    if (enabled.isEmpty()) return channels
    return enabled.mapIndexed { i, bot ->
        val named = channel.conversation.copy(name = bot.name)
        if (i == 0) ConversationRow(named, channel.preview, bot)
        else ConversationRow(named.read().copy(lastMessage = null, lastMessageAt = null), "", bot)
    }
}

/** A command of a bot found in a text. */
data class ChatBotMatch(val bot: ChatBot, val command: ChatBotCommand)

/** One line of the completion: what is typed to run the command, and what it does. */
data class ChatBotSuggestion(val bot: ChatBot, val command: ChatBotCommand) {
    /** `!play`. */
    val token: String get() = bot.prefix + command.name

    /** What goes in the field when it is chosen: the command and a space. */
    val insertion: String get() = "$token "

    /** `!play <link or search>`. */
    val title: String get() = command.usage?.let { "$token $it" } ?: token
}

/** The rules the web and the iPhone share: which text is a command, and what the completion offers. */
internal object ChatBotRules {
    /** The most lines of the completion. */
    const val SUGGESTION_LIMIT = 8

    /**
     * The command a text starts with, when it is one of an enabled bot (`!play https://...`): the first word is the
     * prefix then the name of a known command, in any case. A word that only looks like one is not a command.
     */
    fun command(text: String, bots: List<ChatBot>): ChatBotMatch? {
        val word = text.trimStart().takeWhile { !it.isWhitespace() }.lowercase()
        if (word.isEmpty()) return null
        var best: ChatBotMatch? = null
        for (bot in bots) {
            if (!bot.enabled || bot.prefix.isEmpty() || !word.startsWith(bot.prefix)) continue
            val name = word.removePrefix(bot.prefix)
            if (name.isEmpty()) continue
            val command = bot.commands.firstOrNull { it.name == name } ?: continue
            // The longest prefix wins when one is the start of another (`-` and `--`).
            if (best == null || bot.prefix.length > best.bot.prefix.length) best = ChatBotMatch(bot, command)
        }
        return best
    }

    /**
     * The completion of a text that is only the start of a first word: the prefix of a bot, then letters of a command.
     * Nothing once a space is typed, or for a text that does not start with a prefix.
     */
    fun suggestions(text: String, bots: List<ChatBot>): List<ChatBotSuggestion> {
        val start = text.trimStart(' ')
        if (start.isEmpty() || start.any { it.isWhitespace() }) return emptyList()
        val typed = start.lowercase()
        val found = ArrayList<ChatBotSuggestion>()
        for (bot in bots) {
            if (!bot.enabled || bot.prefix.isEmpty()) continue
            val rest = when {
                typed.startsWith(bot.prefix) -> typed.removePrefix(bot.prefix)
                bot.prefix.startsWith(typed) -> ""
                else -> continue
            }
            bot.commands.filter { it.name.startsWith(rest) }.mapTo(found) { ChatBotSuggestion(bot, it) }
        }
        // A command typed in full and nothing else to say about it needs no list.
        if (found.size == 1 && found[0].token == typed) return emptyList()
        return found.take(SUGGESTION_LIMIT)
    }

    /** An address the app opens: https, with a host, no blank. */
    fun isHttpsLink(url: String): Boolean = io.selfhostr.plimail.feature.rooms.isHttpsLink(url)

    private val LINK = Regex("""https://[^\s<>"]+""", RegexOption.IGNORE_CASE)

    /** The https links of a text, with where each starts and ends (trailing punctuation left out). */
    fun links(text: String): List<IntRange> = LINK.findAll(text).mapNotNull { m ->
        val trimmed = m.value.trimEnd('.', ',', ';', ':', '!', '?', ')', ']', '\'')
        if (trimmed.isNotEmpty() && isHttpsLink(trimmed)) m.range.first until m.range.first + trimmed.length else null
    }.toList()
}

/**
 * The text typed in a conversation that the user chose to leave there and take to the bot channel: kept until the
 * channel's thread opens and takes it (process memory only, like a draft).
 */
internal object ChatCarriedDrafts {
    private val drafts = HashMap<String, String>()

    @Synchronized
    fun carry(conversationId: String, text: String) {
        drafts[conversationId] = text
    }

    @Synchronized
    fun take(conversationId: String): String? = drafts.remove(conversationId)
}
