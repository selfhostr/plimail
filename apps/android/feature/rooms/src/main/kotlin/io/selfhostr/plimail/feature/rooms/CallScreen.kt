package io.selfhostr.plimail.feature.rooms

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.Icon
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.MenuAction
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.PrimaryButton
import io.selfhostr.plimail.core.designsystem.RoundIconButton
import io.selfhostr.plimail.core.designsystem.SecondaryButton
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.core.designsystem.ThemedMenu

/** What the call screen asks of its owner. */
internal interface CallActions {
    fun back() {}
    fun leave() {}
    fun toggleMic() {}
    fun toggleDeafen() {}
    fun selectRoute(kind: RouteKind) {}
    fun setNoiseReduction(on: Boolean) {}
    fun toggleCamera() {}
    fun flipCamera() {}

    /** The phone has a second camera: the flip button is shown only then. */
    val canFlip: Boolean get() = true
    fun openCamera(person: RoomPerson) {}
    fun toggleShare() {}
    fun setVolume(person: RoomPerson, volume: Float) {}
    fun mute(person: RoomPerson) {}
    fun remove(person: RoomPerson) {}
    fun openShare(share: RoomShare) {}
    fun settings() {}
    fun dismissNotice() {}
    fun openAppSettings() {}
    fun retry() {}

    /** Rejoins the room, keeping the microphone, camera, sound and volumes (the notice of a call that carries nothing). */
    fun rejoin() {}
}

/** The permissions a call can use and does not have yet, to ask together when the user enters a room. */
internal fun missingCallPermissions(context: Context): Array<String> = buildList {
    fun missing(p: String) = ContextCompat.checkSelfPermission(context, p) != PackageManager.PERMISSION_GRANTED
    if (missing(Manifest.permission.RECORD_AUDIO)) add(Manifest.permission.RECORD_AUDIO)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && missing(Manifest.permission.POST_NOTIFICATIONS)) add(Manifest.permission.POST_NOTIFICATIONS)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && missing(Manifest.permission.BLUETOOTH_CONNECT)) add(Manifest.permission.BLUETOOTH_CONNECT)
}.toTypedArray()

private fun Context.has(permission: String) = ContextCompat.checkSelfPermission(this, permission) == PackageManager.PERMISSION_GRANTED

/** What the call screen does when it shows up or the call changes. */
internal enum class Entry { Join, Ask, Leave, Stay }

/**
 * Only the user's tap joins a room: the screen joins once ([entered] is saved with the screen, so a rotation, an unlock,
 * the way back from the viewer or from the settings, or a restart of the process does not join again). A screen that
 * had entered and finds no call any more (left from the notification, removed, restored with nothing) goes back instead
 * of joining. [asking]: the system's permission dialog of the join is open, the call is not started yet.
 * [asked]: the user tapped this room, its call bar or its notification ([CallAsked]), or is in it already; a screen that is
 * there for any other reason offers the join and does nothing by itself.
 */
internal fun entry(entered: Boolean, asking: Boolean, state: CallState, asked: Boolean): Entry = when {
    !entered -> if (asked) Entry.Join else Entry.Ask
    state.phase == CallPhase.Idle && !asking -> Entry.Leave
    else -> Entry.Stay
}

/**
 * The call screen of [roomId]. Entering it by a tap ([asked]) joins the room (asking for the microphone, the notifications
 * and Bluetooth first, a refusal of any being fine: listening only, no notification, no headset) unless the user is already
 * in it; leaving it with back keeps the call going.
 */
