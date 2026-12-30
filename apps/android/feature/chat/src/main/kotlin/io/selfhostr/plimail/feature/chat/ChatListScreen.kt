package io.selfhostr.plimail.feature.chat

import androidx.activity.compose.BackHandler
import androidx.annotation.StringRes
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.getValue
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import io.selfhostr.plimail.core.designsystem.AvatarRow
import io.selfhostr.plimail.core.designsystem.LocalProfileEntry
import io.selfhostr.plimail.core.designsystem.LocalShellChrome
import io.selfhostr.plimail.core.designsystem.ProfileButton
import io.selfhostr.plimail.core.designsystem.FloatingButton
import io.selfhostr.plimail.core.designsystem.MenuAction
import io.selfhostr.plimail.core.designsystem.SearchCapsule
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.ThemedMenu
import io.selfhostr.plimail.core.designsystem.MainTab
import io.selfhostr.plimail.core.designsystem.MainTabBar
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.core.designsystem.Chat
import io.selfhostr.plimail.core.designsystem.reportsScroll
import io.selfhostr.plimail.core.ui.ChatFocus
import io.selfhostr.plimail.core.ui.NoticeKind
import io.selfhostr.plimail.core.ui.Notices
import io.selfhostr.plimail.feature.rooms.RoomRef
import io.selfhostr.plimail.feature.rooms.RoomsSection
import io.selfhostr.plimail.feature.rooms.rememberRoomsSection
import io.selfhostr.plimail.feature.rooms.roomsSection
import io.selfhostr.plimail.core.ui.clockText
import io.selfhostr.plimail.core.ui.uses24Hour
import java.time.LocalDate
import java.time.ZoneId

/** What the list asks of its owner. */
internal interface ChatListActions {
    fun open(conversation: ChatConversation) {}
    fun newMessage() {}
    fun newGroup() {}
    fun refresh() {}
    fun retry() {}
    fun setSettings(conversation: ChatConversation, notifications: String?, hidden: Boolean?) {}
    fun noticeShown() {}
    fun openPerson(member: ChatMember) {}
    fun markRead(conversation: ChatConversation) {}
    fun manage(conversation: ChatConversation) {}
    fun markUnread(conversation: ChatConversation) {}

    /** Leave or delete, once confirmed. */
    fun end(conversation: ChatConversation, end: ConversationEnd) {}
}

@Composable
internal fun ChatListRoute(
    onOpen: (ChatConversation) -> Unit,
    onNew: () -> Unit,
    onNewGroup: () -> Unit,
    onManage: (ChatConversation) -> Unit = {},
    onTab: (MainTab) -> Unit = {},
    onOpenRoom: (RoomRef) -> Unit = {},
    onNewRoom: () -> Unit = {},
    onEditRoom: (String) -> Unit = {},
    viewModel: ChatListViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    PollWhileStarted(ChatListViewModel.POLL_MS, viewModel.connected, viewModel::sync)
    val context = LocalContext.current
    val lifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(viewModel, lifecycle) {
        lifecycle.repeatOnLifecycle(androidx.lifecycle.Lifecycle.State.STARTED) { viewModel.follow() }
    }
    // The Messagerie tab's badge follows what the server counts, while this list is on screen.
    val chrome = LocalShellChrome.current
    LaunchedEffect(state.unreadTotal) { chrome.chat = state.unreadTotal }
    LaunchedEffect(state.opened) {
        val conversation = state.opened ?: return@LaunchedEffect
        viewModel.openedHandled()
        onOpen(conversation)
    }
    // The voice rooms: only when `chat.me` says the server has them; an older server shows the list as it was.
    val rooms = rememberRoomsSection(state.roomsEnabled, onOpenRoom, onNewRoom, onEditRoom, canCreate = state.canCreateChannels)
    CompositionLocalProvider(LocalChatMedia provides viewModel.media) {
    ChatListScreen(
        state,
        object : ChatListActions {
            override fun open(conversation: ChatConversation) {
                viewModel.opening(conversation.id)
                onOpen(conversation)
            }
            override fun newMessage() = onNew()
            override fun newGroup() = onNewGroup()
            override fun refresh() = viewModel.refresh()
            override fun retry() = viewModel.retry()
            override fun setSettings(conversation: ChatConversation, notifications: String?, hidden: Boolean?) = viewModel.setSettings(conversation, notifications, hidden)
            override fun noticeShown() = viewModel.noticeShown()
            override fun openPerson(member: ChatMember) = viewModel.openPerson(member)
            override fun markRead(conversation: ChatConversation) {
                viewModel.markRead(conversation)
                Notices.cancel(context, NoticeKind.Chat, ChatFocus.notificationTag(conversation.id), ChatFocus.NOTIFICATION_ID)
            }
            override fun manage(conversation: ChatConversation) = onManage(conversation)
            override fun markUnread(conversation: ChatConversation) = viewModel.markUnread(conversation)
            override fun end(conversation: ChatConversation, end: ConversationEnd) = viewModel.end(conversation, end)
        },
        onTab,
        rooms,
    )
    }
}

