package io.selfhostr.plimail.feature.rooms

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.PlimailTheme

/** What the compact bar needs to open the call screen. */
class CallBarTarget(val roomId: String, val roomName: String)

/**
 * The call bar over the other screens while a call is on: the room, its state, the microphone and the way out. A tap on
 * the bar opens the call screen. [onOpen] gets the room. Shows nothing without a call, or while [hidden] (the call screen
 * itself).
 */
@Composable
fun CallBarHost(hidden: Boolean, onOpen: (CallBarTarget) -> Unit) {
    val viewModel: CallViewModel = hiltViewModel()
    val state by viewModel.state.collectAsStateWithLifecycle()
    if (hidden || !state.active || state.roomId == null) return
    CallBar(
        state,
        onOpen = { onOpen(CallBarTarget(state.roomId.orEmpty(), state.roomName)) },
        onMic = viewModel::toggleMic,
        onLeave = viewModel::leave,
    )
}

/** Whether a call is on, for the app to know it must make room for the bar. */
@Composable
fun rememberCallActive(): Boolean {
    val viewModel: CallViewModel = hiltViewModel()
    val state by viewModel.state.collectAsStateWithLifecycle()
    return state.active
}

/** The room of the call that is on, read when asked (a tap on the call's notification), or null without a call. */
@Composable
fun rememberCallTarget(): () -> CallBarTarget? {
    val viewModel: CallViewModel = hiltViewModel()
    return {
        val s = viewModel.state.value
        if (s.active && s.roomId != null) CallBarTarget(s.roomId, s.roomName) else null
    }
}

@Composable
internal fun CallBar(state: CallState, onOpen: () -> Unit, onMic: () -> Unit, onLeave: () -> Unit) {
    val colors = PlimailTheme.colors
    val description = stringResource(R.string.rooms_call_bar, state.roomName)
    // "Connecté" would hide what the call screen says.
    val stuck = state.phase == CallPhase.Connected && state.notice == CallNotice.Stuck
    val status = stringResource(if (stuck) R.string.rooms_state_stuck else state.phase.label)
    Row(
        Modifier.fillMaxWidth().background(colors.signal).statusBarsPadding().heightIn(min = 48.dp)
            .clickable(role = Role.Button, onClickLabel = stringResource(R.string.rooms_open_call), onClick = onOpen)
            .padding(start = 16.dp, end = 4.dp).semantics { contentDescription = description }.testTag("callBar"),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(RoomIcons.VolumeUp, contentDescription = null, tint = colors.onPrimary, modifier = Modifier.size(20.dp))
        Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(
                state.roomName,
                style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
                color = colors.onPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
            Text(status, style = TextStyle(fontSize = 13.sp), color = colors.onPrimary, maxLines = 1)
        }
        if (state.camera) {
            // The camera films while the call is in the background: said in the bar, as the microphone is.
            val filming = stringResource(R.string.rooms_call_bar_camera)
            Icon(
                RoomIcons.Videocam,
                contentDescription = filming,
                tint = colors.onPrimary,
                modifier = Modifier.size(20.dp).testTag("callBarCamera"),
            )
        }
        if (state.micAllowed) {
            val label = stringResource(if (state.micMuted) R.string.rooms_unmute else R.string.rooms_mute)
            BarButton(if (state.micMuted) RoomIcons.MicOff else RoomIcons.Mic, label, "callBarMic", onMic)
        }
        BarButton(RoomIcons.CallEnd, stringResource(R.string.rooms_leave), "callBarLeave", onLeave)
    }
}

@Composable
private fun BarButton(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, tag: String, onClick: () -> Unit) {
    Box(
        Modifier.size(48.dp).clip(CircleShape).clickable(role = Role.Button, onClickLabel = label, onClick = onClick).semantics { contentDescription = label }.testTag(tag),
        contentAlignment = Alignment.Center,
    ) { Icon(icon, contentDescription = null, tint = PlimailTheme.colors.onPrimary, modifier = Modifier.size(22.dp)) }
}
