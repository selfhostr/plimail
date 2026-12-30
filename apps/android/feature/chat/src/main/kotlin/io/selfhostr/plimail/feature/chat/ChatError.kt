package io.selfhostr.plimail.feature.chat

import androidx.annotation.StringRes
import io.selfhostr.plimail.core.network.ApiException
import java.io.IOException

/** What went wrong, as one line; the server's English message is never shown as is. */
enum class ChatError(@StringRes val message: Int) {
    Network(R.string.chat_error_network),
    Load(R.string.chat_error_load),

    /** A change of notifications or of hiding that the server did not take. */
    Settings(R.string.chat_error_settings),

    /** `chat_not_found`: the conversation, or the whole chat, is gone for this user. */
    Gone(R.string.chat_error_gone),

    /** `chat_direct_closed`: the other person left the organisation. */
    DirectClosed(R.string.chat_error_direct_closed),
    Send(R.string.chat_error_send),

    /** The message before a correction had arrived: the corrected one waits for another tap. */
    EarlierSent(R.string.chat_error_earlier_sent),

    /** `chat_team_exists`: a group of that name is there already. */
    TeamExists(R.string.chat_error_team_exists),

    /** `chat_admin_required`: a route of the organisation's admins. */
    NotAdmin(R.string.chat_error_admin),

    /** `chat_team_manager_required`: only the group's creator or an organisation admin renames, empties or deletes it. */
    NotManager(R.string.chat_error_manager),
    TeamEdit(R.string.chat_error_team_edit),
    TeamDelete(R.string.chat_error_team_delete),
    Leave(R.string.chat_error_leave),
    DirectDelete(R.string.chat_error_direct_delete),

    /** `chat_admin_stays`: an organisation admin is in every channel. */
    AdminStays(R.string.chat_error_admin_stays),

    /** `chat_not_author` or `chat_message_webhook`: only the author changes their own message. */
    NotAuthor(R.string.chat_error_not_author),

    /** `chat_message_deleted`: the message was deleted meanwhile. */
    MessageDeleted(R.string.chat_error_message_deleted),

    /** `chat_message_empty`: a message with no file needs a text. */
    MessageEmpty(R.string.chat_error_message_empty),
    Edit(R.string.chat_error_edit),

    /** `chat_edit_conflict`: it was changed since the editor opened it; the typed text is kept. */
    EditConflict(R.string.chat_error_edit_conflict),
    Delete(R.string.chat_error_delete),
    PreviewRemove(R.string.chat_error_preview),
    Create(R.string.chat_error_create),
    React(R.string.chat_error_react),
    Attach(R.string.chat_error_attach),

    /** `chat_attachment_too_large`, or a file over the server's limit before it is sent. */
    TooLarge(R.string.chat_error_too_large),
    TooMany(R.string.chat_error_too_many),

    /** `chat_files_full` (413): the organisation has no room left for chat files; not a file over the limit, not retried. */
    FilesFull(R.string.chat_error_files_full),
    Open(R.string.chat_error_open),

    /** `chat_file_missing`: lost in a restore, seen from a thread read before it ([ChatAttachment.missing]). */
    FileMissing(R.string.chat_file_missing),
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

    /** `chat_reply_to_invalid`: the message being answered is gone; the text is kept, the answer is not one any more. */
    ReplyGone(R.string.chat_reply_gone),

    /** The original of a reply is not in its conversation any more (the page around it does not hold it). */
    OriginalGone(R.string.chat_reply_original_gone),
}

/** What is said when [this] did not work. */
internal val ConversationEnd.failure: ChatError
    get() = when (this) {
        ConversationEnd.Leave -> ChatError.Leave
        ConversationEnd.Delete -> ChatError.TeamDelete
        ConversationEnd.DeleteDirect -> ChatError.DirectDelete
    }

/** See [ChatError.EarlierSent]. */
internal class EarlierSent : Exception()

internal fun Throwable.toChatError(fallback: ChatError): ChatError {
    if (this is EarlierSent) return ChatError.EarlierSent
    if (this is IOException) return ChatError.Network
    if (this !is ApiException) return fallback
    return when {
        payload?.code == "chat_direct_closed" -> ChatError.DirectClosed
        payload?.code == "chat_voice_invalid" || payload?.code == "chat_voice_type" -> ChatError.VoiceSend
        payload?.code == "chat_not_found" -> ChatError.Gone
        payload?.code == "chat_team_exists" -> ChatError.TeamExists
        payload?.code == "chat_admin_required" -> ChatError.NotAdmin
        payload?.code == "chat_admin_stays" -> ChatError.AdminStays
        payload?.code == "chat_team_manager_required" -> ChatError.NotManager
        payload?.code == "chat_not_author" || payload?.code == "chat_message_webhook" -> ChatError.NotAuthor
        payload?.code == "chat_edit_conflict" -> ChatError.EditConflict
        payload?.code == "chat_message_deleted" -> ChatError.MessageDeleted
        payload?.code == "chat_message_empty" -> ChatError.MessageEmpty
        payload?.code == "chat_reply_to_invalid" || payload?.code == "chat_reply_in_posts" -> ChatError.ReplyGone
        payload?.code == "chat_files_full" -> ChatError.FilesFull
        payload?.code == "chat_file_missing" -> ChatError.FileMissing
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
