package io.selfhostr.plimail.feature.chat

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.SelectableDates
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.Icon
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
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
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale

/** What the Profil screen asks of its owner. */
internal interface ProfileActions {
    fun back() {}
    fun saveName(name: String) {}
    fun dismissNameError() {}
    fun setStatus(status: ChatStatus?) {}
    fun setCalendarDnd(on: Boolean) {}
    fun saveExtras(status: ChatCustomStatus?, jobTitle: String?) {}
    fun dismissExtrasError() {}
    fun setPhoto(uri: String) {}
    fun removePhoto() {}
    fun dismissProfileError() {}
    fun openSettings() {}
    fun openContacts() {}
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
internal fun MyAvatar(state: MyProfileState, size: Int, photo: Boolean = LocalChatPhoto.current) {
    ChatAvatar(
        state.initial,
        size = size,
        // Until the name is known there is no initial to show.
        glyph = if (state.name.isEmpty()) Symbols.Person else null,
        // The chat's photo stays in the chat: another tab draws the initial.
        photoPath = state.mine.photo.takeIf { photo },
        status = if (state.chatOn) state.mine.effective else null,
    )
}

@Composable
internal fun ProfileRoute(
    viewModel: MyProfileViewModel,
    versionName: String,
    onBack: () -> Unit,
    onOpenSettings: () -> Unit,
    onOpenContacts: () -> Unit,
    chatPhoto: Boolean = true,
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    LifecycleResumeEffect(Unit) {
        viewModel.refresh()
        onPauseOrDispose {}
    }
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
                override fun saveExtras(status: ChatCustomStatus?, jobTitle: String?) = viewModel.saveExtras(status, jobTitle)
                override fun dismissExtrasError() = viewModel.dismissExtrasError()
                override fun setPhoto(uri: String) = viewModel.setPhoto(uri)
                override fun removePhoto() = viewModel.removePhoto()
                override fun dismissProfileError() = viewModel.dismissProfileError()
                override fun openSettings() = onOpenSettings()
                override fun openContacts() = onOpenContacts()
            },
            chatPhoto,
        )
    }
}

/**
 * Profil, opened from the avatar at the start of every tab's header: a card with the photo, the display name and, when
 * the user has a chat, their status; under it Réglages, Contacts and the version of the app.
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
            Column(Modifier.padding(horizontal = Space.s8).padding(top = Space.s8).clip(RoundedCornerShape(20.dp)).background(colors.surfaceRaised)) {
                LinkRow(Symbols.Settings, stringResource(R.string.profile_settings), "profileSettings", actions::openSettings)
                RowDivider(Modifier.padding(start = 56.dp))
                LinkRow(Symbols.Group, stringResource(R.string.profile_contacts), "profileContacts", actions::openContacts)
            }
            Text(
                stringResource(R.string.profile_version, versionName),
                style = TextStyle(fontSize = 12.sp),
                color = colors.ink3,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth().padding(top = Space.s10).testTag("profileVersion"),
            )
        }
    }
}

@Composable
private fun LinkRow(icon: ImageVector, label: String, tag: String, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp).clickable(role = Role.Button, onClick = onClick).padding(horizontal = Space.s8).testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.s6),
    ) {
        Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) { Icon(icon, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(22.dp)) }
        Text(label, style = TextStyle(fontSize = 16.sp), color = colors.ink, modifier = Modifier.weight(1f))
        Icon(Symbols.ChevronRight, contentDescription = null, tint = colors.ink3, modifier = Modifier.size(20.dp))
    }
}

/**
 * The card: a large photo (a tap changes or removes it), the display name (a tap edits it), the lines of
 * [ProfileExtraLines], then the status and the do-not-disturb switch of the chat.
 */
