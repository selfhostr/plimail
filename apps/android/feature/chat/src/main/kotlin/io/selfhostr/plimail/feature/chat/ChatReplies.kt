package io.selfhostr.plimail.feature.chat

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject

// Replies (specs/api/chat.md#replies): the message a message answers, `ChatMessage.replyTo`, and the quote older apps
// wrote in the text. A port of the web's `chatReply.ts` of the contract and of the reply part of its `model.ts`.

/**
 * The message another one answers, as it is now (read from the original each time, never copied). [excerpt] is the
 * start of its text on one line, empty when it has none ([attachment] `file` or `voice` then says what to name) and
 * always empty once it is [deleted]. [seq] opens it in its place (`chat.messages?around=`).
 */
@Serializable
data class ChatReplyTo(
    val id: String,
    val seq: String,
    val authorId: String? = null,
    val authorName: String = "",
    val botId: String? = null,
    val excerpt: String = "",
    val attachment: String? = null,
    val deleted: Boolean = false,
)

/**
 * `replyTo` as the wire has it: absent (a server that knows no replies, [Unknown]), `null` (it answers nothing: the
 * property of [ChatMessage] is null) or set ([To]). The first and the second are told apart because a server without
 * replies makes « Répondre » write the older quote. [None] is an object the phone cannot read.
 */
sealed interface ReplyField {
    data object Unknown : ReplyField
    data object None : ReplyField
    data class To(val reply: ChatReplyTo) : ReplyField
}

object ReplyFieldSerializer : KSerializer<ReplyField> {
    private val element = JsonElement.serializer()
    override val descriptor: SerialDescriptor = element.descriptor

    private val json = Json { ignoreUnknownKeys = true }

    override fun deserialize(decoder: Decoder): ReplyField {
        val value = element.deserialize(decoder)
        if (value !is JsonObject) return ReplyField.None
        // A reply the phone cannot read is not a reason to lose the message.
        return runCatching { ReplyField.To(json.decodeFromJsonElement(ChatReplyTo.serializer(), value)) }.getOrDefault(ReplyField.None)
    }

    // Replies are only read from the server: a message is sent with `replyTo` as an id.
    override fun serialize(encoder: Encoder, value: ReplyField) = element.serialize(encoder, JsonNull)
}

/** The quote an older app put at the start of an answer: `> Name: first line`, a blank line, then the answer. */
internal data class LegacyQuote(val authorName: String, val excerpt: String, val text: String, val prefix: String)

internal object ChatReplies {
    private val legacy = Regex("""\A> ([^\n]{1,200}?): ([^\n]*)\n[ \t]*\n[\s\u00A0\uFEFF\u2028\u2029]*""")
    private const val LEGACY_QUOTE_MAX = 120
    const val EXCERPT_MAX = 140

    /** The quote a text starts with and what follows it; null: an ordinary text. */
    fun splitLegacyQuote(text: String): LegacyQuote? {
        val m = legacy.find(text) ?: return null
        if (m.value.length >= text.length) return null
        return LegacyQuote(m.groupValues[1], m.groupValues[2].trim(), text.substring(m.value.length), m.value)
    }

    /** The first non-blank line of [text], cut as the quote cuts it. */
    private fun quoteLine(text: String): String {
        val first = text.lineSequence().firstOrNull { it.isNotBlank() }.orEmpty()
        val short = if (first.length > LEGACY_QUOTE_MAX) first.take(LEGACY_QUOTE_MAX) + "…" else first
        return short.trim()
    }

    /** Whether [quote] was made from this message: same author, same first line, cut as it was. */
    fun isLegacyQuoteOf(quote: LegacyQuote, message: ChatMessage): Boolean =
        message.authorName == quote.authorName && quoteLine(message.text) == quote.excerpt

    /**
     * The older quote [message] starts with, for a message a person wrote in an ordinary conversation. The screens of a
     * posts channel do not ask: there `>` is Markdown.
     */
    fun legacyQuoteIn(message: ChatMessage): LegacyQuote? =
        if (message.replyTo != null || message.webhook || message.fromBot || message.deleted) null else splitLegacyQuote(message.text)

    /** What « Répondre » puts at the start of the field on a server that knows no replies: the older quote. */
    fun legacyQuoteFor(message: ChatMessage): String = "> ${message.authorName}: ${quoteLine(message.text)}\n\n"

    /** What a reply shows of the message it answers. [seq] null: which message it was is not known (an old quote not found). */
    data class Shown(
        val seq: String?,
        val authorId: String?,
        val authorName: String,
        val botId: String?,
        val excerpt: String,
        val attachment: String?,
        val deleted: Boolean,
    )

    fun shown(to: ChatReplyTo) = Shown(to.seq, to.authorId, to.authorName, to.botId, to.excerpt, to.attachment, to.deleted)

    /** What a reply to [m] shows of it, before the server says so: for the bar above the field, and for the old quotes. */
    fun shownAsOriginal(m: ChatMessage): Shown {
        val own = legacyQuoteIn(m)?.text ?: m.text
        val text = ChatMarkdown.plainText(m.gifs.fold(own) { acc, g -> acc.replace(g.url, "") })
        val excerpt = text.ifEmpty { if (m.gifs.isNotEmpty()) "GIF" else m.card?.title.orEmpty() }.let {
            if (it.length > EXCERPT_MAX) it.take(EXCERPT_MAX) + "…" else it
        }
        val file = m.attachments.firstOrNull()
        return Shown(
            seq = m.seq,
            authorId = m.authorId,
            authorName = m.authorName,
            botId = m.botId,
            excerpt = if (m.deleted) "" else excerpt,
            attachment = if (m.deleted || excerpt.isNotEmpty() || file == null) null else if (file.voice != null) "voice" else "file",
            deleted = m.deleted,
        )
    }

    /**
     * What [m] answers, null for an ordinary message. An old quote (only when [legacyQuotes]: not in a posts channel)
     * is looked for among [messages]; not there, it is shown as it was written, without a way to it.
     */
    fun repliedTo(m: ChatMessage, messages: List<ChatMessage>, members: Collection<ChatMember>, legacyQuotes: Boolean): Shown? {
        if (m.deleted) return null
        m.replyTo?.let { return shown(it) }
        if (!legacyQuotes) return null
        val quote = legacyQuoteIn(m) ?: return null
        val original = messages.lastOrNull { it.order < m.order && !it.deleted && isLegacyQuoteOf(quote, it) }
        if (original != null) return shownAsOriginal(original)
        val author = members.firstOrNull { it.label == quote.authorName }
        return Shown(null, author?.id, quote.authorName, null, ChatMarkdown.plainText(quote.excerpt), null, false)
    }

    /** [messages] with [quote] as the `replyTo` of every one whose `replyTo.id` is `quote.id` (an edit or a delete of the original). */
    fun applyQuote(messages: List<ChatMessage>, quote: ChatReplyTo): List<ChatMessage> =
        if (messages.none { it.replyTo?.id == quote.id }) messages
        else messages.map { if (it.replyTo?.id == quote.id) it.copy(replyField = ReplyField.To(quote)) else it }

    /** The quote of a frame (raw JSON), null when it does not read. */
    fun parseQuote(json: String): ChatReplyTo? =
        runCatching { Json { ignoreUnknownKeys = true }.decodeFromString(ChatReplyTo.serializer(), json) }.getOrNull()

    /** Whether a message in a posts channel or one that is deleted may be answered: neither. */
    fun canReplyTo(message: ChatMessage, inPostsChannel: Boolean): Boolean = !inPostsChannel && !message.deleted
}
