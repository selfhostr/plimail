package io.selfhostr.plimail.core.push

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * The features this app declares at `push.registerDevice` (specs/api/push.md#features): an install that did not declare
 * `chat` never gets a chat push. Each registration replaces the list.
 */
val PUSH_FEATURES: List<String> = listOf("chat")

/** The decrypted push of a team chat message (specs/api/push.md#chat-message). */
@Serializable
data class ChatMessagePayload(
    val v: Int,
    val type: String,
    /** `chat:<conversationId>`, the notification's identifier: a newer message of the conversation replaces the last. */
    val key: String = "",
    val conversationId: String,
    val messageId: String = "",
    val authorName: String = "",
    /** The team's name; for a direct message the author's name. */
    val conversationName: String = "",
    val mention: Boolean = false,
    /** Only when the install registered with previews. */
    val excerpt: String? = null,
) {
    companion object {
        private val json = Json { ignoreUnknownKeys = true }

        /** Null for anything else than a version 1 `chat_message`. */
        fun parse(plain: ByteArray): ChatMessagePayload? = try {
            json.decodeFromString(serializer(), plain.decodeToString()).takeIf { it.v == 1 && it.type == "chat_message" }
        } catch (e: IllegalArgumentException) {
            null
        }
    }
}

/**
 * What a chat notification says, before the wording: the conversation's name as title (the author's when it has none),
 * the excerpt as text. [Hidden][NotificationPreview.Hidden] shows « Nouveau message » alone and
 * [Sender][NotificationPreview.Sender] leaves the text out, as for new mail.
 */
data class ChatNotice(val title: String?, val text: String?, val author: String?) {
    companion object {
        fun of(p: ChatMessagePayload, preview: NotificationPreview = NotificationPreview.Full): ChatNotice {
            if (preview == NotificationPreview.Hidden) return ChatNotice(null, null, null)
            val title = p.conversationName.trim().ifEmpty { p.authorName.trim() }.takeIf { it.isNotEmpty() }
            val author = p.authorName.trim().takeIf { it.isNotEmpty() && it != title }
            val text = p.excerpt?.trim()?.takeIf { it.isNotEmpty() && preview == NotificationPreview.Full }
            return ChatNotice(title, text, author)
        }
    }
}

/** The extras of the notification's intent: the conversation to open (`MainActivity` reads them). */
const val EXTRA_OPEN_CHAT_ID = "io.selfhostr.plimail.extra.OPEN_CHAT_ID"
const val EXTRA_OPEN_CHAT_NAME = "io.selfhostr.plimail.extra.OPEN_CHAT_NAME"

/**
 * Chat messages as Android notifications, in the high-priority « Messagerie » channel: one per conversation (a newer
 * message replaces it, tagged `chat:<id>`), a tap opening the conversation.
 */
class ChatNotifier(private val context: Context) {
    fun show(payload: ChatMessagePayload, preview: NotificationPreview = NotificationPreview.Full) {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        ensureChannel()
        val notice = ChatNotice.of(payload, preview)
        val generic = context.getString(R.string.push_new_message)
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_mail)
            .setContentTitle(notice.title ?: generic)
            .setContentText(notice.text ?: if (notice.title != null) generic else null)
            .setSubText(notice.author)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(
                NotificationCompat.Builder(context, CHANNEL_ID).setSmallIcon(R.drawable.ic_stat_mail).setContentTitle(generic).build(),
            )
            .setAutoCancel(true)
            .setContentIntent(openIntent(payload.conversationId, notice.title.orEmpty()))
            .build()
        try {
            NotificationManagerCompat.from(context).notify(tag(payload.conversationId), ID_CHAT, notification)
        } catch (_: SecurityException) {
            // The permission was taken back between the check and here.
        }
    }

    private fun openIntent(conversationId: String, name: String): PendingIntent? {
        val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
        launch.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
        launch.putExtra(EXTRA_OPEN_CHAT_ID, conversationId)
        launch.putExtra(EXTRA_OPEN_CHAT_NAME, name)
        return PendingIntent.getActivity(
            context,
            conversationId.hashCode(),
            launch,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    private fun ensureChannel() {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val channel = NotificationChannel(CHANNEL_ID, context.getString(R.string.push_channel_chat), NotificationManager.IMPORTANCE_HIGH)
        channel.description = context.getString(R.string.push_channel_chat_description)
        // Creating it again only updates its name and description: the user's own settings of the channel stay.
        manager.createNotificationChannel(channel)
    }

    companion object {
        const val CHANNEL_ID = "chat_messages"
        private const val ID_CHAT = 3

        /** The notification's tag: one per conversation. */
        fun tag(conversationId: String) = "chat:$conversationId"
    }
}
