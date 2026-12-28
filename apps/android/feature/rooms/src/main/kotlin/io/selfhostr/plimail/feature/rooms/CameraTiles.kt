package io.selfhostr.plimail.feature.rooms

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Symbols

/** The id a camera goes by in the full screen route, apart from the shares'. */
internal const val CAMERA_ID_PREFIX = "cam:"

/**
 * One person's camera: the picture covers the tile, with the name, the muted icon and the speaking ring on top. Only a
 * tile that is composed holds a renderer (see [ShareVideo]): one scrolled away, or gone, lets go of it.
 */
@Composable
internal fun CameraTile(
    person: RoomPerson,
    ratio: Float,
    views: ShareViews,
    canManage: Boolean,
    actions: CallActions,
    modifier: Modifier = Modifier,
    small: Boolean = false,
) {
    val colors = PlimailTheme.colors
    var menu by remember { mutableStateOf(false) }
    val speaking = stringResource(R.string.rooms_speaking)
    val badge = person.soundBadge()
    val muted = stringResource(if (badge == SoundBadge.Deafened) R.string.rooms_deafened else R.string.rooms_muted)
    val you = stringResource(R.string.rooms_you)
    val label = if (person.local) "${person.name} ($you)" else person.name
    val watch = stringResource(R.string.rooms_watch_camera, person.name)
    val shape = RoundedCornerShape(if (small) 12.dp else 16.dp)
    Box(
        modifier.aspectRatio(ratio).clip(shape).background(Color.Black)
            .then(if (person.speaking) Modifier.border(BorderStroke(3.dp, colors.signal), shape) else Modifier)
            .clickable(role = Role.Button, onClickLabel = watch) { actions.openCamera(person) }
            .semantics(mergeDescendants = true) {
                contentDescription = label
                stateDescription = listOfNotNull(speaking.takeIf { person.speaking }, muted.takeIf { badge != SoundBadge.None }).joinToString(", ")
            }
            .testTag("camera-${person.identity}"),
    ) {
        ShareVideo(person.identity, views, Modifier.fillMaxSize())
        Row(
            Modifier.align(Alignment.BottomStart).padding(6.dp).clip(RoundedCornerShape(8.dp)).background(Color.Black.copy(alpha = 0.55f)).padding(horizontal = 8.dp, vertical = 3.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                label,
                style = TextStyle(fontSize = if (small) 11.sp else 13.sp, fontWeight = FontWeight.Medium),
                color = Color.White,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
            when (badge) {
                SoundBadge.Deafened -> Icon(RoomIcons.HeadsetOff, contentDescription = null, tint = Color.White, modifier = Modifier.size(if (small) 12.dp else 15.dp))
                SoundBadge.Muted -> Icon(RoomIcons.MicOff, contentDescription = null, tint = Color.White, modifier = Modifier.size(if (small) 12.dp else 15.dp))
                SoundBadge.None -> Unit
            }
        }
        if (person.local && !small && actions.canFlip) {
            val flip = stringResource(R.string.rooms_camera_flip)
            Box(
                Modifier.align(Alignment.TopEnd).padding(4.dp).size(40.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.45f)).clickable(role = Role.Button, onClickLabel = flip, onClick = actions::flipCamera)
                    .semantics { contentDescription = flip }.testTag("cameraFlip"),
                contentAlignment = Alignment.Center,
            ) { Icon(RoomIcons.FlipCamera, contentDescription = null, tint = Color.White, modifier = Modifier.size(22.dp)) }
        }
        if (!person.local && !small) {
            val actionsLabel = stringResource(R.string.rooms_person_actions, person.name)
            Box(Modifier.align(Alignment.TopEnd)) {
                Box(
                    Modifier.size(48.dp).clip(CircleShape).clickable(role = Role.Button, onClickLabel = actionsLabel) { menu = true }
                        .semantics { contentDescription = actionsLabel }.testTag("cameraMenu-${person.identity}"),
                    contentAlignment = Alignment.Center,
                ) { Icon(Symbols.MoreVert, contentDescription = null, tint = Color.White, modifier = Modifier.size(20.dp)) }
                PersonMenu(menu, { menu = false }, person, canManage, actions)
            }
        }
    }
}

/** The cameras in one small horizontal strip, under a shared screen. */
@Composable
internal fun CameraStrip(people: List<RoomPerson>, views: ShareViews, canManage: Boolean, actions: CallActions) {
    LazyRow(Modifier.fillMaxWidth().testTag("cameraStrip"), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        items(people, key = { it.identity }) { p -> CameraTile(p, WIDEST, views, canManage, actions, Modifier.width(132.dp), small = true) }
    }
}