@Composable
internal fun CallRoute(
    roomId: String,
    roomName: String,
    asked: Boolean,
    onBack: () -> Unit,
    onClose: () -> Unit,
    onOpenShare: (String) -> Unit,
    onEditRoom: (String) -> Unit,
    viewModel: CallViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val context = LocalContext.current

    var entered by rememberSaveable { mutableStateOf(false) }
    var asking by rememberSaveable { mutableStateOf(false) }
    var closed by remember { mutableStateOf(false) }
    fun close() {
        if (!closed) {
            closed = true
            onClose()
        }
    }

    fun enter() {
        asking = false
        viewModel.join(roomId, roomName, context.has(Manifest.permission.RECORD_AUDIO))
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !context.has(Manifest.permission.POST_NOTIFICATIONS)) viewModel.notificationsOff()
    }

    val askJoin = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { enter() }
    val askMic = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) viewModel.micGranted() else viewModel.micDenied()
    }
    // Saved: a rotation while the permission prompt is open must not lose the number its answer is checked against.
    var cameraTicket by rememberSaveable { mutableStateOf(0) }
    val askCamera = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        viewModel.cameraPermission(cameraTicket, granted)
    }
    val askProjection = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val data = result.data
        if (result.resultCode == Activity.RESULT_OK && data != null) viewModel.startShare(data) else viewModel.shareDenied()
    }

    fun joinWithPermissions() {
        val missing = missingCallPermissions(context)
        if (missing.isEmpty()) {
            enter()
        } else {
            asking = true
            askJoin.launch(missing)
        }
    }
    val inThisRoom = state.roomId == roomId && state.active
    val step = entry(entered, asking, state, asked || inThisRoom)
    LaunchedEffect(step, state.phase) {
        when (step) {
            Entry.Join -> {
                entered = true
                if (!inThisRoom) joinWithPermissions()
            }
            Entry.Ask -> Unit
            Entry.Leave -> close()
            Entry.Stay -> Unit
        }
    }

    if (step == Entry.Ask) {
        AskToJoin(
            roomName,
            onJoin = {
                entered = true
                joinWithPermissions()
            },
            onBack = onBack,
        )
        return
    }
    androidx.compose.runtime.CompositionLocalProvider(LocalRoomPhotos provides viewModel.photos, LocalCallConnection provides state.connection) {
    CallScreen(
        state,
        viewModel.manager.shareViews,
        cameraViews = viewModel.manager.cameraTileViews,
        actions = object : CallActions {
            override fun back() = onBack()
            override fun leave() {
                viewModel.leave()
                close()
            }
            override fun toggleMic() {
                if (!state.micAllowed) askMic.launch(Manifest.permission.RECORD_AUDIO) else viewModel.toggleMic()
            }
            override fun toggleDeafen() = viewModel.toggleDeafen()
            override fun selectRoute(kind: RouteKind) = viewModel.selectRoute(kind)
            override fun setNoiseReduction(on: Boolean) = viewModel.setNoiseReduction(on)
            override fun toggleCamera() {
                // The permission is asked at the first tap only; a refusal says so and the next tap asks again.
                val ticket = viewModel.toggleCamera(context.has(Manifest.permission.CAMERA))
                if (ticket != null) {
                    cameraTicket = ticket
                    askCamera.launch(Manifest.permission.CAMERA)
                }
            }
            override fun flipCamera() = viewModel.flipCamera()
            override val canFlip: Boolean get() = viewModel.state.value.cameraFlippable
            override fun openCamera(person: RoomPerson) = onOpenShare(CAMERA_ID_PREFIX + person.identity)
            override fun toggleShare() {
                if (state.sharing) {
                    viewModel.stopShare()
                } else {
                    val manager = context.getSystemService(MediaProjectionManager::class.java)
                    askProjection.launch(manager.createScreenCaptureIntent())
                }
            }
            override fun setVolume(person: RoomPerson, volume: Float) = viewModel.setVolume(person.identity, volume)
            override fun mute(person: RoomPerson) = viewModel.mute(person.identity)
            override fun remove(person: RoomPerson) = viewModel.remove(person.identity)
            override fun openShare(share: RoomShare) = onOpenShare(share.id)
            override fun settings() = onEditRoom(roomId)
            override fun dismissNotice() = viewModel.dismissNotice()
            override fun openAppSettings() {
                context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)))
            }
            override fun retry() = joinWithPermissions()
            override fun rejoin() = viewModel.rejoin()
        },
    )
    }
}

/**
 * The call (the web app's RoomView): who is there with a ring on whoever speaks, the shared screens, and the controls:
 * microphone, sound, audio output, screen, leave. Stateless: [CallRoute] owns the permissions and the manager.
 */
