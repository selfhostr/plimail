package io.selfhostr.plimail.feature.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import io.selfhostr.plimail.core.designsystem.AVATAR_TEXT
import io.selfhostr.plimail.core.designsystem.DecorationFrame
import io.selfhostr.plimail.core.designsystem.OnAccent
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.channelColor
import io.selfhostr.plimail.core.designsystem.rememberAvatarDecoration
import io.selfhostr.plimail.feature.rooms.pollWhileDown
import kotlinx.coroutines.flow.Flow

/**
 * Runs [tick] when the screen comes to the foreground, then every [intervalMs] as long as the socket is not [connected]:
 * what changes comes by it, the poll is for the networks and the moments without it. It stops with the screen.
 */
@Composable
internal fun PollWhileStarted(intervalMs: Long, connected: Flow<Boolean>, tick: () -> Unit) {
    val owner = LocalLifecycleOwner.current
    val current by rememberUpdatedState(tick)
    LaunchedEffect(owner, intervalMs, connected) {
        owner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            current()
            pollWhileDown(intervalMs, connected) { current() }
        }
    }
}

/**
 * The round avatar of a person: their chat photo when they have one, else the initial on the greys of the contacts list, and
 * over its corner the dot of their [status]. A channel has [ChannelDisc].
 */
@Composable
internal fun ChatAvatar(
    initial: String,
    size: Int,
    background: Color = PlimailTheme.colors.selected,
    photoPath: String? = null,
    status: ChatStatus? = null,
    glyph: ImageVector? = null,
    /** The member behind the avatar, to draw the decoration they wear around it; null (a team, a bot) for none. */
    userId: String? = null,
    /** Plays the animated decoration once when it appears: for a person's card only, never a list, a conversation or a call. */
    playDecoration: Boolean = false,
) {
    val colors = PlimailTheme.colors
    val statusText = status?.let { stringResource(it.label) }
    val decoration = rememberAvatarDecoration(size, userId = userId)
    Box(Modifier.size(size.dp).semantics { if (statusText != null) stateDescription = statusText }) {
        Box(Modifier.matchParentSize().clip(CircleShape).background(background).testTag("avatarHead"), contentAlignment = Alignment.Center) {
            if (glyph != null) {
                Icon(glyph, contentDescription = null, tint = colors.ink2, modifier = Modifier.size((size * 0.58f).dp))
            } else {
                Text(initial, style = TextStyle(fontSize = (size * 0.38f).sp, fontWeight = FontWeight.SemiBold), color = colors.ink)
            }
            if (photoPath != null) ChatImage(photoPath, Modifier.matchParentSize(), maxPx = 256)
        }
        DecorationFrame(decoration, playOnOpen = playDecoration)
        // Offline has no mark at all (not an empty ring); a screen reader still hears it through the state description.
        if (status != null && status.showsDot) {
            val dot = (size * 0.3f).coerceAtLeast(10f)
            Box(
                Modifier.align(Alignment.BottomEnd).size(dot.dp).border(2.dp, colors.canvas, CircleShape).padding(2.dp)
                    .background(status.color(colors), CircleShape).testTag("status-${status.wire}"),
            )
        }
    }
}

/** The disc of a conversation: the person's photo with their status, a channel's colour, or the robot of the bot channel. */
@Composable
internal fun ConversationAvatar(c: ChatConversation, size: Dp, photos: Map<String, String>, presence: Map<String, ChatStatus>, botOnline: Boolean = false) {
    val peerId = c.peer?.id
    when {
        c.bots -> ChatAvatar("", size.value.toInt(), glyph = BotIcons.Bot, status = ChatStatus.Online.takeIf { botOnline })
        c.isTeam -> ChannelDisc(c.id, size, muted = c.muted)
        else -> ChatAvatar(initialOf(c.name), size.value.toInt(), photoPath = peerId?.let { photos[it] }, status = peerId?.let { presence[it] }, userId = peerId)
    }
}

/** A channel: « # » on the colour of its id ([channelColor]), the same in the list and in its bar; faded once muted. */
@Composable
internal fun ChannelDisc(id: String, size: Dp, muted: Boolean = false) {
    Box(Modifier.size(size).alpha(if (muted) 0.45f else 1f).background(channelColor(id), CircleShape), contentAlignment = Alignment.Center) {
        Text("#", style = TextStyle(fontSize = (size.value * 0.46f).sp, fontWeight = FontWeight.SemiBold), color = AVATAR_TEXT)
    }
}

/**
 * The colour of a status dot, the same in both themes and as on iOS and the web: online green, away (Absent) amber,
 * do-not-disturb red, offline grey. Absent is never red.
 */