/**
 * Messagerie: the search, then the people, the channels, the voice rooms, and the bot channel at the very end, each row with
 * its last message, its time and its unread count. The search looks for a person first, then a channel or a room, in what
 * the list holds. Pull down: reload. Without an organisation the screen says so and offers nothing to write.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ChatListScreen(state: ChatListUiState, actions: ChatListActions, onTab: (MainTab) -> Unit = {}, rooms: RoomsSection? = null) {
    val colors = PlimailTheme.colors
    var searching by rememberSaveable { mutableStateOf(false) }
    var query by rememberSaveable { mutableStateOf("") }
    val closeSearch = { searching = false; query = "" }
    BackHandler(enabled = searching, onBack = closeSearch)
    Surface(Modifier.fillMaxSize(), color = colors.canvas) {
        Column(Modifier.fillMaxSize().statusBarsPadding().imePadding()) {
            if (!searching) ListHeader()
            if (!state.noOrg) {
                SearchCapsule(
                    prompt = stringResource(R.string.chat_search),
                    text = query,
                    onTextChange = { query = it },
                    active = searching,
                    onMenu = {},
                    onOpen = { searching = true },
                    onBack = closeSearch,
                    modifier = Modifier.padding(bottom = Space.s4),
                    hasMenu = false,
                )
            }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                if (searching) {
                    SearchResults(state, query, actions, rooms)
                } else {
                    val refreshLabel = stringResource(R.string.chat_refresh)
                    PullToRefreshBox(
                        isRefreshing = state.refreshing,
                        onRefresh = actions::refresh,
                        modifier = Modifier.fillMaxSize().semantics {
                            customActions = listOf(CustomAccessibilityAction(refreshLabel) { actions.refresh(); true })
                        },
                    ) {
                        when {
                            state.noOrg -> ChatEmpty(
                                text = stringResource(R.string.chat_no_org_body),
                                title = stringResource(R.string.chat_no_org_title),
                                icon = Symbols.Chat,
                            )
                            state.error != null && state.rows.isEmpty() ->
                                ChatEmpty(stringResource(state.error.message), Symbols.Warning, retry = actions::retry)
                            state.loading && state.rows.isEmpty() -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                                CircularProgressIndicator(Modifier.size(28.dp), strokeWidth = 2.dp, color = colors.ink2)
                            }
                            state.empty && rooms == null -> ChatEmpty(stringResource(R.string.chat_empty), Symbols.Chat)
                            else -> ConversationList(state, actions, rooms)
                        }
                    }
                    if (!state.noOrg) NewChatButton(actions, state.canCreateChannels, Modifier.align(Alignment.BottomEnd).padding(Space.s8))
                }
                rooms?.notice?.let { n ->
                    LaunchedEffect(n) { kotlinx.coroutines.delay(4_000); rooms.dismissNotice() }
                    ChatNotice(stringResource(n), Modifier.align(Alignment.BottomCenter).padding(bottom = FLOATING_CLEARANCE))
                }
                state.notice?.let { n ->
                    LaunchedEffect(n) { kotlinx.coroutines.delay(4_000); actions.noticeShown() }
                    ChatNotice(stringResource(n.message), Modifier.align(Alignment.BottomCenter).padding(bottom = FLOATING_CLEARANCE))
                }
            }
            if (!searching) MainTabBar(selected = MainTab.Chat, onSelect = onTab)
        }
    }
}

@Composable
private fun ConversationList(state: ChatListUiState, actions: ChatListActions, rooms: RoomsSection?) {
    val listState = rememberLazyListState()
    val today = LocalDate.now()
    var hiddenOpen by remember { mutableStateOf(false) }
    LazyColumn(Modifier.fillMaxSize().reportsScroll(listState), state = listState, contentPadding = PaddingValues(bottom = FLOATING_CLEARANCE)) {
        val sections = state.sections
        people(state.people, state, actions, today)
        channels("teams", R.string.chat_teams, sections.teams, state, actions, today)
        if (rooms != null) roomsSection(rooms)
        val hidden = sections.hidden
        val hiddenRooms = rooms?.hidden.orEmpty()
        if (hidden.isNotEmpty() || hiddenRooms.isNotEmpty()) {
            item(key = "h:hidden") { HiddenHeader(hidden.size + hiddenRooms.size, hiddenOpen) { hiddenOpen = !hiddenOpen } }
            if (hiddenOpen) {
                items(hidden, key = { "x:" + it.conversation.id }) { row ->
                    HiddenRow(row.conversation.name, row.conversation.hasNew, row.conversation.id, onOpen = { actions.open(row.conversation) }, onShow = { actions.setSettings(row.conversation, null, false) })
                }
                items(hiddenRooms, key = { "xr:" + it.id }) { room ->
                    HiddenRow(room.name, false, room.id, onOpen = { rooms?.open(room) }, onShow = { rooms?.show(room.id) })
                }
            }
        }
        channels("bots", R.string.chat_bots_section, state.botRows, state, actions, today)
    }
}

/** What the search finds among the people, the channels, the voice rooms and the bots, in the order of the list. */
@Composable
private fun SearchResults(state: ChatListUiState, query: String, actions: ChatListActions, rooms: RoomsSection?) {
    val today = LocalDate.now()
    val asked = query.fold().trim()
    val found = remember(state, asked) { ChatSearch.find(state, asked) }
    val inRooms = { name: String -> asked in name.fold() }
    if (asked.isNotEmpty() && found.isEmpty && rooms?.finds(inRooms) != true) {
        ChatEmpty(stringResource(R.string.chat_new_no_match), Symbols.Search)
        return
    }
    LazyColumn(Modifier.fillMaxSize().testTag("chatSearchResults"), contentPadding = PaddingValues(bottom = Space.s8)) {
        people(found.people, state, actions, today)
        channels("teams", R.string.chat_teams, found.teams, state, actions, today)
        if (rooms != null) roomsSection(rooms, inRooms)
        channels("bots", R.string.chat_bots_section, found.bots, state, actions, today)
    }
}