@Composable
internal fun CallScreen(state: CallState, shareViews: ShareViews, actions: CallActions, cameraViews: ShareViews = shareViews) {
    val colors = PlimailTheme.colors
    // A video call is watched, not touched: the screen stays on while a camera is shown, or the timeout closes it.
    val view = androidx.compose.ui.platform.LocalView.current
    val watching = state.camera || state.people.any { it.camera } || state.shares.isNotEmpty()
    androidx.compose.runtime.DisposableEffect(watching) {
        view.keepScreenOn = watching
        onDispose { view.keepScreenOn = false }
    }
    Surface(Modifier.fillMaxSize().testTag("callScreen"), color = colors.canvas) {
        Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
            CallTopBar(state, actions)
            if (state.phase == CallPhase.Reconnecting) StatusBanner(stringResource(R.string.rooms_state_reconnecting), tag = "reconnecting")
            state.notice?.let { Notice(it, actions) }
            if (state.phase == CallPhase.Failed) {
                FailedCall(state.problem ?: CallProblem.Failed, actions, Modifier.weight(1f))
            } else {
                People(state, shareViews, cameraViews, actions, Modifier.weight(1f))
                Controls(state, actions)
            }
        }
    }
}

/** A room nobody tapped: nothing is joined, no microphone opens, until the user says so. */
@Composable
internal fun AskToJoin(roomName: String, onJoin: () -> Unit, onBack: () -> Unit) {
    val colors = PlimailTheme.colors
    Surface(Modifier.fillMaxSize().testTag("callAsk"), color = colors.canvas) {
        Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 6.dp)) {
                RoundIconButton(Symbols.ChevronLeft, stringResource(R.string.rooms_back), onBack, Modifier.testTag("callBack"))
            }
            Column(Modifier.weight(1f).fillMaxWidth().padding(24.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
                Text(
                    roomName,
                    style = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    textAlign = TextAlign.Center,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(bottom = 16.dp).semantics { heading() },
                )
                PrimaryButton(stringResource(R.string.rooms_rejoin), onClick = onJoin, modifier = Modifier.widthIn(max = 320.dp).testTag("callJoin"))
            }
        }
    }
}

@Composable
private fun CallTopBar(state: CallState, actions: CallActions) {
    val colors = PlimailTheme.colors
    Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        RoundIconButton(Symbols.ChevronLeft, stringResource(R.string.rooms_back), actions::back, Modifier.testTag("callBack"))
        Column(Modifier.weight(1f).padding(horizontal = 12.dp)) {
            Text(
                state.roomName,
                style = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.semantics { heading() },
            )
            Text(stringResource(state.phase.label), style = TextStyle(fontSize = 13.sp), color = colors.ink2, modifier = Modifier.testTag("callState"))
        }
        if (state.canManage) RoundIconButton(Symbols.Settings, stringResource(R.string.rooms_settings), actions::settings, Modifier.testTag("callSettings"))
    }
}

@Composable
private fun StatusBanner(text: String, tag: String) {
    val colors = PlimailTheme.colors
    Box(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).clip(RoundedCornerShape(12.dp)).background(colors.surface2).padding(12.dp).testTag(tag),
        contentAlignment = Alignment.Center,
    ) { Text(text, style = TextStyle(fontSize = 14.sp), color = colors.advisory) }
}

@Composable
private fun Notice(notice: CallNotice, actions: CallActions) {
    val colors = PlimailTheme.colors
    val closeLabel = stringResource(R.string.rooms_close)
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).clip(RoundedCornerShape(12.dp)).background(colors.surface2).padding(start = 12.dp, top = 4.dp, bottom = 4.dp, end = 4.dp)
            .testTag("callNotice"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f).padding(vertical = 6.dp)) {
            Text(stringResource(notice.message), style = TextStyle(fontSize = 14.sp), color = colors.inkBody)
            if (notice.stuck) {
                Text(
                    stringResource(R.string.rooms_rejoin),
                    style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.info,
                    modifier = Modifier.padding(top = 6.dp).clickable(role = Role.Button, onClick = actions::rejoin).testTag("callRejoin"),
                )
            }
            if (notice == CallNotice.MicDenied || notice == CallNotice.CameraDenied) {
                Text(
                    stringResource(R.string.rooms_open_settings),
                    style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.info,
                    modifier = Modifier.padding(top = 6.dp).clickable(role = Role.Button, onClick = actions::openAppSettings),
                )
            }
        }
        Box(
            Modifier.size(48.dp).clip(CircleShape).clickable(role = Role.Button, onClick = actions::dismissNotice).semantics { contentDescription = closeLabel },
            contentAlignment = Alignment.Center,
        ) { Icon(Symbols.Close, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(18.dp)) }
    }
}

