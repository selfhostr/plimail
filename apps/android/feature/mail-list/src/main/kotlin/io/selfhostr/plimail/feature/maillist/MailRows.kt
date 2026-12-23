package io.selfhostr.plimail.feature.maillist

import androidx.compose.foundation.ExperimentalFoundationApi
import io.selfhostr.plimail.core.ui.clockText
import io.selfhostr.plimail.core.ui.uses24Hour
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.DecorationFrame
import io.selfhostr.plimail.core.designsystem.LabelChips
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.core.designsystem.decoratedPhoto
import io.selfhostr.plimail.core.designsystem.rememberAvatarDecoration
import io.selfhostr.plimail.feature.maillist.data.FaviconSource
import kotlinx.coroutines.delay

// The pieces of the iOS list (InboxView.swift `MessageRow`, `SenderAvatar`; Components.swift `FilterChip`,
// `EmptyState`, `SectionLabel`, `RowDivider`), shared by the list and the search.

/** Where the rows get their senders' icons; null (previews, screenshots) draws the initials. */
val LocalFavicons = staticCompositionLocalOf<FaviconSource?> { null }

/** The line under a row. */
@Composable
internal fun RowDivider(modifier: Modifier = Modifier) {
    Box(modifier.fillMaxWidth().height(1.dp).background(PlimailTheme.colors.line))
}

/**
 * A row of the list (iOS `MessageRow`): the round avatar (the domain's icon, else the initial; a check when selected),
 * the unread dot to its left, the name (« À : … » for the user's own mail) with the conversation's count, the star,
 * the clip and the time, then the subject, the preview and the labels. Unread rows are semibold.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun MessageRow(
    row: MessageItem,
    index: Int,
    selected: Boolean,
    onClick: () -> Unit,
    onLongClick: () -> Unit,
    onAvatarClick: (() -> Unit)? = null,
) {
    val colors = PlimailTheme.colors
    val weight = if (row.unread) FontWeight.SemiBold else FontWeight.Normal
    val unreadLabel = stringResource(R.string.mail_unread)
    val selectLabel = stringResource(R.string.mail_select)
    Column(Modifier.fillMaxWidth().background(if (selected) colors.selected else colors.canvas)) {
        Row(
            Modifier.fillMaxWidth()
                // The haptic is the inbox's, when the selection starts (SelectionStartFeedback), not one per long press.
                .combinedClickable(onClick = onClick, onLongClick = onLongClick, onLongClickLabel = selectLabel, hapticFeedbackEnabled = false)
                .semantics {
                    this.selected = selected
                    if (row.unread) contentDescription = unreadLabel
                }
                .padding(horizontal = 16.dp, vertical = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box {
                SenderAvatar(
                    initial = row.initial,
                    background = if (index % 2 == 0) colors.selected else colors.lineStrong,
                    domain = row.faviconDomain,
                    chosen = selected,
                    address = row.senderAddress,
                    trusted = row.senderTrusted,
                    // A tap on the avatar selects, as on the web; screen readers have « Sélectionner » on the row.
                    modifier = if (onAvatarClick != null) {
                        Modifier.pointerInput(onAvatarClick) { detectTapGestures { onAvatarClick() } }
                    } else {
                        Modifier
                    },
                )
                if (row.unread && !selected) {
                    Box(Modifier.offset(x = (-12).dp, y = 14.dp).size(8.dp).clip(CircleShape).background(colors.info))
                }
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        val name = row.name.ifEmpty { stringResource(R.string.mail_unknown_sender) }
                        Text(
                            if (row.toRecipients) stringResource(R.string.mail_to_name, name) else name,
                            style = TextStyle(fontSize = 15.sp, fontWeight = weight),
                            color = colors.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                        if (row.count > 1) ThreadCount(row.count)
                    }
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        if (row.starred) {
                            Icon(Symbols.StarFilled, stringResource(R.string.mail_starred), tint = colors.ink2, modifier = Modifier.size(13.dp))
                        }
                        if (row.attachments) {
                            Icon(Symbols.AttachFile, stringResource(R.string.mail_attachment), tint = colors.ink2, modifier = Modifier.size(14.dp))
                        }
                        val time = timeText(row.time)
                        if (time.isNotEmpty()) Text(time, style = TextStyle(fontSize = 13.sp), color = colors.ink2, maxLines = 1)
                    }
                }
                Text(
                    row.subject ?: stringResource(R.string.mail_no_subject),
                    style = TextStyle(fontSize = 15.sp, fontWeight = weight),
                    color = colors.inkBody,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                row.preview?.let {
                    Text(it, style = TextStyle(fontSize = 13.sp), color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                if (row.labels.isNotEmpty()) LabelChips(row.labels, Modifier.padding(top = 2.dp))
            }
        }
        RowDivider()
    }
}

/** The number of mails of a conversation: 11 sp on a small capsule that grows with the digits. */
@Composable
private fun ThreadCount(count: Int) {
    val colors = PlimailTheme.colors
    val label = pluralStringResource(R.plurals.mail_thread_count, count, count)
    Box(
        Modifier.heightIn(min = 18.dp).widthIn(min = 20.dp).clip(CircleShape).background(colors.surface2)
            .padding(horizontal = 6.dp).clearAndSetSemantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Text(count.toString(), style = TextStyle(fontSize = 11.sp, fontWeight = FontWeight.Medium), color = colors.ink2, maxLines = 1)
    }
}

