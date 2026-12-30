package io.selfhostr.plimail.feature.chat

import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import io.selfhostr.plimail.core.designsystem.PlimailTheme

// Marking unread, leaving and deleting (specs/api/chat.md: chat.markUnread, chat.leaveTeam, chat.deleteTeam,
// chat.deleteDirect): who is offered what, and the confirmations. The server stays the judge.

/**
 * « Marquer comme non lu »: nothing is unread and the last message is someone else's. Not in the bot channel, where only a
 * message that mentions the user counts, which the list cannot tell.
 */
internal fun ChatConversation.canMarkUnread(available: Boolean, myId: String): Boolean =
    available && !bots && !canBeRead && myId.isNotEmpty() && lastMessage != null && lastMessage.authorId != myId

/** An organisation admin stays in every channel, and everyone stays in the bot channel. */
internal fun ChatConversation.canLeave(available: Boolean, isAdmin: Boolean): Boolean = available && isTeam && !bots && !isAdmin

/** An old route: whoever manages the channel, whatever the server says of the new ones. */
internal fun ChatConversation.canDelete(userId: String?, isAdmin: Boolean): Boolean = !bots && canBeManaged(userId, isAdmin)

internal fun ChatConversation.canDeleteDirect(available: Boolean): Boolean = available && !isTeam

/** This conversation once marked unread, before the server has answered. */
internal fun ChatConversation.unreadAgain(): ChatConversation = if (silent) copy(hasNew = true) else copy(unread = 1)

/** The way a conversation ends for the user. */
internal enum class ConversationEnd { Leave, Delete, DeleteDirect }

/** The question before [end]; [name] is the channel's or the other person's. */
@Composable
internal fun ConversationEndDialog(end: ConversationEnd, name: String, confirmTag: String = "endConfirm", onDismiss: () -> Unit, onConfirm: () -> Unit) {
    val title = when (end) {
        ConversationEnd.Leave -> R.string.chat_leave_title
        ConversationEnd.Delete -> R.string.chat_group_delete_title
        ConversationEnd.DeleteDirect -> R.string.chat_direct_delete_title
    }
    val body = when (end) {
        ConversationEnd.Leave -> R.string.chat_leave_body
        ConversationEnd.Delete -> R.string.chat_group_delete_body
        ConversationEnd.DeleteDirect -> R.string.chat_direct_delete_body
    }
    val confirm = when (end) {
        ConversationEnd.Leave -> R.string.chat_leave
        ConversationEnd.Delete -> R.string.chat_group_delete
        ConversationEnd.DeleteDirect -> R.string.chat_delete
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(title)) },
        text = { Text(stringResource(body, name)) },
        confirmButton = {
            TextButton(onClick = { onDismiss(); onConfirm() }, modifier = Modifier.testTag(confirmTag)) {
                Text(stringResource(confirm), color = PlimailTheme.colors.warningInk)
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.chat_cancel)) } },
    )
}