@Composable
private fun ProfileCard(state: MyProfileState, actions: ProfileActions, chatPhoto: Boolean) {
    val colors = PlimailTheme.colors
    val mine = state.mine
    Column(
        Modifier.padding(horizontal = Space.s8).fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(colors.surfaceRaised).padding(vertical = Space.s8),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        PhotoPicker(state, actions, chatPhoto)
        Box(Modifier.size(Space.s6))
        NameField(state, actions)
        ProfileExtraLines(state.extras)
        mine.error?.let { ChatNotice(stringResource(it.message)) }
        if (state.chatOn) {
            ExtrasEditor(state, actions)
            Column(Modifier.fillMaxWidth().padding(top = Space.s4)) {
                SheetTitle(stringResource(R.string.chat_status_title))
                Column(Modifier.selectableGroup()) {
                    StatusRow(null, stringResource(R.string.chat_status_auto), stringResource(R.string.chat_status_auto_hint), mine.chosen == null && mine.userId != null, !mine.busy) {
                        actions.setStatus(null)
                    }
                    ChatStatus.entries.forEach { status ->
                        StatusRow(status, stringResource(status.label), null, mine.chosen == status, !mine.busy) { actions.setStatus(status) }
                    }
                }
                Row(
                    Modifier.fillMaxWidth().heightIn(min = Size.touch)
                        .toggleable(value = mine.calendarDnd, enabled = !mine.busy, role = Role.Switch, onValueChange = actions::setCalendarDnd)
                        .padding(horizontal = Space.s8, vertical = Space.s4).testTag("calendarDnd"),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Space.s6),
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(stringResource(R.string.chat_calendar_dnd), style = TextStyle(fontSize = 15.sp), color = colors.ink)
                        Text(stringResource(R.string.chat_calendar_dnd_hint), style = TextStyle(fontSize = 13.sp), color = colors.ink2)
                    }
                    Switch(
                        checked = mine.calendarDnd,
                        onCheckedChange = null,
                        colors = SwitchDefaults.colors(checkedTrackColor = colors.info, checkedBorderColor = colors.info),
                    )
                }
            }
        } else if (state.loaded) {
            Text(
                stringResource(R.string.profile_no_chat),
                style = TextStyle(fontSize = 13.sp),
                color = colors.ink2,
                textAlign = TextAlign.Center,
                modifier = Modifier.padding(horizontal = Space.s8, vertical = Space.s4).testTag("profileNoChat"),
            )
        }
    }
}

/** The job title and the custom status that has not ended, under the name: nothing is drawn while there is none. */
@Composable
private fun ProfileExtraLines(extras: ProfileExtras) {
    val colors = PlimailTheme.colors
    extras.jobTitle?.let { Text(it, style = TextStyle(fontSize = 14.sp), color = colors.ink2, modifier = Modifier.padding(top = Space.s2).testTag("profileJob")) }
    extras.customStatus.activeAt(Instant.now())?.line()?.takeIf { it.isNotEmpty() }?.let {
        Text(
            it,
            style = TextStyle(fontSize = 14.sp),
            color = colors.ink,
            modifier = Modifier.padding(top = Space.s2, start = Space.s8, end = Space.s8).testTag("profileCustomStatus"),
            textAlign = TextAlign.Center,
        )
    }
}

/** Where the status stands in the editor: the choice of its end. [Keep] leaves the end the status already has. */
private enum class EndChoice { Keep, Never, OneHour, Today, ThisWeek, Date }

private val SUGGESTED_EMOJI = listOf("🌴", "🏠", "🤒", "🍽️", "📅", "🎧", "🚗", "✈️", "☕", "💻", "📵")

/** The first emoji (grapheme) of [text], for the one-emoji field. */
internal fun firstGrapheme(text: String): String {
    val trimmed = text.trim()
    if (trimmed.isEmpty()) return ""
    val it = java.text.BreakIterator.getCharacterInstance()
    it.setText(trimmed)
    return trimmed.substring(0, it.next().coerceAtLeast(0))
}

