package io.selfhostr.plimail.feature.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.LocalShellChrome
import io.selfhostr.plimail.core.designsystem.MenuAction
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.ThemedMenu
import io.selfhostr.plimail.core.designsystem.MainTab
import io.selfhostr.plimail.core.designsystem.MainTabBar
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.core.designsystem.Chat
import io.selfhostr.plimail.core.designsystem.reportsScroll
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
    fun setStatus(status: ChatStatus?) {}
    fun setCalendarDnd(on: Boolean) {}
    fun setPhoto(uri: String) {}
    fun removePhoto() {}
    fun dismissProfileError() {}
}

@Composable
internal fun ChatListRoute(
    onOpen: (ChatConversation) -> Unit,
    onNew: () -> Unit,
    onNewGroup: () -> Unit,
    onTab: (MainTab) -> Unit = {},
    viewModel: ChatListViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    PollWhileStarted(ChatListViewModel.POLL_MS, viewModel::sync)
    // The Messagerie tab's badge follows what the server counts, while this list is on screen.
    val chrome = LocalShellChrome.current
    LaunchedEffect(state.unreadTotal) { chrome.chat = state.unreadTotal }
    CompositionLocalProvider(LocalChatMedia provides viewModel.media) {
    ChatListScreen(
        state,
        object : ChatListActions {
            override fun open(conversation: ChatConversation) = onOpen(conversation)
            override fun newMessage() = onNew()
            override fun newGroup() = onNewGroup()
            override fun refresh() = viewModel.refresh()
            override fun retry() = viewModel.retry()
            override fun setStatus(status: ChatStatus?) = viewModel.setStatus(status)
            override fun setCalendarDnd(on: Boolean) = viewModel.setCalendarDnd(on)
            override fun setPhoto(uri: String) = viewModel.setPhoto(uri)
            override fun removePhoto() = viewModel.removePhoto()
            override fun dismissProfileError() = viewModel.dismissProfileError()
        },
        onTab,
    )
    }
}

