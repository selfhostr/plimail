package io.selfhostr.plimail.feature.maillist

import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import io.selfhostr.plimail.feature.maillist.data.FolderKind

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
