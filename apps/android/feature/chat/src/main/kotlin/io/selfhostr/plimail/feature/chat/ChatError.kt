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

    /** `chat_admin_required`: a route of the organisation's admins. */
    NotAdmin(R.string.chat_error_admin),

    /** `chat_team_manager_required`: only the group's creator or an organisation admin renames, empties or deletes it. */
    NotManager(R.string.chat_error_manager),
    TeamEdit(R.string.chat_error_team_edit),
    TeamDelete(R.string.chat_error_team_delete),

    /** `chat_not_author` or `chat_message_webhook`: only the author changes their own message. */
    NotAuthor(R.string.chat_error_not_author),

    /** `chat_message_deleted`: the message was deleted meanwhile. */
    MessageDeleted(R.string.chat_error_message_deleted),

    /** `chat_message_empty`: a message with no file needs a text. */
    MessageEmpty(R.string.chat_error_message_empty),
    Edit(R.string.chat_error_edit),
    Delete(R.string.chat_error_delete),
    StatusTooLong(R.string.chat_error_status_too_long),
    StatusEmoji(R.string.chat_error_status_emoji),
    StatusEmpty(R.string.chat_error_status_empty),
    StatusExpired(R.string.chat_error_status_expired),
    StatusTooFar(R.string.chat_error_status_too_far),
    JobTooLong(R.string.chat_error_job_too_long),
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

    /** The note could not be sent (`chat_voice_invalid`, `chat_voice_type`, or anything else). */
    VoiceSend(R.string.voice_upload_failed),

    /** `ai_disabled`, `ai_not_configured`: the assistant is off for this user. */
    SummaryDisabled(R.string.voice_summary_disabled),

    /** `ai_quota`. */
    SummaryQuota(R.string.voice_summary_quota),
    Summary(R.string.voice_summary_failed),
}

internal fun Throwable.toChatError(fallback: ChatError): ChatError {
    if (this is IOException) return ChatError.Network
    if (this !is ApiException) return fallback
    return when {
        payload?.code == "chat_direct_closed" -> ChatError.DirectClosed
        payload?.code == "chat_voice_invalid" || payload?.code == "chat_voice_type" -> ChatError.VoiceSend
        payload?.code == "chat_not_found" -> ChatError.Gone
        payload?.code == "chat_team_exists" -> ChatError.TeamExists
        payload?.code == "chat_admin_required" -> ChatError.NotAdmin
        payload?.code == "chat_team_manager_required" -> ChatError.NotManager
        payload?.code == "chat_not_author" || payload?.code == "chat_message_webhook" -> ChatError.NotAuthor
        payload?.code == "chat_message_deleted" -> ChatError.MessageDeleted
        payload?.code == "chat_message_empty" -> ChatError.MessageEmpty
        payload?.code == "chat_status_too_long" -> ChatError.StatusTooLong
        payload?.code == "chat_status_emoji_invalid" -> ChatError.StatusEmoji
        payload?.code == "chat_status_empty" -> ChatError.StatusEmpty
        payload?.code == "chat_status_expired" -> ChatError.StatusExpired
        payload?.code == "chat_status_expiry_too_far" -> ChatError.StatusTooFar
        payload?.code == "chat_job_title_too_long" -> ChatError.JobTooLong
        // 413 also answers a full upload store (`chat_attachment_storage_full`): that is not a file over the limit.
        payload?.code == "chat_attachment_storage_full" -> fallback
        payload?.code == "ai_disabled" || payload?.code == "ai_not_configured" -> ChatError.SummaryDisabled
        payload?.code == "ai_quota" -> ChatError.SummaryQuota
        payload?.code == "chat_attachment_too_large" || status == 413 -> ChatError.TooLarge
        else -> fallback
    }
}

/** Whether the server says this user has no chat (they left the organisation since the screen opened). */
internal fun Throwable.isChatGone(): Boolean = this is ApiException && payload?.code == "chat_not_found"
