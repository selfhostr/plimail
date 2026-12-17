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
}

internal fun Throwable.toChatError(fallback: ChatError): ChatError {
    if (this is IOException) return ChatError.Network
    if (this !is ApiException) return fallback
    return when {
        payload?.code == "chat_direct_closed" -> ChatError.DirectClosed
        payload?.code == "chat_not_found" -> ChatError.Gone
        else -> fallback
    }
}

/** Whether the server says this user has no chat (they left the organisation since the screen opened). */
internal fun Throwable.isChatGone(): Boolean = this is ApiException && payload?.code == "chat_not_found"
