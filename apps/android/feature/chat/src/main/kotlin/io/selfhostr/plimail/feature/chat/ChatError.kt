package io.selfhostr.plimail.feature.chat

import androidx.annotation.StringRes
import io.selfhostr.plimail.core.network.ApiException
import java.io.IOException

/** What went wrong, as one line; the server's English message is never shown as is. */
enum class ChatError(@StringRes val message: Int) {
    Network(R.string.chat_error_network),
    Load(R.string.chat_error_load),

    /** `chat_not_found`: the conversation, or the whole chat, is gone for this user. */
    Gone(R.string.chat_error_gone),

    /** `chat_direct_closed`: the other person left the organisation. */
    DirectClosed(R.string.chat_error_direct_closed),
    Send(R.string.chat_error_send),

    /** `chat_team_exists`: a group of that name is there already. */
    TeamExists(R.string.chat_error_team_exists),

    /** `chat_admin_required`: only an organisation admin creates a group. */
    NotAdmin(R.string.chat_error_admin),
    Create(R.string.chat_error_create),
    React(R.string.chat_error_react),
    Attach(R.string.chat_error_attach),

    /** `chat_attachment_too_large`, or a file over the server's limit before it is sent. */
    TooLarge(R.string.chat_error_too_large),
    TooMany(R.string.chat_error_too_many),
    Open(R.string.chat_error_open),
    Gifs(R.string.chat_error_gifs),
    Profile(R.string.chat_error_profile),
    Photo(R.string.chat_error_photo),
}

internal fun Throwable.toChatError(fallback: ChatError): ChatError {
    if (this is IOException) return ChatError.Network
    if (this !is ApiException) return fallback
    return when {
        payload?.code == "chat_direct_closed" -> ChatError.DirectClosed
        payload?.code == "chat_not_found" -> ChatError.Gone
        payload?.code == "chat_team_exists" -> ChatError.TeamExists
        payload?.code == "chat_admin_required" -> ChatError.NotAdmin
        // 413 also answers a full upload store (`chat_attachment_storage_full`): that is not a file over the limit.
        payload?.code == "chat_attachment_storage_full" -> fallback
        payload?.code == "chat_attachment_too_large" || status == 413 -> ChatError.TooLarge
        else -> fallback
    }
}

/** Whether the server says this user has no chat (they left the organisation since the screen opened). */
internal fun Throwable.isChatGone(): Boolean = this is ApiException && payload?.code == "chat_not_found"