/**
 * The sender's circle (iOS `SenderAvatar`): a check when the row is selected, else the domain's icon, else the
 * initial. While the row is on screen, a failed icon is asked again once its retry delay has passed.
 */
@Composable
fun SenderAvatar(
    initial: String,
    background: Color,
    domain: String?,
    chosen: Boolean,
    modifier: Modifier = Modifier,
    /** The sender's address: a member of the organisation with this address shows their decoration around the circle. */
    address: String? = null,
    /** True only for a mail known to be outside junk with a passed authentication: a sender can be spoofed. Unknown is no decoration. */
    trusted: Boolean = false,
) {
    val colors = PlimailTheme.colors
    val source = LocalFavicons.current
    var image by remember(domain, source) { mutableStateOf<ImageBitmap?>(domain?.let { source?.cached(it) }) }
    LaunchedEffect(domain, source) {
        if (domain == null || source == null) return@LaunchedEffect
        while (true) {
            val found = source.image(domain)
            if (found != null) {
                image = found
                return@LaunchedEffect
            }
            image = null
            val wait = source.waitMs(domain) ?: return@LaunchedEffect
            if (wait == Long.MAX_VALUE) return@LaunchedEffect
            delay(wait + 1_000)
        }
    }
    val decoration = rememberAvatarDecoration(40, address = address, trusted = trusted)
    Box(modifier.size(40.dp).clearAndSetSemantics {}, contentAlignment = Alignment.Center) {
        val shown = image
        Box(Modifier.matchParentSize().decoratedPhoto(decoration), contentAlignment = Alignment.Center) {
            when {
                chosen -> Box(Modifier.size(40.dp).clip(CircleShape).background(colors.primary), contentAlignment = Alignment.Center) {
                    Icon(Symbols.Check, contentDescription = null, tint = colors.onPrimary, modifier = Modifier.size(20.dp))
                }
                shown != null -> Image(shown, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.size(40.dp).clip(CircleShape))
                else -> InitialAvatar(initial, background)
            }
        }
        DecorationFrame(decoration)
    }
}

/** A person's first letter in a circle (iOS `InitialAvatar`): 40 dp, the letter at 38 % of it, not scaled. */
@Composable
internal fun InitialAvatar(initial: String, background: Color, size: Int = 40) {
    val fixed = (size * 0.38f / LocalDensity.current.fontScale).sp
    Box(Modifier.size(size.dp).clip(CircleShape).background(background), contentAlignment = Alignment.Center) {
        Text(initial, style = TextStyle(fontSize = fixed, fontWeight = FontWeight.SemiBold), color = PlimailTheme.colors.ink)
    }
}