@Composable
private fun FailedCall(problem: CallProblem, actions: CallActions, modifier: Modifier) {
    val colors = PlimailTheme.colors
    Column(modifier.fillMaxWidth().padding(24.dp).testTag("callFailed"), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
        Icon(Symbols.Warning, contentDescription = null, tint = colors.warningInk, modifier = Modifier.size(36.dp))
        Text(
            stringResource(problem.message),
            style = TextStyle(fontSize = 16.sp),
            color = colors.ink,
            textAlign = TextAlign.Center,
            modifier = Modifier.padding(vertical = 16.dp),
        )
        Column(Modifier.widthIn(max = 320.dp), verticalArrangement = Arrangement.spacedBy(Space.s4)) {
            if (problem.canRetry) PrimaryButton(stringResource(R.string.rooms_retry), onClick = actions::retry, modifier = Modifier.testTag("callRetry"))
            SecondaryButton(stringResource(R.string.rooms_close), onClick = actions::leave, modifier = Modifier.testTag("callClose"))
        }
    }
}

@Composable
private fun People(state: CallState, shareViews: ShareViews, cameraViews: ShareViews, actions: CallActions, modifier: Modifier) {
    val landscape = LocalConfiguration.current.orientation == Configuration.ORIENTATION_LANDSCAPE
    val filming = filming(state.people)
    val arrangement = cameraArrangement(filming.size, sharing = state.shares.isNotEmpty(), landscape = landscape)
    LazyVerticalGrid(
        columns = GridCells.Fixed(2),
        modifier = modifier.fillMaxWidth().testTag("callPeople"),
        contentPadding = androidx.compose.foundation.layout.PaddingValues(12.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (state.shares.isNotEmpty()) {
            item(span = { GridItemSpan(maxLineSpan) }, key = "h:shares") { SectionLabel(stringResource(R.string.rooms_shares)) }
            items(state.shares, span = { GridItemSpan(maxLineSpan) }, key = { "share:" + it.id }) { share -> ShareCard(share, shareViews, actions) }
        }
        when (arrangement) {
            CameraArrangement.None -> Unit
            CameraArrangement.Strip -> item(span = { GridItemSpan(maxLineSpan) }, key = "cameras:strip") { CameraStrip(filming, cameraViews, state.canManage, actions) }
            CameraArrangement.Single, CameraArrangement.Stacked ->
                items(filming, span = { GridItemSpan(maxLineSpan) }, key = { "camera:" + it.identity }) { p ->
                    CameraTile(p, tileRatio(arrangement, p.cameraRatio), cameraViews, state.canManage, actions, Modifier.fillMaxWidth())
                }
            CameraArrangement.SideBySide, CameraArrangement.Grid ->
                items(filming, key = { "camera:" + it.identity }) { p ->
                    CameraTile(p, tileRatio(arrangement, p.cameraRatio), cameraViews, state.canManage, actions, Modifier.fillMaxWidth())
                }
        }
        // With a screen shared the cameras are in the strip: the list below keeps everyone, as before.
        val others = if (arrangement == CameraArrangement.Strip) state.people else listed(state.people)
        if (state.shares.isNotEmpty() || arrangement != CameraArrangement.None) {
            item(span = { GridItemSpan(maxLineSpan) }, key = "h:people") { SectionLabel(stringResource(R.string.rooms_participants)) }
        }
        if (state.people.isEmpty() && state.phase == CallPhase.Connected) {
            item(span = { GridItemSpan(maxLineSpan) }, key = "empty") {
                Text(stringResource(R.string.rooms_empty), style = TextStyle(fontSize = 14.sp), color = PlimailTheme.colors.ink2, modifier = Modifier.padding(8.dp))
            }
        }
        items(others, key = { it.identity }) { person -> PersonTile(person, state.canManage, state.botStatus[person.identity], actions) }
    }
}

@Composable
private fun SectionLabel(text: String) {
    Text(
        text,
        style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.Medium),
        color = PlimailTheme.colors.ink2,
        modifier = Modifier.padding(top = 4.dp, bottom = 2.dp).semantics { heading() },
    )
}

