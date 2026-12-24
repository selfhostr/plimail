package io.selfhostr.plimail.core.push

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** The decrypted push for new mail (specs/api/push.md#payload). */
@Serializable
data class NewMailPayload(
    val v: Int,
    val type: String,
    val accountId: String,
    val folder: String,
    val count: Int,
    val messageId: String,
    val unreadCount: Int? = null,
    /** Only when the install registered with previews. */
    val from: String? = null,
    val subject: String? = null,
) {
    companion object {
        private val json = Json { ignoreUnknownKeys = true }

        /** Null for anything else than a version 1 `new_mail` (a later payload this app does not know). */
        fun parse(plain: ByteArray): NewMailPayload? = try {
            json.decodeFromString(serializer(), plain.decodeToString()).takeIf { it.v == 1 && it.type == "new_mail" }
        } catch (e: IllegalArgumentException) {
            null
        }
    }
}

/** Told of each new-mail push, shown or not. Must return at once. */
fun interface NewMailListener {
    fun newMail(payload: NewMailPayload)
}

/**
 * What the notification says, before the wording: the sender as title when the push carries it, else the
 * count ("Nouveau message", "3 nouveaux messages"); the subject as text when there is one.
 */
data class MailNotice(val sender: String?, val count: Int, val subject: String?) {
    companion object {
        /** [preview] leaves out what the user chose not to show, whatever the push carries. */
        fun of(p: NewMailPayload, preview: NotificationPreview = NotificationPreview.Full) = MailNotice(
            sender = p.from?.trim()?.takeIf { it.isNotEmpty() && preview != NotificationPreview.Hidden },
            count = p.count.coerceAtLeast(1),
            subject = p.subject?.trim()?.takeIf { it.isNotEmpty() && preview == NotificationPreview.Full },
        )
    }
}

/** The extra of the notification's intent: the message to open (`MainActivity` reads it). */
const val EXTRA_OPEN_MESSAGE_ID = "io.selfhostr.plimail.extra.OPEN_MESSAGE_ID"