/**
 * Messagerie (iOS `ChatListView`): the teams, then the direct messages, each row with its last message, its time
 * and its unread count. The title, the profile and the compose button sit on the row of the Agenda's title; pull
 * down: reload. Without an organisation the
 * screen says so and offers nothing to write.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ChatListScreen(state: ChatListUiState, actions: ChatListActions, onTab: (MainTab) -> Unit = {}) {
    val colors = PlimailTheme.colors
    Surface(Modifier.fillMaxSize(), color = colors.canvas) {
        Column(Modifier.fillMaxSize()) {
            ListHeader(state, actions)
            Box(Modifier.weight(1f).fillMaxWidth()) {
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
                        state.empty -> ChatEmpty(stringResource(R.string.chat_empty), Symbols.Chat)
                        else -> ConversationList(state, actions)
                    }
                }
            }
            MainTabBar(selected = MainTab.Chat, onSelect = onTab)
        }
    }
}

@Composable
private fun ConversationList(state: ChatListUiState, actions: ChatListActions) {
    val listState = rememberLazyListState()
    val today = LocalDate.now()
    LazyColumn(Modifier.fillMaxSize().reportsScroll(listState), state = listState, contentPadding = PaddingValues(bottom = 16.dp)) {
        val teams = state.teams
        val directs = state.directs
        if (teams.isNotEmpty()) {
            item(key = "h:teams") { SectionTitle(stringResource(R.string.chat_teams), first = true) }
            items(teams, key = { it.conversation.id }) { row -> ConversationRowView(row, today, last = row == teams.last(), state.photos, state.presence) { actions.open(row.conversation) } }
        }
        if (directs.isNotEmpty()) {
            item(key = "h:directs") { SectionTitle(stringResource(R.string.chat_directs), first = teams.isEmpty()) }
            items(directs, key = { it.conversation.id }) { row -> ConversationRowView(row, today, last = row == directs.last(), state.photos, state.presence) { actions.open(row.conversation) } }
        }
    }
}

@Composable
private fun SectionTitle(text: String, first: Boolean) {
    Text(
        text,
        style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.Medium),
        color = PlimailTheme.colors.ink2,
        modifier = Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, top = if (first) 0.dp else 14.dp, bottom = 4.dp)
            .semantics { heading() },
    )
}

@Composable
private fun ConversationRowView(
    row: ConversationRow,
    today: LocalDate,
    last: Boolean,
    photos: Map<String, String>,
    presence: Map<String, ChatStatus>,
    onClick: () -> Unit,
) {
    val colors = PlimailTheme.colors
    val c = row.conversation
    val unread = c.unread > 0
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
        Modifier.fillMaxWidth().background(colors.canvas).clickable(onClick = onClick).padding(start = 16.dp, end = 20.dp)
            .semantics { if (unreadText != null) stateDescription = unreadText }
            .testTag("conversation-${c.id}"),
        horizontalArrangement = Arrangement.spacedBy(Space.s6),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val peerId = c.peer?.id
        ChatAvatar(
            if (c.isTeam) "#" else initialOf(c.name),
            size = 44,
            background = if (c.isTeam) colors.lineStrong else colors.selected,
            photoPath = peerId?.let { photos[it] },
            status = peerId?.let { presence[it] },
        )
        Box(Modifier.weight(1f).heightIn(min = 68.dp), contentAlignment = Alignment.CenterStart) {
            Row(Modifier.padding(vertical = Space.s4), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s6)) {
                Column(Modifier.weight(1f)) {
                    Text(
                        c.name,
                        style = TextStyle(fontSize = 16.sp, fontWeight = if (unread) FontWeight.SemiBold else FontWeight.Normal),
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        row.preview ?: if (c.lastMessageAt == null) stringResource(R.string.chat_no_message) else "",
                        style = TextStyle(fontSize = 14.sp, fontWeight = if (unread) FontWeight.Medium else FontWeight.Normal),
                        color = if (unread) colors.inkBody else colors.ink2,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(Space.s2)) {
                    if (whenText != null) {
                        Text(whenText, style = TextStyle(fontSize = 12.sp), color = if (unread) colors.info else colors.ink3, maxLines = 1)
                    }
                    if (unread) UnreadBadge(c.unread)
                }
            }
            if (!last) RowDivider(Modifier.align(Alignment.BottomCenter))
        }
    }
}

/**
 * The row of the title, the Agenda's own (22 sp semibold, the 16 dp margin, 48 dp touch targets and 20 dp icons): the
 * user's avatar, which opens their chat profile, and the compose button, which writes to a person or, for an
 * organisation admin, creates a group.
 */
@Composable
private fun ListHeader(state: ChatListUiState, actions: ChatListActions) {
    val colors = PlimailTheme.colors
    var menu by remember { mutableStateOf(false) }
    var profile by remember { mutableStateOf(false) }
    Column(Modifier.statusBarsPadding().background(colors.canvas).padding(top = Space.s2, bottom = Space.s4)) {
        Row(Modifier.padding(start = Space.s8, end = Space.s2), verticalAlignment = Alignment.CenterVertically) {
            Text(
                stringResource(R.string.chat_title),
                modifier = Modifier.weight(1f).heightIn(min = Size.touch).wrapContentHeight(Alignment.CenterVertically).semantics { heading() },
                style = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (!state.noOrg) {
                val mine = stringResource(R.string.chat_profile_button)
                Box(
                    Modifier.size(Size.touch).clickable(role = Role.Button, onClickLabel = mine) { profile = true }
                        .semantics { contentDescription = mine }.testTag("profileButton"),
                    contentAlignment = Alignment.Center,
                ) {
                    ChatAvatar(
                        "",
                        size = 30,
                        glyph = Symbols.Person,
                        photoPath = state.mine.photo,
                        status = state.mine.effective,
                    )
                }
                val compose = stringResource(R.string.chat_compose)
                Box(contentAlignment = Alignment.Center) {
                    Box(
                        Modifier.size(Size.touch)
                            .clickable(role = Role.Button, onClickLabel = compose) { if (state.isAdmin) menu = true else actions.newMessage() }
                            .semantics { contentDescription = compose }.testTag("newChatButton"),
                        contentAlignment = Alignment.Center,
                    ) { Icon(Symbols.EditSquare, contentDescription = null, tint = colors.ink, modifier = Modifier.size(20.dp)) }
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
        }
    }
    if (profile) ProfileSheet(state.mine, actions) { profile = false }
}