@Composable
private fun ShareCard(share: RoomShare, views: ShareViews, actions: CallActions) {
    val title = if (share.local) stringResource(R.string.rooms_your_share) else stringResource(R.string.rooms_share_of, share.name)
    val watch = stringResource(R.string.rooms_watch, share.name)
    Box(
        Modifier.fillMaxWidth().aspectRatio(16f / 9f).clip(RoundedCornerShape(14.dp)).background(Color.Black)
            .clickable(role = Role.Button, onClickLabel = watch) { actions.openShare(share) }
            .semantics { contentDescription = watch }.testTag("share-${share.id}"),
    ) {
        ShareVideo(share.id, views, Modifier.fillMaxSize())
        Text(
            title,
            style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.Medium),
            color = Color.White,
            modifier = Modifier.align(Alignment.BottomStart).padding(8.dp).clip(RoundedCornerShape(8.dp)).background(Color.Black.copy(alpha = 0.55f)).padding(horizontal = 8.dp, vertical = 3.dp),
        )
        Icon(RoomIcons.Fullscreen, contentDescription = null, tint = Color.White, modifier = Modifier.align(Alignment.TopEnd).padding(8.dp).size(20.dp))
    }
}

@Composable
private fun PersonTile(person: RoomPerson, canManage: Boolean, status: BotStatus?, actions: CallActions) {
    val colors = PlimailTheme.colors
    var menu by remember { mutableStateOf(false) }
    val speaking = stringResource(R.string.rooms_speaking)
    val badge = person.soundBadge()
    val muted = stringResource(if (badge == SoundBadge.Deafened) R.string.rooms_deafened else R.string.rooms_muted)
    val you = stringResource(R.string.rooms_you)
    val botLabel = stringResource(R.string.rooms_bot)
    val label = if (person.local) "${person.name} ($you)" else person.name
    Box(
        Modifier.fillMaxWidth().aspectRatio(1f).clip(RoundedCornerShape(16.dp)).background(colors.surface)
            .semantics(mergeDescendants = true) {
                contentDescription = label
                stateDescription = listOfNotNull(botLabel.takeIf { person.bot }, status?.text, speaking.takeIf { person.speaking }, muted.takeIf { badge != SoundBadge.None }).joinToString(", ")
            }
            .testTag("person-${person.identity}"),
    ) {
        Column(Modifier.align(Alignment.Center).padding(8.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
            RoomAvatar(person.name, size = if (person.bot) 56.dp else 72.dp, speaking = person.speaking, bot = person.bot, userId = person.identity)
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    label,
                    style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (person.sharing) Icon(RoomIcons.ScreenShare, contentDescription = null, tint = colors.info, modifier = Modifier.size(16.dp))
                when (badge) {
                    SoundBadge.Deafened -> Icon(RoomIcons.HeadsetOff, contentDescription = null, tint = colors.ink3, modifier = Modifier.size(16.dp).testTag("deafened-${person.identity}"))
                    SoundBadge.Muted -> Icon(RoomIcons.MicOff, contentDescription = null, tint = colors.ink3, modifier = Modifier.size(16.dp))
                    SoundBadge.None -> Unit
                }
            }
            if (person.bot) BotLine(person, status)
        }
        if (!person.local) {
            val actionsLabel = stringResource(R.string.rooms_person_actions, person.name)
            Box(Modifier.align(Alignment.TopEnd)) {
                Box(
                    Modifier.size(48.dp).clip(CircleShape).clickable(role = Role.Button, onClickLabel = actionsLabel) { menu = true }
                        .semantics { contentDescription = actionsLabel }.testTag("personMenu-${person.identity}"),
                    contentAlignment = Alignment.Center,
                ) { Icon(Symbols.MoreVert, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(20.dp)) }
                PersonMenu(menu, { menu = false }, person, canManage, actions)
            }
        }
    }
}

