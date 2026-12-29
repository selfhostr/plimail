package io.selfhostr.plimail.feature.chat

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.MenuAction
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.LocalChatPhoto
import io.selfhostr.plimail.core.designsystem.ProfileEntry
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.core.designsystem.ThemedMenu

/** What the Profil screen asks of its owner. */
internal interface ProfileActions {
    fun back() {}
    fun saveName(name: String) {}
    fun dismissNameError() {}
    fun setStatus(status: ChatStatus?) {}
    fun setCalendarDnd(on: Boolean) {}
    fun setPhoto(uri: String) {}
    fun removePhoto() {}
    fun dismissProfileError() {}
    fun openSettings() {}
    fun openDecorations() {}
    fun wearDecoration(id: String?) {}
    fun dismissDecorationNotice() {}
}

/**
 * The user's avatar for the header buttons of the three tabs: their chat photo, else their initial, with the dot of
 * their status once the chat has one.
 */
@Composable
fun MyProfileAvatar(viewModel: MyProfileViewModel, size: Int) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    CompositionLocalProvider(LocalChatMedia provides viewModel.media) { MyAvatar(state, size) }
}

/** The entry the header buttons share: the avatar of [viewModel], opening Profil through [onOpen]. */
@Composable
fun rememberProfileEntry(viewModel: MyProfileViewModel, onOpen: () -> Unit): ProfileEntry {
    val label = stringResource(R.string.profile_button)
    val open by rememberUpdatedState(onOpen)
    return remember(viewModel, label) { ProfileEntry(label, { open() }) { size -> MyProfileAvatar(viewModel, size) } }
}

@Composable
internal fun MyAvatar(state: MyProfileState, size: Int, photo: Boolean = LocalChatPhoto.current, playDecoration: Boolean = false) {
    ChatAvatar(
        state.initial,
        size = size,
        // Until the name is known there is no initial to show.
        glyph = if (state.name.isEmpty()) Symbols.Person else null,
        // The chat's photo stays in the chat: another tab draws the initial.
        photoPath = state.mine.photo.takeIf { photo },
        status = if (state.chatOn) state.mine.effective else null,
        userId = state.mine.userId,
        playDecoration = playDecoration,
    )
}

@Composable
internal fun ProfileRoute(
    viewModel: MyProfileViewModel,
    versionName: String,
    onBack: () -> Unit,
    onOpenSettings: () -> Unit,
    chatPhoto: Boolean = true,
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    LifecycleResumeEffect(Unit) {
        viewModel.refresh()
        onPauseOrDispose {}
    }
    // The decoration worn changed (here, or taken from under the user): the avatars of the app read the directory again at once.
    val decorationSource = io.selfhostr.plimail.core.designsystem.LocalDecorations.current
    LaunchedEffect(state.mine.decoration) { decorationSource?.refresh(force = true) }
    CompositionLocalProvider(LocalChatMedia provides viewModel.media) {
        ProfileScreen(
            state,
            versionName,
            object : ProfileActions {
                override fun back() = onBack()
                override fun saveName(name: String) = viewModel.saveName(name)
                override fun dismissNameError() = viewModel.dismissNameError()
                override fun setStatus(status: ChatStatus?) = viewModel.setStatus(status)
                override fun setCalendarDnd(on: Boolean) = viewModel.setCalendarDnd(on)
                override fun setPhoto(uri: String) = viewModel.setPhoto(uri)
                override fun removePhoto() = viewModel.removePhoto()
                override fun dismissProfileError() = viewModel.dismissProfileError()
                override fun openSettings() = onOpenSettings()
                override fun openDecorations() = viewModel.openDecorations()
                override fun wearDecoration(id: String?) = viewModel.wearDecoration(id)
                override fun dismissDecorationNotice() = viewModel.dismissDecorationNotice()
            },
            chatPhoto,
        )
    }
}

/**
 * Profil, opened from the avatar at the start of every tab's header: one compact card (photo and name on a row and,
 * when the user has a chat, their status and the calendar do-not-disturb switch), Réglages on its own, then the version.
 */