internal fun ChatStatus.color(colors: io.selfhostr.plimail.core.designsystem.PlimailColors): Color = when (this) {
    ChatStatus.Online -> StatusOnline
    ChatStatus.Away -> StatusAway
    ChatStatus.Dnd -> StatusDnd
    ChatStatus.Offline -> colors.ink3
}

/** Online, away and do-not-disturb keep their dot; someone who is offline has none, as on the web. */
internal val ChatStatus.showsDot: Boolean get() = this != ChatStatus.Offline

internal val StatusOnline = Color(0xFF3FB950)
internal val StatusAway = Color(0xFFD29922)
internal val StatusDnd = Color(0xFFF85149)

@get:androidx.annotation.StringRes
internal val ChatStatus.label: Int
    get() = when (this) {
        ChatStatus.Online -> R.string.chat_status_online
        ChatStatus.Away -> R.string.chat_status_away
        ChatStatus.Dnd -> R.string.chat_status_dnd
        ChatStatus.Offline -> R.string.chat_status_offline
    }

internal fun initialOf(name: String): String = name.trim().firstOrNull { it.isLetterOrDigit() }?.uppercase() ?: "?"

/** The count of unread messages: 12 sp bold on the `info` capsule, as over a tab. */
@Composable
internal fun UnreadBadge(count: Int, modifier: Modifier = Modifier) {
    Box(
        modifier.heightIn(min = 20.dp).widthIn(min = 20.dp).background(PlimailTheme.colors.info, CircleShape).padding(horizontal = 6.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            if (count > 99) "99+" else count.toString(),
            style = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.Bold, lineHeight = 14.sp),
            color = OnAccent,
        )
    }
}

@Composable
internal fun RowDivider(modifier: Modifier = Modifier) {
    HorizontalDivider(modifier = modifier, color = PlimailTheme.colors.line, thickness = 1.dp)
}

/** An empty or failed screen (iOS `EmptyState`): a symbol, a line, an optional second one and « Réessayer ». */
@Composable
internal fun ChatEmpty(text: String, icon: ImageVector?, title: String? = null, retry: (() -> Unit)? = null) {
    val colors = PlimailTheme.colors
    Column(
        Modifier.fillMaxSize().padding(32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(Space.s6, Alignment.CenterVertically),
    ) {
        if (icon != null) Icon(icon, contentDescription = null, tint = colors.ink3, modifier = Modifier.size(34.dp))
        if (title != null) {
            Text(title, style = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center), color = colors.ink)
        }
        Text(text, style = TextStyle(fontSize = 15.sp, textAlign = TextAlign.Center), color = colors.ink2)
        if (retry != null) {
            Box(
                Modifier.heightIn(min = Size.touch).clip(RoundedCornerShape(8.dp)).clickable(role = Role.Button, onClick = retry)
                    .padding(horizontal = Space.s6),
                contentAlignment = Alignment.Center,
            ) {
                Text(stringResource(R.string.chat_retry), style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium), color = colors.info)
            }
        }
    }
}

/** The discreet line over a screen: a send that failed, older messages that did not load. */
@Composable
internal fun ChatNotice(text: String, modifier: Modifier = Modifier) {
    val colors = PlimailTheme.colors
    val shape = RoundedCornerShape(14.dp)
    Box(
        modifier.padding(horizontal = 16.dp, vertical = 6.dp).clip(shape).background(colors.surface2).border(1.dp, colors.lineStrong, shape)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        contentAlignment = Alignment.CenterStart,
    ) {
        Text(text, style = TextStyle(fontSize = 14.sp), color = colors.warningInk)
    }
}

/** The capsule of a search over a list of people (the mail's search capsule, without a menu). */
@Composable
internal fun SearchField(query: String, prompt: String, tag: String, onQuery: (String) -> Unit) {
    val colors = PlimailTheme.colors
    androidx.compose.foundation.layout.Row(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp).height(48.dp).clip(RoundedCornerShape(24.dp)).background(colors.surface2),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(48.dp), contentAlignment = Alignment.Center) {
            Icon(io.selfhostr.plimail.core.designsystem.Symbols.Search, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(22.dp))
        }
        Box(Modifier.weight(1f).padding(end = 16.dp), contentAlignment = Alignment.CenterStart) {
            if (query.isEmpty()) Text(prompt, style = TextStyle(fontSize = 16.sp), color = colors.ink2, maxLines = 1)
            androidx.compose.foundation.text.BasicTextField(
                value = query,
                onValueChange = onQuery,
                singleLine = true,
                textStyle = TextStyle(fontSize = 16.sp, color = colors.ink),
                cursorBrush = androidx.compose.ui.graphics.SolidColor(colors.ink),
                keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(
                    imeAction = androidx.compose.ui.text.input.ImeAction.Search,
                    autoCorrectEnabled = false,
                ),
                modifier = Modifier.fillMaxWidth().testTag(tag).semantics { contentDescription = prompt },
            )
        }
    }
}
