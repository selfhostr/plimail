package io.selfhostr.plimail.feature.chat

import kotlinx.serialization.KSerializer
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.intOrNull
import java.net.URI

// The cards of the links of a message (specs/api/chat.md#link-previews): what a page says about itself, written by a
// stranger, so shown as plain text; its picture comes from this instance only. Everything that decides what is shown
// is here, for the JVM tests: a malformed entry is dropped (no card, no error), the picture's place is known before
// it loads.

/** The picture of a card: [src] is the path of `chat.previewImage` on this instance, never an address. */
data class ChatPreviewImage(val src: String, val width: Int, val height: Int, val large: Boolean)

data class ChatLinkPreview(
    val id: String,
    /** What the card opens: http or https only. */
    val url: String,
    val siteName: String,
    val title: String,
    val description: String?,
    val video: Boolean,
    val image: ChatPreviewImage?,
) {
    /** What a screen reader says for the whole card: the site and the title. */
    val spoken: String get() = if (siteName.isEmpty()) title else "$siteName, $title"
}

internal object ChatLinkPreviewRules {
    private const val URL_MAX = 2000

    /** Only http and https open, as the app opens its other links; a host is needed. */
    fun opens(url: String): Boolean {
        if (url.length > URL_MAX) return false
        val uri = try {
            URI(url)
        } catch (_: Exception) {
            return false
        }
        val scheme = uri.scheme?.lowercase()
        return (scheme == "http" || scheme == "https") && !uri.host.isNullOrEmpty()
    }

    /** Whether [text] is a link and nothing else. */
    fun isOnlyLink(text: String): Boolean = text.trim().let { t -> t.none { it.isWhitespace() } && opens(t) }

    /** A path on this instance: one slash at the start, no host, no scheme. */
    fun isOwnPath(path: String): Boolean =
        path.startsWith("/") && !path.startsWith("//") && !path.contains("://") && !path.contains('\\')

    private fun JsonObject.text(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

    private fun JsonObject.flag(key: String): Boolean? = (this[key] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull

    private fun JsonObject.number(key: String): Int? = (this[key] as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull

    private fun image(element: JsonElement?): ChatPreviewImage? {
        val o = element as? JsonObject ?: return null
        val src = o.text("src") ?: return null
        val width = o.number("width") ?: return null
        val height = o.number("height") ?: return null
        // A picture that is not usable leaves a card without one.
        if (!isOwnPath(src) || width <= 0 || height <= 0) return null
        return ChatPreviewImage(src, width, height, o.flag("large") ?: false)
    }

    /** One entry, or null when it cannot be shown. */
    fun parseEntry(element: JsonElement): ChatLinkPreview? {
        val o = element as? JsonObject ?: return null
        val id = o.text("id")?.takeIf { it.isNotEmpty() } ?: return null
        val url = o.text("url") ?: return null
        val title = o.text("title")?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        if (!opens(url)) return null
        return ChatLinkPreview(
            id = id,
            url = url,
            siteName = o.text("siteName")?.trim().orEmpty(),
            title = title,
            description = o.text("description")?.trim()?.takeIf { it.isNotEmpty() },
            video = o.flag("video") ?: false,
            image = image(o["image"]),
        )
    }

    /** The `previews` of a message: absent, null or not a list is no card; a bad entry costs only itself. */
    fun parse(element: JsonElement?): List<ChatLinkPreview> =
        (element as? JsonArray)?.mapNotNull { parseEntry(it) } ?: emptyList()

    /** Whether the user may take the cards off [message]: its author only (never a bot's, a webhook's or a deleted one). */
    fun canRemove(message: ChatMessage, myId: String?): Boolean =
        message.previews.isNotEmpty() && !message.deleted && !message.webhook && message.botId == null &&
            message.authorId != null && message.authorId == myId
}

/** How a card is drawn, decided from the data: the picture's room is fixed by its size, so nothing jumps when it loads. */
internal sealed interface ChatLinkPreviewLayout {
    /** No picture (none, unusable, or one that failed to load). */
    data object TextOnly : ChatLinkPreviewLayout

    /** A picture across the card at this width/height [aspect]; a video is cropped to 16:9 and gets a play mark. */
    data class Large(val aspect: Float, val video: Boolean) : ChatLinkPreviewLayout

    /** A small picture beside the text. */
    data object Thumbnail : ChatLinkPreviewLayout

    companion object {
        const val THUMBNAIL_DP = 72

        /** The ratios a card's picture may take: a very tall or very wide one is cropped into this range. */
        val ASPECTS = 0.5f..2.5f

        fun of(preview: ChatLinkPreview, imageFailed: Boolean = false): ChatLinkPreviewLayout {
            val image = preview.image
            if (image == null || imageFailed) return TextOnly
            if (!image.large) return Thumbnail
            if (preview.video) return Large(16f / 9f, video = true)
            val ratio = image.width.toFloat() / image.height
            return Large(ratio.coerceIn(ASPECTS.start, ASPECTS.endInclusive), video = false)
        }
    }
}

/** `previews` read leniently: the key may be absent or odd on any server, and one bad card never loses the message. */
object LinkPreviewsSerializer : KSerializer<List<ChatLinkPreview>> {
    private val element = JsonElement.serializer()
    override val descriptor: SerialDescriptor = element.descriptor

    override fun deserialize(decoder: Decoder): List<ChatLinkPreview> = ChatLinkPreviewRules.parse(element.deserialize(decoder))

    // Cards are only read from the server, never sent.
    override fun serialize(encoder: Encoder, value: List<ChatLinkPreview>) = element.serialize(encoder, JsonNull)
}
