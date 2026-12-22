package io.selfhostr.plimail.feature.rooms

import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.PlimailTheme

internal fun initialOf(name: String): String = name.trim().firstOrNull { it.isLetterOrDigit() }?.uppercase() ?: "?"

/** The round initial of a person; [speaking] draws the ring of whoever has the floor. */
@Composable
internal fun RoomAvatar(name: String, size: Dp, speaking: Boolean = false, bot: Boolean = false) {
    val colors = PlimailTheme.colors
    val ring by animateColorAsState(if (speaking) colors.signal else androidx.compose.ui.graphics.Color.Transparent, label = "speaking")
    Box(
        Modifier.size(size).border(3.dp, ring, CircleShape).padding(3.dp)
            .clip(CircleShape).background(if (bot) colors.selectedLine else colors.selected),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            initialOf(name),
            style = TextStyle(fontSize = (size.value * 0.4f).sp, fontWeight = FontWeight.SemiBold),
            color = colors.ink,
        )
    }
}