/**
 * « Statut personnalisé » and « Fonction »: an emoji, a line (100 characters at most), when the status ends, and the job
 * title (60), saved together. The server's own refusals are told in words under the buttons.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun ExtrasEditor(state: MyProfileState, actions: ProfileActions) {
    val colors = PlimailTheme.colors
    val current = state.extras.customStatus.activeAt(Instant.now())
    val job0 = state.extras.jobTitle.orEmpty()
    var emoji by remember(current, job0) { mutableStateOf(current?.emoji.orEmpty()) }
    var text by remember(current, job0) { mutableStateOf(current?.text.orEmpty()) }
    var job by remember(current, job0) { mutableStateOf(job0) }
    var end by remember(current, job0) { mutableStateOf(if (current?.expiresAt != null) EndChoice.Keep else EndChoice.Never) }
    var date by remember { mutableStateOf<LocalDate?>(null) }
    var picking by remember { mutableStateOf(false) }
    val zone = remember { ZoneId.systemDefault() }
    val dateFormat = remember { DateTimeFormatter.ofPattern("d MMM", Locale.FRENCH) }
    val busy = state.extrasBusy
    val hasStatus = emoji.isNotBlank() || text.isNotBlank()
    val changed = emoji.trim() != current?.emoji.orEmpty() || text.trim() != current?.text.orEmpty() || job.trim() != job0 ||
        (hasStatus && end != EndChoice.Keep && !(end == EndChoice.Never && current?.expiresAt == null))
    val keptEnd = current?.expiresAt?.let(::parseInstant)

    Column(Modifier.fillMaxWidth().padding(top = Space.s4).testTag("extrasEditor")) {
        SheetTitle(stringResource(R.string.profile_custom_status))
        Row(
            Modifier.fillMaxWidth().padding(horizontal = Space.s8),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Space.s4),
        ) {
            val shape = RoundedCornerShape(14.dp)
            val emojiHint = stringResource(R.string.profile_status_emoji)
            Box(
                Modifier.size(Size.touch).clip(shape).background(colors.surface2).border(1.dp, colors.lineStrong, shape),
                contentAlignment = Alignment.Center,
            ) {
                if (emoji.isEmpty()) Icon(Symbols.Mood, contentDescription = null, tint = colors.ink3, modifier = Modifier.size(22.dp))
                BasicTextField(
                    value = emoji,
                    onValueChange = { emoji = firstGrapheme(it) },
                    enabled = !busy,
                    singleLine = true,
                    textStyle = TextStyle(fontSize = 22.sp, textAlign = TextAlign.Center, color = colors.ink),
                    cursorBrush = SolidColor(colors.ink),
                    modifier = Modifier.fillMaxSize().wrapContentHeight(Alignment.CenterVertically).testTag("statusEmoji").semantics { contentDescription = emojiHint },
                )
            }
            val textHint = stringResource(R.string.profile_status_text)
            Box(
                Modifier.weight(1f).heightIn(min = Size.touch).clip(shape).background(colors.surface2).border(1.dp, colors.lineStrong, shape).padding(horizontal = Space.s8),
                contentAlignment = Alignment.CenterStart,
            ) {
                if (text.isEmpty()) Text(textHint, style = TextStyle(fontSize = 16.sp), color = colors.ink3, maxLines = 1)
                BasicTextField(
                    value = text,
                    onValueChange = { text = it.replace('\n', ' ').take(STATUS_TEXT_MAX) },
                    enabled = !busy,
                    singleLine = true,
                    textStyle = TextStyle(fontSize = 16.sp, color = colors.ink),
                    cursorBrush = SolidColor(colors.ink),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next),
                    modifier = Modifier.fillMaxWidth().testTag("statusText").semantics { contentDescription = textHint },
                )
            }
        }
        if (text.length >= STATUS_TEXT_MAX - 20) {
            Text(
                stringResource(R.string.profile_status_count, text.length, STATUS_TEXT_MAX),
                style = TextStyle(fontSize = 12.sp),
                color = colors.ink2,
                modifier = Modifier.padding(horizontal = Space.s8, vertical = 2.dp).testTag("statusCount"),
            )
        }
        androidx.compose.foundation.lazy.LazyRow(
            Modifier.fillMaxWidth().padding(top = Space.s2),
            contentPadding = PaddingValues(horizontal = Space.s6),
        ) {
            items(SUGGESTED_EMOJI, key = { it }) { e ->
                Box(
                    Modifier.size(Size.touch).clip(CircleShape).clickable(enabled = !busy, role = Role.Button) { emoji = e }.semantics { contentDescription = e }
                        .testTag("suggest-$e"),
                    contentAlignment = Alignment.Center,
                ) { Text(e, style = TextStyle(fontSize = 22.sp)) }
            }
        }
        SheetTitle(stringResource(R.string.profile_status_end))
        FlowRow(
            Modifier.fillMaxWidth().padding(horizontal = Space.s8),
            horizontalArrangement = Arrangement.spacedBy(Space.s3),
            verticalArrangement = Arrangement.spacedBy(Space.s3),
        ) {
            val choices = buildList {
                if (keptEnd != null) add(EndChoice.Keep)
                addAll(listOf(EndChoice.Never, EndChoice.OneHour, EndChoice.Today, EndChoice.ThisWeek, EndChoice.Date))
            }
            choices.forEach { choice ->
                val label = when (choice) {
                    EndChoice.Keep -> stringResource(R.string.profile_end_keep, keptEnd?.atZone(zone)?.format(DateTimeFormatter.ofPattern("d MMM HH:mm", Locale.FRENCH)).orEmpty())
                    EndChoice.Never -> stringResource(R.string.profile_end_never)
                    EndChoice.OneHour -> stringResource(R.string.profile_end_hour)
                    EndChoice.Today -> stringResource(R.string.profile_end_today)
                    EndChoice.ThisWeek -> stringResource(R.string.profile_end_week)
                    EndChoice.Date -> date?.takeIf { end == EndChoice.Date }?.let { stringResource(R.string.profile_end_on, it.format(dateFormat)) } ?: stringResource(R.string.profile_end_date)
                }
                val selected = end == choice
                Box(
                    Modifier.heightIn(min = 36.dp).clip(CircleShape).background(if (selected) colors.selected else colors.surface2)
                        .border(1.dp, if (selected) colors.info else colors.line, CircleShape)
                        .selectable(selected = selected, enabled = !busy, role = Role.RadioButton) {
                            if (choice == EndChoice.Date) picking = true else end = choice
                        }
                        .padding(horizontal = Space.s6).testTag("end-${choice.name}"),
                    contentAlignment = Alignment.Center,
                ) { Text(label, style = TextStyle(fontSize = 14.sp, fontWeight = if (selected) FontWeight.Medium else FontWeight.Normal), color = colors.ink) }
            }
        }
        SheetTitle(stringResource(R.string.profile_job))
        val jobHint = stringResource(R.string.profile_job_hint)
        Box(
            Modifier.fillMaxWidth().padding(horizontal = Space.s8).heightIn(min = Size.touch).clip(RoundedCornerShape(14.dp)).background(colors.surface2)
                .border(1.dp, colors.lineStrong, RoundedCornerShape(14.dp)).padding(horizontal = Space.s8),
            contentAlignment = Alignment.CenterStart,
        ) {
            if (job.isEmpty()) Text(jobHint, style = TextStyle(fontSize = 16.sp), color = colors.ink3, maxLines = 1)
            BasicTextField(
                value = job,
                onValueChange = { job = it.replace('\n', ' ').take(JOB_TITLE_MAX) },
                enabled = !busy,
                singleLine = true,
                textStyle = TextStyle(fontSize = 16.sp, color = colors.ink),
                cursorBrush = SolidColor(colors.ink),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                modifier = Modifier.fillMaxWidth().testTag("jobField").semantics { contentDescription = jobHint },
            )
        }
        state.extrasError?.let { ChatNotice(stringResource(it.message), Modifier.testTag("extrasError")) }
        Row(Modifier.fillMaxWidth().padding(horizontal = Space.s8, vertical = Space.s4), horizontalArrangement = Arrangement.spacedBy(Space.s4), verticalAlignment = Alignment.CenterVertically) {
            val save = stringResource(R.string.profile_extras_save)
            Box(
                Modifier.weight(1f).heightIn(min = Size.touch).clip(CircleShape).background(if (changed && !busy) colors.primary else colors.surface2)
                    .clickable(enabled = changed && !busy, role = Role.Button) {
                        val expires = when (end) {
                            EndChoice.Keep -> current?.expiresAt
                            else -> expiryAt(end.toExpiry(), Instant.now(), zone, date)?.toString()
                        }
                        actions.saveExtras(if (hasStatus) ChatCustomStatus(emoji.trim().ifEmpty { null }, text.trim(), expires) else null, job.trim().ifEmpty { null })
                    }
                    .semantics { contentDescription = save }.testTag("extrasSave"),
                contentAlignment = Alignment.Center,
            ) {
                if (busy) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = colors.ink2)
                else Text(save, style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium), color = if (changed) colors.onPrimary else colors.ink3)
            }
            if (current != null) {
                val clear = stringResource(R.string.profile_status_clear)
                Box(
                    Modifier.heightIn(min = Size.touch).clip(CircleShape).clickable(enabled = !busy, role = Role.Button) {
                        actions.saveExtras(null, job.trim().ifEmpty { null })
                    }.padding(horizontal = Space.s8).testTag("extrasClear"),
                    contentAlignment = Alignment.Center,
                ) { Text(clear, style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium), color = colors.warningInk) }
            }
        }
    }
    if (picking) {
        val now = remember { Instant.now() }
        val today = now.atZone(zone).toLocalDate()
        val last = lastExpiryDay(now, zone)
        val picker = rememberDatePickerState(
            initialSelectedDateMillis = (date ?: today.plusDays(1)).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli(),
            selectableDates = object : SelectableDates {
                override fun isSelectableDate(utcTimeMillis: Long): Boolean {
                    val day = Instant.ofEpochMilli(utcTimeMillis).atZone(ZoneOffset.UTC).toLocalDate()
                    return !day.isBefore(today) && !day.isAfter(last)
                }
            },
        )
        DatePickerDialog(
            onDismissRequest = { picking = false },
            confirmButton = {
                TextButton(
                    enabled = picker.selectedDateMillis != null,
                    onClick = {
                        picker.selectedDateMillis?.let { date = Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate(); end = EndChoice.Date }
                        picking = false
                    },
                    modifier = Modifier.testTag("datePickOk"),
                ) { Text(stringResource(R.string.profile_date_ok)) }
            },
            dismissButton = { TextButton(onClick = { picking = false }) { Text(stringResource(R.string.chat_cancel)) } },
        ) { DatePicker(state = picker) }
    }
}

private fun EndChoice.toExpiry(): StatusExpiry = when (this) {
    EndChoice.Keep, EndChoice.Never -> StatusExpiry.Never
    EndChoice.OneHour -> StatusExpiry.OneHour
    EndChoice.Today -> StatusExpiry.Today
    EndChoice.ThisWeek -> StatusExpiry.ThisWeek
    EndChoice.Date -> StatusExpiry.Date
}

/** The large photo: a tap offers to change it or, when there is one, remove it. The chat holds it, so no chat, no tap. */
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
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Box(contentAlignment = Alignment.Center) {
            Box(Modifier.size(104.dp), contentAlignment = Alignment.Center) {
                MyAvatar(state, 104, photo = chatPhoto)
                // The tap is a round layer over the avatar, so the clip does not cut the dot of the status.
                if (canChange) {
                    Box(
                        Modifier.matchParentSize().clip(CircleShape).clickable(enabled = canEdit, role = Role.Button, onClickLabel = label) { menu = true }
                            .semantics { contentDescription = label }.testTag("profilePhoto"),
                    )
                }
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
        if (canChange) {
            Box(
                Modifier.heightIn(min = Size.touch).clickable(enabled = canEdit, role = Role.Button) { menu = true }.padding(horizontal = Space.s8),
                contentAlignment = Alignment.Center,
            ) {
                Text(label, style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium), color = if (canEdit) colors.info else colors.ink3)
            }
        }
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
        Row(Modifier.fillMaxWidth().padding(horizontal = Space.s8), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s2)) {
            val shape = RoundedCornerShape(14.dp)
            Box(
                Modifier.weight(1f).heightIn(min = Size.touch).clip(shape).background(colors.surface2).border(1.dp, colors.lineStrong, shape).padding(horizontal = Space.s8),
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
                }.padding(horizontal = Space.s8).testTag("profileName"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Space.s3),
        ) {
            Text(
                state.name.ifEmpty { stringResource(R.string.profile_name_hint) },
                style = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.SemiBold),
                color = if (state.name.isEmpty()) colors.ink3 else colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
            Icon(Symbols.Edit, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(18.dp))
        }
    }
    if (state.displayName?.isNotBlank() == true && state.username.isNotEmpty() && !editing) {
        Text(state.username, style = TextStyle(fontSize = 13.sp), color = colors.ink2, modifier = Modifier.testTag("profileUsername"))
    }
    if (state.nameFailed) ChatNotice(stringResource(R.string.profile_name_error))
}

