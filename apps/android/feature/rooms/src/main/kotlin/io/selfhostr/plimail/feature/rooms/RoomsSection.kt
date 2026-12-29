package io.selfhostr.plimail.feature.rooms

import androidx.compose.foundation.background
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import io.selfhostr.plimail.core.designsystem.AvatarRow
import io.selfhostr.plimail.core.designsystem.MenuAction
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.core.designsystem.ThemedMenu
import kotlinx.coroutines.launch

/** What the section of the chat list asks of its owner. */
internal interface RoomsActions {
    fun open(room: ChatRoom) {}
    fun create() {}
    fun edit(room: ChatRoom) {}
    fun delete(room: ChatRoom) {}
    fun setHidden(room: ChatRoom, hidden: Boolean) {}
    fun dismissNotice() {}
}

/**
 * The « Salons vocaux » section of the chat list, as the list renders it ([roomsSection]). Built by
 * [rememberRoomsSection]; null while the server has no rooms.
 */
@Stable
class RoomsSection internal constructor(
    internal val state: RoomsUiState,
    internal val activeRoomId: String?,
    internal val actions: RoomsActions,
    internal val photos: RoomPhotos = NoPhotos,
    /** False for an external user: the « + » that creates a room is not offered. */
    internal val canCreate: Boolean = true,
) {
    /** The rooms the user took off their list: the chat list shows them under « Salons masqués ». */
    val hidden: List<RoomRef> get() = state.hidden.map { RoomRef(it.id, it.name) }

    /** A change of hiding the server refused, said over the list; null otherwise. */
    val notice: Int? get() = state.notice?.message

    fun show(id: String) = state.rooms.firstOrNull { it.id == id }?.let { actions.setHidden(it, false) } ?: Unit

    /** Enters a hidden room too (a room one is in keeps working). */
    fun open(room: RoomRef) = state.rooms.firstOrNull { it.id == room.id }?.let { actions.open(it) } ?: Unit

    fun dismissNotice() = actions.dismissNotice()

    /** Whether a room, a hidden one too, has a name a search looks for. */
    fun finds(matches: (String) -> Boolean): Boolean = state.rooms.any { matches(it.name) }
}

/** The room the user taps: enough to open the call screen. */
class RoomRef(val id: String, val name: String)

/**
 * The state of the section while the list is on screen, or null when [enabled] is false (`chat.me` says no
 * `features.rooms`: nothing is read, nothing is shown). The rooms are read again at each return to the screen, each time
 * the server says they changed, and every [RoomsViewModel.POLL_MS] while its socket does not hold.
 */
@Composable
fun rememberRoomsSection(enabled: Boolean, onOpen: (RoomRef) -> Unit, onCreate: () -> Unit, onEdit: (String) -> Unit, canCreate: Boolean = true): RoomsSection? {
    if (!enabled) return null
    val viewModel: RoomsViewModel = hiltViewModel()
    val state by viewModel.state.collectAsStateWithLifecycle()
    val call by viewModel.call.collectAsStateWithLifecycle()
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(owner) {
        owner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            viewModel.refresh()
            launch { viewModel.events.ticks().collect { viewModel.refresh() } }
            launch { pollWhileDown(RoomsViewModel.POLL_MS, viewModel.events.connected, viewModel::refresh) }
        }
    }
    val open = rememberUpdatedState(onOpen)
    val create = rememberUpdatedState(onCreate)
    val edit = rememberUpdatedState(onEdit)
    val actions = remember(viewModel) {
        object : RoomsActions {
            override fun open(room: ChatRoom) = open.value(RoomRef(room.id, room.name))
            override fun create() = create.value()
            override fun edit(room: ChatRoom) = edit.value(room.id)
            override fun delete(room: ChatRoom) = viewModel.delete(room)
            override fun setHidden(room: ChatRoom, hidden: Boolean) = viewModel.setHidden(room, hidden)
            override fun dismissNotice() = viewModel.dismissError()
        }
    }
    return RoomsSection(state, call.roomId.takeIf { call.active }, actions, viewModel.photos, canCreate)
}