private fun LazyListScope.people(people: List<PersonEntry>, state: ChatListUiState, actions: ChatListActions, today: LocalDate) {
    if (people.isEmpty()) return
    item(key = "h:directs") { SectionTitle(stringResource(R.string.chat_directs)) }
    items(people, key = { it.key }) { entry ->
        val last = entry == people.last()
        when (entry) {
            is PersonEntry.Existing -> ConversationRowView(entry.row, state, actions, today, last)
            is PersonEntry.Other -> MemberRow(entry.member, state.opening == entry.member.id, last, state.photos[entry.member.id], state.presence[entry.member.id]) { actions.openPerson(entry.member) }
        }
    }
}

private fun LazyListScope.channels(key: String, @StringRes title: Int, rows: List<ConversationRow>, state: ChatListUiState, actions: ChatListActions, today: LocalDate) {
    if (rows.isEmpty()) return
    item(key = "h:$key") { SectionTitle(stringResource(title)) }
    items(rows, key = { it.key }) { row -> ConversationRowView(row, state, actions, today, last = row == rows.last()) }
}

@Composable
private fun SectionTitle(text: String) {
    Text(
        text,
        style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.Medium),
        color = PlimailTheme.colors.ink2,
        modifier = Modifier.fillMaxWidth().padding(start = AvatarRow.start, end = 20.dp, top = 14.dp, bottom = 10.dp).semantics { heading() },
    )
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ConversationRowView(row: ConversationRow, state: ChatListUiState, actions: ChatListActions, today: LocalDate, last: Boolean) {
    var menu by remember { mutableStateOf(false) }
    val colors = PlimailTheme.colors
    val c = row.conversation
    // The bot channel is quiet: it shows a count only for a message that mentions the user.
    val quiet = c.bots && !c.mentioned
    val unread = c.unread > 0 && !quiet && !c.silent
    val h24 = uses24Hour()
    val whenText = c.lastMessageAt?.let { whenLabel(it, today, ZoneId.systemDefault()) }?.let {
        when (it) {
            is WhenLabel.Clock -> clockText(it.time, h24)
            WhenLabel.Yesterday -> stringResource(R.string.chat_yesterday)
            is WhenLabel.Day -> it.text
        }
    }
    val unreadText = if (unread) pluralStringResource(R.plurals.chat_unread_description, c.unread, c.unread) else null
    Row(
        Modifier.fillMaxWidth()
            .combinedClickable(onLongClickLabel = stringResource(R.string.chat_row_menu), onLongClick = { menu = true }) { actions.open(c) }
            .padding(start = AvatarRow.start, end = 20.dp)
            .semantics { if (unreadText != null) stateDescription = unreadText }
            .testTag(row.bot?.let { "bot-${it.id}" } ?: "conversation-${c.id}"),
        horizontalArrangement = Arrangement.spacedBy(AvatarRow.gap),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ConversationAvatar(c, AvatarRow.avatar, state.photos, state.presence, botOnline = row.bot?.online == true)
        Box(Modifier.weight(1f).heightIn(min = AvatarRow.minHeight), contentAlignment = Alignment.CenterStart) {
            Row(Modifier.padding(vertical = Space.s4), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s6)) {
                Column(Modifier.weight(1f)) {
                    Text(
                        c.name,
                        style = TextStyle(fontSize = 16.sp, fontWeight = if (unread) FontWeight.SemiBold else FontWeight.Normal),
                        color = if (c.bots || c.muted) colors.ink2 else colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    val preview = row.preview ?: if (c.lastMessageAt == null) stringResource(R.string.chat_no_message) else ""
                    if (preview.isNotEmpty()) Text(
                        preview,
                        style = TextStyle(fontSize = 14.sp, fontWeight = if (unread) FontWeight.Medium else FontWeight.Normal),
                        color = if (unread) colors.inkBody else if (c.bots) colors.ink3 else colors.ink2,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(Space.s2)) {
                    if (whenText != null) {
                        Text(whenText, style = TextStyle(fontSize = 12.sp), color = if (unread) colors.info else colors.ink3, maxLines = 1)
                    }
                    if (unread) UnreadBadge(c.unread)
                    else if (c.newDot) NewDot(label = stringResource(R.string.chat_new_channel))
                    else if (c.muted || c.hasNew) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s2)) {
                        if (c.hasNew) NewDot()
                        if (c.muted) MutedBell()
                    }
                }
            }
            if (!last) RowDivider(Modifier.align(Alignment.BottomCenter))
            ConversationMenu(c, state, menu, { menu = false }, actions)
        }
    }
}