@Composable
internal fun ProfileScreen(state: MyProfileState, versionName: String, actions: ProfileActions, chatPhoto: Boolean = true) {
    val colors = PlimailTheme.colors
    Column(Modifier.fillMaxSize().background(colors.canvas).statusBarsPadding().testTag("profileScreen")) {
        Row(Modifier.padding(start = Space.s2, end = Space.s2, top = Space.s2, bottom = Space.s4), verticalAlignment = Alignment.CenterVertically) {
            val back = stringResource(R.string.profile_back)
            Box(
                Modifier.size(Size.touch).clickable(role = Role.Button, onClick = actions::back).semantics { contentDescription = back }.testTag("profileBack"),
                contentAlignment = Alignment.Center,
            ) { Icon(Symbols.ArrowBack, contentDescription = null, tint = colors.ink, modifier = Modifier.size(24.dp)) }
            Text(
                stringResource(R.string.profile_title),
                modifier = Modifier.weight(1f).heightIn(min = Size.touch).padding(start = Space.s2).wrapContentHeight(Alignment.CenterVertically).semantics { heading() },
                style = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).navigationBarsPadding().padding(bottom = Space.s8)) {
            ProfileCard(state, actions, chatPhoto)
            SettingsCard(actions::openSettings)
            Text(
                stringResource(R.string.profile_version, versionName),
                style = TextStyle(fontSize = 12.sp),
                color = colors.ink3,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth().padding(top = Space.s8).testTag("profileVersion"),
            )
        }
    }
}

/** Réglages stands alone and heavier than the rows of the card above it: the one place the rest of the app is reached from. */
@Composable
private fun SettingsCard(onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Row(
        Modifier.padding(horizontal = Space.s8).padding(top = Space.s6).fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(colors.surfaceRaised)
            .heightIn(min = 60.dp).clickable(role = Role.Button, onClick = onClick).padding(horizontal = Space.s8).testTag("profileSettings"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.s6),
    ) {
        Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) { Icon(Symbols.Settings, contentDescription = null, tint = colors.ink, modifier = Modifier.size(24.dp)) }
        Text(stringResource(R.string.profile_settings), style = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold), color = colors.ink, modifier = Modifier.weight(1f))
        Icon(Symbols.ChevronRight, contentDescription = null, tint = colors.ink3, modifier = Modifier.size(20.dp))
    }
}

/**
 * The card: the photo (a tap changes or removes it) and the display name (a tap edits it) on one row; for a user with a
 * chat, under a divider, the status as one row that opens a menu, then the do-not-disturb switch.
 */
@Composable
private fun ProfileCard(state: MyProfileState, actions: ProfileActions, chatPhoto: Boolean) {
    val colors = PlimailTheme.colors
    val mine = state.mine
    // Not clipped, and roomier once a decoration is worn: it goes beyond the photo on every side.
    val decorated = chatPhoto && mine.decoration != null
    Column(Modifier.padding(horizontal = Space.s8).fillMaxWidth().background(colors.surfaceRaised, RoundedCornerShape(20.dp))) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = if (decorated) 28.dp else Space.s8, vertical = if (decorated) 28.dp else Space.s4),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(if (decorated) 28.dp else Space.s6),
        ) {
            PhotoPicker(state, actions, chatPhoto)
            Column(Modifier.weight(1f)) { NameField(state, actions) }
        }
        mine.error?.let { ChatNotice(stringResource(it.message)) }
        if (state.chatOn) {
            val decorations = state.decorations
            if (decorations != null && chatPhoto) {
                RowDivider()
                DecorationRow(state, decorations, actions)
            }
            RowDivider()
            StatusMenuRow(mine, actions)
            RowDivider()
            Row(
                Modifier.fillMaxWidth().heightIn(min = Size.touch)
                    .toggleable(value = mine.calendarDnd, enabled = !mine.busy, role = Role.Switch, onValueChange = actions::setCalendarDnd)
                    .padding(horizontal = Space.s8, vertical = Space.s2).testTag("calendarDnd"),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Space.s6),
            ) {
                Text(stringResource(R.string.chat_calendar_dnd), style = TextStyle(fontSize = 15.sp), color = colors.ink, modifier = Modifier.weight(1f))
                Switch(
                    checked = mine.calendarDnd,
                    onCheckedChange = null,
                    colors = SwitchDefaults.colors(checkedTrackColor = colors.info, checkedBorderColor = colors.info),
                )
            }
        } else if (state.loaded) {
            Text(
                stringResource(R.string.profile_no_chat),
                style = TextStyle(fontSize = 13.sp),
                color = colors.ink2,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth().padding(horizontal = Space.s8, vertical = Space.s4).testTag("profileNoChat"),
            )
        }
    }
}

