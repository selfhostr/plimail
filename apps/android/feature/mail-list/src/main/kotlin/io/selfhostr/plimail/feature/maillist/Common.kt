package io.selfhostr.plimail.feature.maillist

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.PlimailTheme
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

/** An account's round pill: two letters on its colour, a ring when it is the one shown. */
@Composable
internal fun AccountBadge(chip: AccountChip, size: Dp, fontSize: TextUnit, modifier: Modifier = Modifier, ringed: Boolean = false) {
    val colors = PlimailTheme.colors
    Box(
        modifier
            .size(size)
            .then(if (ringed) Modifier.border(2.dp, colors.ink, CircleShape).padding(3.dp) else Modifier)
            .clip(CircleShape)
            .background(Color(chip.color)),
        contentAlignment = Alignment.Center,
    ) {
        // The mockup writes on the colour in canvas-dark ink, in both themes.
        // Initials in a fixed circle do not grow with the system font: the account's name is its description.
        val fixed = (fontSize.value / LocalDensity.current.fontScale).sp
        Text(chip.initials, style = TextStyle(fontSize = fixed, fontWeight = FontWeight.SemiBold), color = Color(0xFF07080A))
    }
}
