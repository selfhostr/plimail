package io.selfhostr.plimail.feature.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Symbols

// What a reply looks like (specs/api/chat.md#replies). No picture of
// any person: the name and the start of the original only.

/** What names the original when it has no text: « Message supprimé », the start of its text, else its voice note or file. */
@Composable
internal fun replyStart(to: ChatReplies.Shown): String = when {
    to.deleted -> stringResource(R.string.chat_message_deleted)
    to.excerpt.isNotEmpty() -> to.excerpt
    to.attachment == "voice" -> stringResource(R.string.chat_reply_voice)
    to.attachment == "file" -> stringResource(R.string.chat_reply_file)
    else -> ""
}

/** The quote at the top of a reply: who and the start of what it answers; a tap goes to the original when it is known. */
@Composable
internal fun ReplyQuote(to: ChatReplies.Shown, mine: Boolean, onOpen: (String) -> Unit, modifier: Modifier = Modifier) {
    val colors = PlimailTheme.colors
    val ink = if (mine) colors.onPrimary else colors.ink
    val start = replyStart(to)
    val seq = to.seq
    val description = if (start.isEmpty()) stringResource(R.string.chat_reply_open_bare, to.authorName) else stringResource(R.string.chat_reply_open, to.authorName, start)
    Row(
        modifier.fillMaxWidth().height(IntrinsicSize.Min).padding(start = 10.dp, end = 10.dp, top = 8.dp)
            .then(if (seq != null) Modifier.clickable(role = Role.Button, onClickLabel = description) { onOpen(seq) } else Modifier)
            .semantics(mergeDescendants = true) { contentDescription = description }.testTag("replyQuote"),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(Modifier.width(3.dp).fillMaxHeight().clip(RoundedCornerShape(2.dp)).background(ink.copy(alpha = 0.55f)))
        Column {
            Text(to.authorName, style = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.SemiBold), color = ink.copy(alpha = 0.85f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (start.isNotEmpty()) {
                Text(
                    start,
                    style = TextStyle(fontSize = 13.sp, fontStyle = if (to.excerpt.isEmpty()) FontStyle.Italic else FontStyle.Normal),
                    color = ink.copy(alpha = 0.75f),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/** « Réponse à <name> », the start of the original and a cross, above the field while an answer is written. */
@Composable
internal fun ReplyBar(to: ChatReplies.Shown, onCancel: () -> Unit) {
    val colors = PlimailTheme.colors
    val start = replyStart(to)
    Row(
        Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp).testTag("replyBar"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(Symbols.Reply, contentDescription = null, tint = colors.info, modifier = Modifier.size(18.dp))
        Column(Modifier.weight(1f).padding(vertical = 6.dp)) {
            Text(
                "${stringResource(R.string.chat_reply_to)} ${to.authorName}",
                style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.Medium),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (start.isNotEmpty()) {
                Text(start, style = TextStyle(fontSize = 13.sp, fontStyle = if (to.excerpt.isEmpty()) FontStyle.Italic else FontStyle.Normal), color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        val cancel = stringResource(R.string.chat_reply_cancel)
        Box(
            Modifier.size(Size.touch).clickable(role = Role.Button, onClick = onCancel).semantics { contentDescription = cancel }.testTag("replyCancel"),
            contentAlignment = Alignment.Center,
        ) { Icon(Symbols.Close, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(20.dp)) }
    }
}

/** Over a thread read around an old message: back to the newest. */
@Composable
internal fun BackToLatest(onClick: () -> Unit, modifier: Modifier = Modifier) {
    val colors = PlimailTheme.colors
    Box(
        modifier.clip(RoundedCornerShape(20.dp)).background(colors.primary).clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 10.dp).testTag("backToLatest"),
    ) {
        Text(stringResource(R.string.chat_back_to_latest), style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.SemiBold), color = colors.onPrimary)
    }
}