/** « Statut »: the current choice and a chevron; a tap opens the five choices in the app's menu, the current one ticked. */
@Composable
private fun StatusMenuRow(mine: MyChat, actions: ProfileActions) {
    val colors = PlimailTheme.colors
    var open by remember { mutableStateOf(false) }
    val autoLabel = stringResource(R.string.chat_status_auto)
    val currentLabel = mine.chosen?.let { stringResource(it.label) } ?: autoLabel
    val onPick = { status: ChatStatus? ->
        open = false
        actions.setStatus(status)
    }
    Box {
        Row(
            Modifier.fillMaxWidth().heightIn(min = Size.touch).clickable(enabled = !mine.busy, role = Role.Button) { open = true }
                .padding(horizontal = Space.s8, vertical = Space.s2).testTag("statusRow"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Space.s4),
        ) {
            Text(stringResource(R.string.profile_status_label), style = TextStyle(fontSize = 15.sp), color = colors.ink, modifier = Modifier.weight(1f))
            (mine.chosen ?: mine.effective)?.let { Box(Modifier.size(10.dp).background(it.color(colors), CircleShape)) }
            Text(currentLabel, style = TextStyle(fontSize = 15.sp), color = colors.ink2, modifier = Modifier.testTag("statusCurrent"))
            Icon(Symbols.ChevronRight, contentDescription = null, tint = colors.ink3, modifier = Modifier.size(20.dp))
        }
        ThemedMenu(
            expanded = open,
            onDismiss = { open = false },
            sections = listOf(
                buildList {
                    add(MenuAction(autoLabel, Symbols.Sync, checked = mine.chosen == null, onClick = { onPick(null) }))
                    ChatStatus.entries.forEach { status ->
                        add(MenuAction(stringResource(status.label), dot = status.color(colors), checked = mine.chosen == status, onClick = { onPick(status) }))
                    }
                },
            ),
        )
    }
}

