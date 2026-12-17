package io.selfhostr.plimail.feature.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import io.selfhostr.plimail.core.designsystem.OnAccent
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space
import kotlinx.coroutines.delay

/**
 * Runs [tick] when the screen comes to the foreground and every [intervalMs] while it stays there. The app has no
 * chat socket yet, so this is what keeps a list or a thread current; it stops with the screen.
 */
@Composable
internal fun PollWhileStarted(intervalMs: Long, tick: () -> Unit) {
    val owner = LocalLifecycleOwner.current
    val current by rememberUpdatedState(tick)
    LaunchedEffect(owner, intervalMs) {
        owner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                current()
                delay(intervalMs)
            }
        }
    }
}

/** The round initial of a person or a team (a `#` for a team), on the greys of the contacts list. */
@Composable
internal fun ChatAvatar(initial: String, size: Int, background: Color = PlimailTheme.colors.selected) {
    Box(Modifier.size(size.dp).clip(CircleShape).background(background), contentAlignment = Alignment.Center) {
        Text(initial, style = TextStyle(fontSize = (size * 0.38f).sp, fontWeight = FontWeight.SemiBold), color = PlimailTheme.colors.ink)
    }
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
