package io.selfhostr.plimail.feature.maillist

import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import io.selfhostr.plimail.feature.maillist.data.FailReason
import io.selfhostr.plimail.feature.maillist.data.FolderKind
import io.selfhostr.plimail.feature.maillist.data.MailAction
import io.selfhostr.plimail.feature.maillist.data.MailFailure

/** A folder's name on screen: French for the special folders, the server's name for the others. */
@Composable
internal fun folderLabel(kind: FolderKind): String = when (kind) {
    FolderKind.Inbox -> stringResource(R.string.folder_inbox)
    FolderKind.Drafts -> stringResource(R.string.folder_drafts)
    FolderKind.Sent -> stringResource(R.string.folder_sent)
    FolderKind.Archive -> stringResource(R.string.folder_archive)
    FolderKind.Junk -> stringResource(R.string.folder_junk)
    FolderKind.Trash -> stringResource(R.string.folder_trash)
    is FolderKind.Other -> kind.name
}

/** What a refused action says: the string of its reason, or of its action when the reason is none of the known ones. */
internal fun MailFailure.messageRes(): Int = when (reason) {
    FailReason.Network -> R.string.mail_error_network
    FailReason.Offline -> R.string.mail_error_offline
    FailReason.NoArchiveFolder -> R.string.mail_error_no_archive_folder
    FailReason.NoTrash -> R.string.mail_error_no_trash
    FailReason.NoJunkFolder -> R.string.mail_error_no_junk
    FailReason.Changed -> R.string.mail_error_changed
    FailReason.NotFound -> R.string.mail_error_not_found
    FailReason.Other -> when (action) {
        MailAction.Read -> R.string.mail_error_read
        MailAction.Unread -> R.string.mail_error_unread
        MailAction.Star -> R.string.mail_error_star
        MailAction.Unstar -> R.string.mail_error_unstar
        MailAction.Archive -> R.string.mail_error_archive
        MailAction.Delete -> R.string.mail_error_delete
        MailAction.Junk -> R.string.mail_error_junk
        MailAction.NotSpam -> R.string.mail_error_not_spam
        MailAction.Label -> R.string.mail_error_label
        MailAction.Move -> R.string.mail_error_move
        MailAction.MarkAllRead -> R.string.mail_error_mark_all
    }
}