/** A filter chip (iOS `FilterChip`): filled when chosen, 32 dp high in a 48 dp target (44 on iOS). */
@Composable
internal fun FilterChip(title: String, selected: Boolean, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Box(
        Modifier.heightIn(min = 48.dp).clickable(role = Role.Tab, onClick = onClick).semantics { this.selected = selected },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier.heightIn(min = 32.dp).clip(CircleShape).background(if (selected) colors.primary else colors.surface2)
                .padding(horizontal = 12.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                title,
                style = TextStyle(fontSize = 13.sp, fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal),
                color = if (selected) colors.onPrimary else colors.ink,
                maxLines = 1,
            )
        }
    }
}

/** A small grey heading above a group of rows (iOS `SectionLabel`). */
@Composable
internal fun SectionLabel(text: String, top: Int = 10) {
    Text(
        text,
        style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.Medium),
        color = PlimailTheme.colors.ink2,
        modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = top.dp, bottom = 4.dp).semantics { heading() },
    )
}

/** The placeholder of an empty or failed list (iOS `EmptyState`): a symbol, the text, « Réessayer » after a failure. */
@Composable
internal fun EmptyState(text: String, icon: ImageVector?, modifier: Modifier = Modifier, retry: (() -> Unit)? = null) {
    val colors = PlimailTheme.colors
    Column(modifier.padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (icon != null) Icon(icon, contentDescription = null, tint = colors.ink3, modifier = Modifier.size(34.dp))
        Text(text, style = TextStyle(fontSize = 15.sp, textAlign = TextAlign.Center), color = colors.ink2)
        if (retry != null) {
            Box(Modifier.heightIn(min = 48.dp).clickable(role = Role.Button, onClick = retry).padding(horizontal = 8.dp), contentAlignment = Alignment.Center) {
                Text(stringResource(R.string.mail_retry), style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium), color = colors.info)
            }
        }
    }
}

/** The discreet line over the list while the phone has no network, or when the server gave no newer list. */
@Composable
internal fun ListBanner(text: String, icon: ImageVector) {
    val colors = PlimailTheme.colors
    Row(
        Modifier.padding(horizontal = 16.dp).fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(colors.surface2)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(icon, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(16.dp))
        Text(text, style = TextStyle(fontSize = 13.sp), color = colors.ink2)
    }
}

/** The message at the bottom of the screen (iOS `ToastView`). */
@Composable
internal fun ListToast(text: String, modifier: Modifier = Modifier, isError: Boolean = true) {
    val colors = PlimailTheme.colors
    val shape = RoundedCornerShape(14.dp)
    Box(
        modifier.padding(start = 16.dp, end = 16.dp, bottom = 8.dp).fillMaxWidth().heightIn(min = 48.dp)
            .clip(shape).background(colors.surface2).border(1.dp, colors.lineStrong, shape).padding(horizontal = 16.dp, vertical = 12.dp),
        contentAlignment = Alignment.CenterStart,
    ) {
        Text(text, style = TextStyle(fontSize = 14.sp), color = if (isError) colors.warningInk else colors.ink)
    }
}

@Composable
internal fun timeText(time: ListTime): String = when (time) {
    // Kept in 24 hours by the list; written in the user's clock (Réglages > Apparence > Format de l'heure).
    is ListTime.Clock -> {
        val h24 = uses24Hour()
        if (h24) time.text else runCatching { clockText(java.time.LocalTime.parse(time.text), h24) }.getOrDefault(time.text)
    }
    ListTime.Yesterday -> stringResource(R.string.mail_yesterday)
    is ListTime.Day -> time.text
    ListTime.Unknown -> ""
}