private const val NAME_MAX = 80

@Composable
private fun SheetTitle(text: String) {
    Text(
        text,
        style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.Medium),
        color = PlimailTheme.colors.ink2,
        modifier = Modifier.padding(start = Space.s8, end = Space.s8, top = Space.s4, bottom = Space.s2).semantics { heading() },
    )
}

@Composable
private fun StatusRow(status: ChatStatus?, label: String, hint: String?, selected: Boolean, enabled: Boolean, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Row(
        Modifier.fillMaxWidth().heightIn(min = Size.touch).selectable(selected = selected, enabled = enabled, role = Role.RadioButton, onClick = onClick)
            .padding(horizontal = Space.s8, vertical = Space.s2).testTag("status-row-${status?.wire ?: "auto"}"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.s6),
    ) {
        Box(Modifier.size(22.dp), contentAlignment = Alignment.Center) {
            if (status != null) {
                Box(Modifier.size(12.dp).background(status.color(colors), CircleShape))
            } else {
                Icon(Symbols.Sync, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(18.dp))
            }
        }
        Column(Modifier.weight(1f)) {
            Text(label, style = TextStyle(fontSize = 15.sp), color = colors.ink)
            if (hint != null) Text(hint, style = TextStyle(fontSize = 13.sp), color = colors.ink2)
        }
        if (selected) Icon(Symbols.Check, contentDescription = null, tint = colors.info, modifier = Modifier.size(20.dp))
    }
}
