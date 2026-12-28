package io.selfhostr.plimail.feature.rooms

import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.DecorationFrame
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.decoratedPhoto
import io.selfhostr.plimail.core.designsystem.rememberAvatarDecoration

internal fun initialOf(name: String): String = name.trim().firstOrNull { it.isLetterOrDigit() }?.uppercase() ?: "?"

/** The round initial of a person; [speaking] draws the ring of whoever has the floor. */
@Composable
internal fun RoomAvatar(name: String, size: Dp, speaking: Boolean = false, bot: Boolean = false, userId: String? = null) {
    // The chat photo over the initial, which stays while it loads and when there is none. A bot keeps its own mark.
    val photos = LocalRoomPhotos.current
    var photo by remember(userId) { mutableStateOf<ImageBitmap?>(null) }
    LaunchedEffect(userId, bot) {
        photo = if (bot || userId == null) null else photos.photoOf(userId, maxPx = 256)
    }
    val colors = PlimailTheme.colors
    val ring by animateColorAsState(if (speaking) colors.signal else androidx.compose.ui.graphics.Color.Transparent, label = "speaking")
    // The decoration of the person, if they wear one: the photo and the speaking ring shrink together and the frame is
    // drawn around them, over nothing of either. A bot has none.
    val decoration = rememberAvatarDecoration(size.value.toInt(), userId = userId.takeUnless { bot })
    Box(Modifier.size(size)) {
        Box(
            Modifier.matchParentSize().decoratedPhoto(decoration).border(3.dp, ring, CircleShape).padding(3.dp)
                .clip(CircleShape).background(if (bot) colors.selectedLine else colors.selected),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                initialOf(name),
                style = TextStyle(fontSize = (size.value * 0.4f).sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
            )
            photo?.let { Image(it, contentDescription = null, modifier = Modifier.fillMaxSize(), contentScale = ContentScale.Crop) }
        }
        DecorationFrame(decoration)
    }
}