/** The 48 dp avatar: a tap offers to change it or, when there is one, remove it. The chat holds it, so no chat, no tap. */
@Composable
private fun PhotoPicker(state: MyProfileState, actions: ProfileActions, chatPhoto: Boolean) {
    val colors = PlimailTheme.colors
    val mine = state.mine
    var menu by remember { mutableStateOf(false) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> if (uri != null) actions.setPhoto(uri.toString()) }
    val pick = { picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
    val label = stringResource(R.string.profile_photo_edit)
    // Opened from another tab than Messagerie: the initial, and no action on the photo.
    val canChange = state.chatOn && chatPhoto
    val canEdit = canChange && !mine.busy
    Box(Modifier.size(Size.touch), contentAlignment = Alignment.Center) {
        // Profil is the card of the person: their decoration moves once when it opens.
        MyAvatar(state, 48, photo = chatPhoto, playDecoration = true)
        if (canChange) {
            // The tap is a round layer over the avatar, so the clip does not cut the dot of the status.
            Box(
                Modifier.matchParentSize().clip(CircleShape).clickable(enabled = canEdit, role = Role.Button, onClickLabel = label) { menu = true }
                    .semantics { contentDescription = label }.testTag("profilePhoto"),
            )
            Box(
                Modifier.align(Alignment.BottomEnd).size(18.dp).background(colors.surfaceRaised, CircleShape).padding(2.dp).background(colors.ink2, CircleShape),
                contentAlignment = Alignment.Center,
            ) { Icon(Symbols.PhotoCamera, contentDescription = null, tint = colors.surfaceRaised, modifier = Modifier.size(9.dp)) }
        }
        if (mine.busy) CircularProgressIndicator(Modifier.size(28.dp), strokeWidth = 2.dp, color = colors.ink2)
        ThemedMenu(
            expanded = menu,
            onDismiss = { menu = false },
            sections = listOf(
                buildList {
                    add(MenuAction(stringResource(if (mine.photo == null) R.string.chat_photo_change else R.string.chat_photo_replace), Symbols.Image, onClick = pick))
                    if (mine.photo != null) add(MenuAction(stringResource(R.string.chat_photo_remove), Symbols.Delete, destructive = true, onClick = actions::removePhoto))
                },
            ),
        )
    }
}

/** The display name, with a pencil: a tap turns it into a field that saves on the check or the keyboard's action. */
@Composable
private fun NameField(state: MyProfileState, actions: ProfileActions) {
    val colors = PlimailTheme.colors
    var editing by remember { mutableStateOf(false) }
    var draft by remember { mutableStateOf("") }
    var submitted by remember { mutableStateOf(false) }
    LaunchedEffect(state.nameBusy, state.nameFailed) {
        if (submitted && !state.nameBusy && !state.nameFailed) {
            editing = false
            submitted = false
        }
    }
    val submit = {
        submitted = true
        actions.saveName(draft)
    }
    if (editing) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s2)) {
            val shape = RoundedCornerShape(14.dp)
            Box(
                Modifier.weight(1f).heightIn(min = Size.touch).clip(shape).background(colors.surface2).border(1.dp, colors.lineStrong, shape).padding(horizontal = Space.s6),
                contentAlignment = Alignment.CenterStart,
            ) {
                if (draft.isEmpty()) Text(stringResource(R.string.profile_name_hint), style = TextStyle(fontSize = 17.sp), color = colors.ink3)
                BasicTextField(
                    value = draft,
                    onValueChange = { draft = it.take(NAME_MAX) },
                    singleLine = true,
                    enabled = !state.nameBusy,
                    textStyle = TextStyle(fontSize = 17.sp, color = colors.ink),
                    cursorBrush = SolidColor(colors.ink),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { submit() }),
                    modifier = Modifier.fillMaxWidth().testTag("profileNameField"),
                )
            }
            if (state.nameBusy) {
                Box(Modifier.size(Size.touch), contentAlignment = Alignment.Center) { CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = colors.ink2) }
            } else {
                val save = stringResource(R.string.profile_name_save)
                Box(
                    Modifier.size(Size.touch).clickable(role = Role.Button, onClick = submit).semantics { contentDescription = save }.testTag("profileNameSave"),
                    contentAlignment = Alignment.Center,
                ) { Icon(Symbols.Check, contentDescription = null, tint = colors.info, modifier = Modifier.size(24.dp)) }
                val cancel = stringResource(R.string.profile_name_cancel)
                Box(
                    Modifier.size(Size.touch).clickable(role = Role.Button) {
                        editing = false
                        submitted = false
                        actions.dismissNameError()
                    }.semantics { contentDescription = cancel },
                    contentAlignment = Alignment.Center,
                ) { Icon(Symbols.Close, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(22.dp)) }
            }
        }
    } else {
        val edit = stringResource(R.string.profile_name_edit)
        Row(
            Modifier.heightIn(min = Size.touch).clip(RoundedCornerShape(14.dp))
                .clickable(role = Role.Button, onClickLabel = edit) {
                    draft = state.displayName.orEmpty()
                    editing = true
                }.padding(horizontal = Space.s4).testTag("profileName"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Space.s3),
        ) {
            Text(
                state.name.ifEmpty { stringResource(R.string.profile_name_hint) },
                style = TextStyle(fontSize = 18.sp, fontWeight = FontWeight.SemiBold),
                color = if (state.name.isEmpty()) colors.ink3 else colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
            Icon(Symbols.Edit, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(18.dp))
        }
    }
    if (state.nameFailed) ChatNotice(stringResource(R.string.profile_name_error))
}

private const val NAME_MAX = 80