/** A bot's tile under its name: the "Bot" badge, what it says it does, and its page when that is an https link. */
@Composable
internal fun BotLine(person: RoomPerson, status: BotStatus?) {
    val colors = PlimailTheme.colors
    val uri = androidx.compose.ui.platform.LocalUriHandler.current
    val link = status?.link
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(
            stringResource(R.string.rooms_bot),
            style = TextStyle(fontSize = 11.sp, fontWeight = FontWeight.SemiBold),
            color = colors.ink2,
            modifier = Modifier.clip(RoundedCornerShape(6.dp)).background(colors.selectedLine).padding(horizontal = 6.dp, vertical = 1.dp).testTag("botBadge-${person.identity}"),
        )
        if (status != null) {
            val open = stringResource(R.string.rooms_bot_open, status.text)
            Text(
                status.text,
                style = TextStyle(fontSize = 13.sp, textDecoration = if (link != null) androidx.compose.ui.text.style.TextDecoration.Underline else null),
                color = if (link != null) colors.info else colors.ink2,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                modifier = Modifier.testTag("botStatus-${person.identity}").then(
                    if (link != null) {
                        Modifier.clip(RoundedCornerShape(6.dp)).clickable(role = Role.Button, onClickLabel = open) { runCatching { uri.openUri(link) } }
                            .semantics { contentDescription = open }
                    } else {
                        Modifier
                    },
                ),
            )
        }
    }
}

/** The menu of someone else's tile: their volume for the user, and for a manager the mute and the removal. */
@Composable
internal fun PersonMenu(expanded: Boolean, onDismiss: () -> Unit, person: RoomPerson, canManage: Boolean, actions: CallActions) {
    val colors = PlimailTheme.colors
    DropdownMenu(
        expanded = expanded,
        onDismissRequest = onDismiss,
        modifier = Modifier.widthIn(min = 240.dp),
        shape = RoundedCornerShape(14.dp),
        containerColor = colors.surfaceRaised,
        border = androidx.compose.foundation.BorderStroke(0.5.dp, colors.lineStrong),
    ) {
        val volume = stringResource(R.string.rooms_volume, person.name)
        Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
            Text(volume, style = TextStyle(fontSize = 13.sp), color = colors.ink2)
            Slider(
                value = person.volume,
                onValueChange = { actions.setVolume(person, it) },
                modifier = Modifier.semantics { contentDescription = volume }.testTag("volume-${person.identity}"),
                colors = SliderDefaults.colors(thumbColor = colors.ink, activeTrackColor = colors.ink, inactiveTrackColor = colors.lineStrong),
            )
        }
        if (canManage) {
            if (!person.bot) MenuLine(stringResource(R.string.rooms_mute_them), RoomIcons.MicOff, destructive = false) { onDismiss(); actions.mute(person) }
            MenuLine(stringResource(R.string.rooms_remove_them), Symbols.Close, destructive = true) { onDismiss(); actions.remove(person) }
        }
    }
}

@Composable
private fun MenuLine(text: String, icon: ImageVector, destructive: Boolean, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).padding(horizontal = 16.dp, vertical = 12.dp).testTag("menu-$text"),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = if (destructive) colors.warning else colors.ink2, modifier = Modifier.size(20.dp))
        Text(text, style = TextStyle(fontSize = 16.sp), color = if (destructive) colors.warning else colors.ink)
    }
}