/** The section's rows in the chat list: its title with the « + », then one row per room. A search keeps those whose name [matches]. */
fun LazyListScope.roomsSection(section: RoomsSection, matches: ((String) -> Boolean)? = null) {
    val state = section.state
    val rooms = if (matches == null) state.shown else state.rooms.filter { matches(it.name) }
    if (matches != null && rooms.isEmpty()) return
    item(key = "h:rooms") { RoomsHeader(section.actions, section.canCreate && matches == null) }
    if (rooms.isEmpty() && !state.loading) {
        item(key = "rooms:none") {
            Text(
                stringResource(state.error?.message ?: R.string.rooms_no_rooms),
                style = TextStyle(fontSize = 14.sp),
                color = PlimailTheme.colors.ink2,
                modifier = Modifier.padding(horizontal = AvatarRow.start, vertical = 8.dp).testTag("roomsEmpty"),
            )
        }
    }
    items(rooms.size, key = { "room:" + rooms[it].id }) { index ->
        val room = rooms[index]
        androidx.compose.runtime.CompositionLocalProvider(LocalRoomPhotos provides section.photos) {
            RoomRow(room, here = room.id == section.activeRoomId, last = index == rooms.lastIndex, actions = section.actions)
        }
    }
}

@Composable
private fun RoomsHeader(actions: RoomsActions, canCreate: Boolean) {
    val colors = PlimailTheme.colors
    val title = stringResource(R.string.rooms_title)
    Row(Modifier.fillMaxWidth().padding(start = AvatarRow.start, end = 6.dp, top = 6.dp).heightIn(min = 32.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(
            title,
            style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.Medium),
            color = colors.ink2,
            modifier = Modifier.weight(1f).semantics { heading() },
        )
        val add = stringResource(R.string.rooms_new)
        if (canCreate) Box(
            Modifier.size(48.dp).clip(CircleShape).clickable(role = Role.Button, onClickLabel = add, onClick = actions::create)
                .semantics { contentDescription = add }.testTag("newRoomButton"),
            contentAlignment = Alignment.Center,
        ) { Icon(Symbols.Add, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(20.dp)) }
    }
}