/**
 * The row of the title, the Agenda's own (22 sp semibold, the 16 dp margin, 48 dp touch targets and 20 dp icons): the
 * user's profile button (shared by the three tabs). Like Courrier and Agenda, the header has no creation button: it is the
 * floating one, [NewChatButton].
 */
@Composable
private fun ListHeader() {
    val colors = PlimailTheme.colors
    val hasProfile = LocalProfileEntry.current != null
    Row(Modifier.padding(start = if (hasProfile) Space.s2 else Space.s8, end = Space.s2, top = Space.s2), verticalAlignment = Alignment.CenterVertically) {
        ProfileButton(chatPhoto = true)
        Text(
            stringResource(R.string.chat_title),
            modifier = Modifier.weight(1f).heightIn(min = Size.touch).wrapContentHeight(Alignment.CenterVertically).semantics { heading() },
            style = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.SemiBold),
            color = colors.ink,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/** The floating button's 56 dp and its two 16 dp margins: the last row of the list rests above them. */
private val FLOATING_CLEARANCE = 88.dp

/**
 * « Nouveau message », the shared floating button of Courrier and Agenda at the same place and size; it opens the
 * menu that writes to a person or creates a group.
 */
@Composable
private fun NewChatButton(actions: ChatListActions, canCreateGroup: Boolean, modifier: Modifier) {
    var menu by remember { mutableStateOf(false) }
    val label = stringResource(R.string.chat_new)
    Box(modifier) {
        FloatingButton(
            Symbols.Add,
            label = label,
            // Without the right to create a group the menu would hold one line: the button writes to a person at once.
            onClick = { if (canCreateGroup) menu = true else actions.newMessage() },
            modifier = Modifier.testTag("newChatButton"),
        )
        ThemedMenu(
            expanded = menu,
            onDismiss = { menu = false },
            sections = listOf(
                listOf(
                    MenuAction(stringResource(R.string.chat_new), Symbols.Person, onClick = actions::newMessage),
                    MenuAction(stringResource(R.string.chat_new_group), Symbols.Group, onClick = actions::newGroup),
                ),
            ),
        )
    }
}