@Composable
private fun Controls(state: CallState, actions: CallActions) {
    var output by remember { mutableStateOf(false) }
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.SpaceEvenly,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val micLabel = stringResource(if (state.micMuted) R.string.rooms_unmute else R.string.rooms_mute)
        ControlButton(if (state.micMuted) RoomIcons.MicOff else RoomIcons.Mic, micLabel, off = state.micMuted, tag = "micButton", onClick = actions::toggleMic)
        val deafLabel = stringResource(if (state.deafened) R.string.rooms_undeafen else R.string.rooms_deafen)
        ControlButton(RoomIcons.Headset, deafLabel, off = state.deafened, tag = "deafenButton", onClick = actions::toggleDeafen)
        val camLabel = stringResource(if (state.camera) R.string.rooms_camera_off else R.string.rooms_camera_on)
        ControlButton(
            if (state.camera) RoomIcons.Videocam else RoomIcons.VideocamOff,
            camLabel,
            off = false,
            active = state.camera,
            tag = "cameraButton",
            onClick = actions::toggleCamera,
        )
        // The audio settings: where the sound comes out (when the phone offers a choice) and the noise reduction.
        Box {
            val outLabel = stringResource(R.string.rooms_output)
            ControlButton(routeIcon(state.route?.kind), outLabel, off = false, tag = "outputButton", onClick = { output = true })
            val noiseTitle = stringResource(R.string.rooms_noise_reduction)
            val noiseHint = stringResource(R.string.rooms_noise_reduction_hint)
            ThemedMenu(
                expanded = output,
                onDismiss = { output = false },
                sections = listOfNotNull(
                    state.routes.takeIf { it.isNotEmpty() }?.map { r ->
                        MenuAction(
                            title = if (r.kind == RouteKind.Bluetooth && r.label.isNotBlank()) r.label else stringResource(r.kind.label),
                            icon = routeIcon(r.kind),
                            checked = r.selected,
                            onClick = { actions.selectRoute(r.kind) },
                        )
                    },
                    listOf(
                        MenuAction(
                            title = noiseTitle,
                            subtitle = noiseHint,
                            icon = RoomIcons.NoiseReduction,
                            checked = state.noiseReduction,
                            onClick = { actions.setNoiseReduction(!state.noiseReduction) },
                        ),
                    ),
                ),
            )
        }
        val shareLabel = stringResource(if (state.sharing) R.string.rooms_stop_share else R.string.rooms_share)
        ControlButton(if (state.sharing) RoomIcons.StopScreenShare else RoomIcons.ScreenShare, shareLabel, off = false, active = state.sharing, tag = "shareButton", onClick = actions::toggleShare)
        LeaveButton(actions)
    }
}

private fun routeIcon(kind: RouteKind?): ImageVector = when (kind) {
    RouteKind.Bluetooth -> RoomIcons.Bluetooth
    RouteKind.Wired -> RoomIcons.Headset
    RouteKind.Earpiece -> Symbols.Call
    else -> RoomIcons.VolumeUp
}

/** [off]: the thing is closed (a microphone cut, the sound off): drawn as a warning. [active]: a share is going. */
@Composable
private fun ControlButton(icon: ImageVector, label: String, off: Boolean, tag: String, onClick: () -> Unit, active: Boolean = false) {
    val colors = PlimailTheme.colors
    val container = when {
        off -> colors.warning.copy(alpha = 0.18f)
        active -> colors.info.copy(alpha = 0.2f)
        else -> colors.surface2
    }
    val tint = when {
        off -> colors.warningInk
        active -> colors.info
        else -> colors.ink
    }
    Box(
        Modifier.size(50.dp).clip(CircleShape).background(container).clickable(role = Role.Button, onClickLabel = label, onClick = onClick)
            .semantics { contentDescription = label }.testTag(tag),
        contentAlignment = Alignment.Center,
    ) { Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(24.dp)) }
}

@Composable
private fun LeaveButton(actions: CallActions) {
    val colors = PlimailTheme.colors
    val label = stringResource(R.string.rooms_leave)
    Box(
        Modifier.size(50.dp).clip(CircleShape).background(colors.warning).clickable(role = Role.Button, onClickLabel = label, onClick = actions::leave)
            .semantics { contentDescription = label }.testTag("leaveButton"),
        contentAlignment = Alignment.Center,
    ) { Icon(RoomIcons.CallEnd, contentDescription = null, tint = colors.onPrimary, modifier = Modifier.size(24.dp)) }
}