/**
 * A room, drawn as the channels and the people above it: the voice symbol in the disc, its name over who is there, and the
 * people under it. A long press opens its menu.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun RoomRow(room: ChatRoom, here: Boolean, last: Boolean, actions: RoomsActions) {
    val colors = PlimailTheme.colors
    var menu by remember { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }
    val people = room.participants
    val enterable = room.canJoin
    val state = when {
        room.locked -> stringResource(R.string.rooms_locked)
        here -> stringResource(R.string.rooms_you_are_in)
        people.isEmpty() -> stringResource(R.string.rooms_nobody)
        else -> pluralStringResource(R.plurals.rooms_in_room, people.size, people.size)
    }
    val label = stringResource(R.string.rooms_row, room.name)
    Column(
        Modifier.fillMaxWidth().then(if (here) Modifier.background(colors.selected) else Modifier)
            .combinedClickable(
                role = Role.Button,
                onLongClickLabel = stringResource(R.string.rooms_actions, room.name),
                onLongClick = { menu = true },
                onClick = { if (enterable) actions.open(room) },
            )
            .semantics(mergeDescendants = true) { contentDescription = label; stateDescription = state }
            .testTag("room-${room.id}"),
    ) {
        Row(
            Modifier.padding(start = AvatarRow.start, end = 20.dp),
            horizontalArrangement = Arrangement.spacedBy(AvatarRow.gap),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.size(AvatarRow.avatar).background(if (here) colors.selectedLine else colors.selected, CircleShape), contentAlignment = Alignment.Center) {
                Icon(RoomIcons.VolumeUp, contentDescription = null, tint = if (enterable) colors.ink else colors.ink3, modifier = Modifier.size(20.dp))
            }
            Box(Modifier.weight(1f).heightIn(min = AvatarRow.minHeight), contentAlignment = Alignment.CenterStart) {
                Row(Modifier.padding(vertical = Space.s4), horizontalArrangement = Arrangement.spacedBy(Space.s6), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(
                            room.name,
                            style = TextStyle(fontSize = 16.sp, fontWeight = if (here) FontWeight.SemiBold else FontWeight.Normal),
                            color = if (enterable) colors.ink else colors.ink2,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(state, style = TextStyle(fontSize = 14.sp), color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    if (room.locked) {
                        Icon(Symbols.Lock, contentDescription = null, tint = colors.ink3, modifier = Modifier.size(16.dp))
                    } else if (room.limit != null) {
                        Text(
                            stringResource(R.string.rooms_count, people.size, room.capacity),
                            style = TextStyle(fontSize = 12.sp),
                            color = colors.ink3,
                            maxLines = 1,
                            modifier = Modifier.testTag("roomCount-${room.id}"),
                        )
                    }
                }
                if (!last && people.isEmpty()) HorizontalDivider(Modifier.align(Alignment.BottomCenter), color = colors.line)
                // The manage actions when allowed, and « Masquer » for everyone.
                ThemedMenu(
                    expanded = menu,
                    onDismiss = { menu = false },
                    sections = RoomMenu.sectionsOf(room.canManage).map { section ->
                        section.map {
                            when (it) {
                                RoomMenu.Item.Edit -> MenuAction(stringResource(R.string.rooms_edit), Symbols.Edit, onClick = { actions.edit(room) })
                                RoomMenu.Item.Delete -> MenuAction(stringResource(R.string.rooms_delete), Symbols.Delete, destructive = true, onClick = { confirmDelete = true })
                                RoomMenu.Item.Hide -> MenuAction(stringResource(R.string.rooms_hide), onClick = { actions.setHidden(room, true) })
                            }
                        }
                    },
                )
            }
        }
        if (people.isNotEmpty() && !room.locked) {
            Column(Modifier.padding(start = AvatarRow.text, end = 20.dp, bottom = 12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                people.forEach { PersonLine(it) }
            }
        }
    }
    if (confirmDelete) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text(stringResource(R.string.rooms_delete)) },
            text = { Text(stringResource(R.string.rooms_delete_confirm, room.name)) },
            confirmButton = {
                TextButton(onClick = { confirmDelete = false; actions.delete(room) }) {
                    Text(stringResource(R.string.rooms_delete), color = colors.warning)
                }
            },
            dismissButton = { TextButton(onClick = { confirmDelete = false }) { Text(stringResource(R.string.rooms_cancel)) } },
        )
    }
}

/** One person in a room, under its name: their photo (no decoration on so short a line), their name, and whether they are muted or sharing. */
@Composable
private fun PersonLine(person: ChatRoomParticipant) {
    val colors = PlimailTheme.colors
    Row(Modifier.heightIn(min = 28.dp), horizontalArrangement = Arrangement.spacedBy(Space.s4), verticalAlignment = Alignment.CenterVertically) {
        RoomAvatar(person.name, size = 24.dp, bot = person.kind == "bot", userId = person.userId, decorated = false)
        Text(
            person.name,
            style = TextStyle(fontSize = 14.sp),
            color = colors.inkBody,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
        )
        if (person.sharingScreen) {
            Icon(RoomIcons.ScreenShare, contentDescription = stringResource(R.string.rooms_sharing), tint = colors.info, modifier = Modifier.size(16.dp))
        }
        when (person.soundBadge()) {
            SoundBadge.Deafened -> Icon(RoomIcons.HeadsetOff, contentDescription = stringResource(R.string.rooms_deafened), tint = colors.ink3, modifier = Modifier.size(16.dp))
            SoundBadge.Muted -> Icon(RoomIcons.MicOff, contentDescription = stringResource(R.string.rooms_muted), tint = colors.ink3, modifier = Modifier.size(16.dp))
            SoundBadge.None -> Unit
        }
    }
}
