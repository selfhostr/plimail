package io.selfhostr.plimail.feature.maillist

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.LabelChips
import io.selfhostr.plimail.core.designsystem.LabelPickerSheet
import io.selfhostr.plimail.core.designsystem.MainTab
import io.selfhostr.plimail.core.designsystem.PlimailIcons
import io.selfhostr.plimail.core.designsystem.MainTabBar
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Radius
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.feature.maillist.data.FailReason
import io.selfhostr.plimail.feature.maillist.data.MailAction

/** A message the list opens: the reader takes the row's id, and its thread when it has several messages. */
data class OpenMessage(val id: String, val threadId: String?, val unified: Boolean = false)

@Composable
fun InboxRoute(
    onOpenMailboxes: () -> Unit,
    onOpenMessage: (OpenMessage) -> Unit,
    onCompose: () -> Unit,
    onSearch: () -> Unit,
    onTab: (MainTab) -> Unit,
    viewModel: InboxViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) { viewModel.resumed() }
    val actions = object : InboxActions {
        override fun openMailboxes() = onOpenMailboxes()
        override fun showAll() = viewModel.showAll()
        override fun showAccount(id: String) = viewModel.showAccount(id)
        override fun refresh() = viewModel.refresh()
        override fun loadMore() = viewModel.loadMore()
        override fun open(item: MessageItem) {
            viewModel.opened(item.id)
            // The reader lists the conversation only when there is one, as the web does.
            onOpenMessage(OpenMessage(item.id, item.threadId.takeIf { item.count > 1 }, unified = viewModel.state.value.selectedAccount == null))
        }
        override fun toggleRead(id: String) = viewModel.toggleRead(id)
        override fun archive(id: String) = viewModel.archive(id)
        override fun trash(id: String) = viewModel.trash(id)
        override fun select(id: String) = viewModel.select(id)
        override fun clearSelection() = viewModel.clearSelection()
        override fun readSelection() = viewModel.readSelection()
        override fun starSelection() = viewModel.starSelection()
        override fun archiveSelection() = viewModel.archiveSelection()
        override fun trashSelection() = viewModel.trashSelection()
        override fun junkSelection() = viewModel.junkSelection()
        override fun notSpamSelection() = viewModel.notSpamSelection()
        override fun labelSelection() = viewModel.labelSelection()
        override fun applyLabels(add: List<String>, remove: List<String>) = viewModel.applyLabels(add, remove)
        override fun closeLabels() = viewModel.closeLabels()
        override fun undo() = viewModel.undo()
        override fun dismissNotice() = viewModel.dismissNotice()
        override fun compose() = onCompose()
        override fun search() = onSearch()
    }
    InboxScreen(state, actions, onTab)
}

/** The mail list of docs/design/mobile/Inbox.dc.html, with the gestures of its README. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun InboxScreen(state: InboxUiState, actions: InboxActions, onTab: (MainTab) -> Unit = {}) {
    val colors = PlimailTheme.colors
    BackHandler(enabled = state.selecting) { actions.clearSelection() }
    state.labelPicker?.let { current ->
        LabelPickerSheet(state.allLabels, current, onApply = actions::applyLabels, onDismiss = actions::closeLabels)
    }
    Column(Modifier.fillMaxSize().background(colors.canvas)) {
        Column(Modifier.statusBarsPadding()) {
            if (state.selecting) SelectionBar(state, actions) else Header(state, actions)
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            // No sync button: a pull syncs, and screen readers get it as an action of the list.
            val syncLabel = stringResource(R.string.mail_sync)
            PullToRefreshBox(
                isRefreshing = state.refreshing,
                onRefresh = actions::refresh,
                modifier = Modifier.fillMaxSize().semantics {
                    customActions = listOf(CustomAccessibilityAction(syncLabel) { actions.refresh(); true })
                },
            ) {
                MessageList(state, actions)
            }
            if (!state.selecting) {
                ComposeButton(actions::compose, Modifier.align(Alignment.BottomEnd).padding(Space.s8))
            }
            state.notice?.let { notice ->
                Toast(
                    notice,
                    actions,
                    Modifier.align(Alignment.BottomCenter).padding(start = Space.s8, end = Space.s8, bottom = 84.dp),
                )
            }
        }
        MainTabBar(selected = MainTab.Mail, onSelect = onTab)
    }
}

@Composable
private fun Header(state: InboxUiState, actions: InboxActions) {
    val colors = PlimailTheme.colors
    Column(
        Modifier.padding(start = Space.s8, end = Space.s8, top = Space.s4, bottom = Space.s4),
        verticalArrangement = Arrangement.spacedBy(Space.s6),
    ) {
        // The title shares the top line with the mailboxes button (retour 86): no sync button, a pull on the
        // list syncs.
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = actions::openMailboxes, modifier = Modifier.offset(x = (-10).dp).size(Size.touch)) {
                Icon(PlimailIcons.Menu, stringResource(R.string.mail_mailboxes), tint = colors.ink, modifier = Modifier.size(24.dp))
            }
            val title = when (val t = state.title) {
                InboxTitle.Unified -> stringResource(R.string.mail_unified)
                is InboxTitle.Folder -> folderLabel(t.kind)
                is InboxTitle.Label -> t.name
            }
            Text(
                title,
                style = TextStyle(fontSize = 30.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.3).sp),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).offset(x = (-4).dp).semantics { heading() },
            )
        }
        if (state.accounts.size > 1) AccountPills(state, actions)
        SearchField(actions::search)
    }
}

@Composable
private fun AccountPills(state: InboxUiState, actions: InboxActions) {
    val colors = PlimailTheme.colors
    LazyRow(horizontalArrangement = Arrangement.spacedBy(Space.s4), verticalAlignment = Alignment.CenterVertically) {
        item {
            val all = state.selectedAccount == null
            Box(
                Modifier.clip(RoundedCornerShape(24.dp))
                    .clickable(role = Role.Tab, onClick = actions::showAll)
                    .semantics { selected = all }
                    // The pill stays 32 dp tall; its touch target is the 48 dp around it.
                    .minimumInteractiveComponentSize()
                    .height(32.dp).clip(RoundedCornerShape(16.dp))
                    .background(if (all) colors.ink else colors.surface2)
                    .padding(horizontal = Space.s6),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    stringResource(R.string.mail_all),
                    style = TextStyle(fontSize = FontSize.md, fontWeight = FontWeight.SemiBold),
                    color = if (all) colors.canvas else colors.ink,
                )
            }
        }
        items(state.accounts, key = { it.id }) { chip ->
            val current = state.selectedAccount == chip.id
            val label = stringResource(R.string.mail_account_of, chip.initials)
            AccountBadge(
                chip,
                size = 32.dp,
                fontSize = FontSize.sm,
                ringed = current,
                modifier = Modifier.clip(CircleShape).clickable(role = Role.Tab) { actions.showAccount(chip.id) }
                    .semantics {
                        selected = current
                        contentDescription = label
                    }
                    .minimumInteractiveComponentSize(),
            )
        }
    }
}

@Composable
private fun SearchField(onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Row(
        Modifier.fillMaxWidth().heightIn(min = Size.touch).clip(RoundedCornerShape(Radius.field)).background(colors.surface2)
            .clickable(role = Role.Button, onClick = onClick).padding(horizontal = Space.s6),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.s4),
    ) {
        Icon(PlimailIcons.Search, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(16.dp))
        Text(stringResource(R.string.mail_search), style = TextStyle(fontSize = FontSize.lg), color = colors.ink2)
    }
}

@Composable
private fun SelectionBar(state: InboxUiState, actions: InboxActions) {
    val colors = PlimailTheme.colors
    Row(
        Modifier.fillMaxWidth().padding(horizontal = Space.s4, vertical = Space.s4),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconButton(onClick = actions::clearSelection, modifier = Modifier.size(Size.touch)) {
            Icon(PlimailIcons.Close, stringResource(R.string.mail_cancel_selection), tint = colors.ink, modifier = Modifier.size(20.dp))
        }
        Text(
            pluralStringResource(R.plurals.mail_selected, state.selection.size, state.selection.size),
            style = TextStyle(fontSize = FontSize.navTitle, fontWeight = FontWeight.SemiBold),
            color = colors.ink,
            modifier = Modifier.weight(1f).padding(start = Space.s2),
        )
        BarAction(
            if (state.selectionHasUnread) PlimailIcons.MarkRead else PlimailIcons.Mail,
            stringResource(if (state.selectionHasUnread) R.string.mail_mark_read else R.string.mail_mark_unread),
            actions::readSelection,
        )
        BarAction(
            PlimailIcons.Star,
            stringResource(if (state.selectionAllStarred) R.string.mail_unstar else R.string.mail_star),
            actions::starSelection,
        )
        BarAction(PlimailIcons.Archive, stringResource(R.string.mail_archive), actions::archiveSelection)
        var more by remember { mutableStateOf(false) }
        Box {
            BarAction(Symbols.MoreHoriz, stringResource(R.string.mail_more)) { more = true }
            DropdownMenu(expanded = more, onDismissRequest = { more = false }, containerColor = colors.surfaceRaised) {
                MoreItem(Symbols.Notes, stringResource(R.string.mail_labels)) { more = false; actions.labelSelection() }
                if (state.inJunk) {
                    MoreItem(Symbols.Inbox, stringResource(R.string.mail_not_spam)) { more = false; actions.notSpamSelection() }
                } else {
                    MoreItem(PlimailIcons.Warning, stringResource(R.string.mail_junk)) { more = false; actions.junkSelection() }
                }
            }
        }
        BarAction(PlimailIcons.Trash, stringResource(R.string.mail_trash), actions::trashSelection)
    }
    HorizontalDivider(color = colors.line)
}

@Composable
private fun MoreItem(icon: ImageVector, label: String, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    DropdownMenuItem(
        text = { Text(label, style = TextStyle(fontSize = FontSize.input), color = colors.ink) },
        leadingIcon = { Icon(icon, contentDescription = null, tint = colors.ink, modifier = Modifier.size(22.dp)) },
        onClick = onClick,
        modifier = Modifier.heightIn(min = Size.touch),
    )
}

@Composable
private fun BarAction(icon: ImageVector, label: String, onClick: () -> Unit) {
    IconButton(onClick = onClick, modifier = Modifier.size(Size.touch)) {
        Icon(icon, contentDescription = label, tint = PlimailTheme.colors.ink, modifier = Modifier.size(22.dp))
    }
}

@Composable
private fun MessageList(state: InboxUiState, actions: InboxActions) {
    val colors = PlimailTheme.colors
    val listState = rememberLazyListState()
    val nearEnd by remember {
        derivedStateOf {
            val info = listState.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull()?.index ?: 0
            info.totalItemsCount > 0 && last >= info.totalItemsCount - LOAD_AHEAD
        }
    }
    LaunchedEffect(nearEnd, state.rows.size, state.endReached) {
        if (nearEnd && !state.endReached) actions.loadMore()
    }
    LazyColumn(state = listState, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 96.dp)) {
        if (state.loading) {
            item(key = "loading") { Spinner() }
            return@LazyColumn
        }
        if (state.rows.isEmpty()) {
            item(key = "empty") {
                Text(
                    stringResource(R.string.mail_empty),
                    style = TextStyle(fontSize = FontSize.base),
                    color = colors.ink2,
                    modifier = Modifier.fillMaxWidth().padding(Space.s12),
                )
            }
            return@LazyColumn
        }
        var group: Boolean? = null
        state.rows.forEach { row ->
            if (row.today != group) {
                group = row.today
                val label = if (row.today) R.string.mail_today else R.string.mail_older
                item(key = "group-${row.id}", contentType = "group") { GroupLabel(stringResource(label), first = row.today) }
            }
            item(key = row.id, contentType = "row") {
                val selected = row.id in state.selection
                SwipeRow(
                    unread = row.unread,
                    enabled = !state.selecting,
                    onToggleRead = { actions.toggleRead(row.id) },
                    onArchive = { actions.archive(row.id) },
                    onTrash = { actions.trash(row.id) },
                ) {
                    MessageRow(
                        row,
                        selected = selected,
                        onClick = { if (state.selecting) actions.select(row.id) else actions.open(row) },
                        onLongClick = { actions.select(row.id) },
                    )
                }
            }
        }
        if (state.loadingMore) item(key = "more") { Spinner() }
    }
}

@Composable
private fun GroupLabel(text: String, first: Boolean) {
    Text(
        text,
        style = TextStyle(fontSize = FontSize.md, fontWeight = FontWeight.Medium),
        color = PlimailTheme.colors.ink2,
        modifier = Modifier.fillMaxWidth().padding(start = Space.s8, end = Space.s8, top = if (first) Space.s5 else Space.s7, bottom = Space.s2)
            .semantics { heading() },
    )
}

@Composable
internal fun Spinner() {
    Box(Modifier.fillMaxWidth().padding(Space.s10), contentAlignment = Alignment.Center) {
        CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp, color = PlimailTheme.colors.ink2)
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun MessageRow(row: MessageItem, selected: Boolean, onClick: () -> Unit, onLongClick: () -> Unit) {
    val colors = PlimailTheme.colors
    val weight = if (row.unread) FontWeight.SemiBold else FontWeight.Normal
    val unreadLabel = stringResource(R.string.mail_unread)
    val selectLabel = stringResource(R.string.mail_select)
    Column(Modifier.fillMaxWidth().background(if (selected) colors.selected else colors.canvas)) {
        Row(
            Modifier.fillMaxWidth()
                .combinedClickable(onClick = onClick, onLongClick = onLongClick, onLongClickLabel = selectLabel)
                .semantics {
                    this.selected = selected
                    if (row.unread) contentDescription = unreadLabel
                }
                .padding(horizontal = Space.s8, vertical = Space.s6),
            horizontalArrangement = Arrangement.spacedBy(Space.s6),
        ) {
            Avatar(row, selected)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(Space.s1)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s3)) {
                    Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s3)) {
                        Text(
                            row.sender.ifEmpty { stringResource(R.string.mail_unknown_sender) },
                            style = TextStyle(fontSize = FontSize.lg, fontWeight = weight),
                            color = colors.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                        if (row.count > 1) {
                            val countLabel = pluralStringResource(R.plurals.mail_thread_count, row.count, row.count)
                            Text(
                                row.count.toString(),
                                style = TextStyle(fontSize = FontSize.md),
                                color = colors.ink2,
                                modifier = Modifier.semantics { contentDescription = countLabel },
                            )
                        }
                    }
                    row.accountColor?.let {
                        Box(Modifier.size(6.dp).clip(CircleShape).background(Color(it)))
                    }
                    Text(timeText(row.time), style = TextStyle(fontSize = FontSize.md), color = colors.ink2)
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s3)) {
                    Text(
                        row.subject ?: stringResource(R.string.mail_no_subject),
                        style = TextStyle(fontSize = FontSize.base, fontWeight = weight),
                        color = colors.inkBody,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    if (row.attachments) {
                        Icon(PlimailIcons.Paperclip, stringResource(R.string.mail_attachment), tint = colors.ink2, modifier = Modifier.size(14.dp))
                    }
                    if (row.starred) {
                        Icon(PlimailIcons.Star, stringResource(R.string.mail_starred), tint = colors.advisory, modifier = Modifier.size(14.dp))
                    }
                }
                row.preview?.let {
                    Text(
                        it,
                        style = TextStyle(fontSize = FontSize.md),
                        color = colors.ink2,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                LabelChips(row.labels, Modifier.padding(top = Space.s1))
            }
        }
        HorizontalDivider(color = colors.line)
    }
}

@Composable
private fun Avatar(row: MessageItem, selected: Boolean) {
    val colors = PlimailTheme.colors
    Box {
        Box(
            Modifier.size(40.dp).clip(CircleShape)
                .background(
                    when {
                        selected -> colors.info
                        row.sender.hashCode() % 2 == 0 -> colors.selected
                        else -> colors.lineStrong
                    },
                ),
            contentAlignment = Alignment.Center,
        ) {
            if (selected) {
                Icon(PlimailIcons.Check, contentDescription = null, tint = colors.canvas, modifier = Modifier.size(20.dp))
            } else {
                Text(row.initial, style = TextStyle(fontSize = FontSize.lg, fontWeight = FontWeight.SemiBold), color = colors.ink)
            }
        }
        if (row.unread && !selected) {
            Box(Modifier.offset(x = (-6).dp, y = 16.dp).size(8.dp).clip(CircleShape).background(colors.info))
        }
    }
}

@Composable
private fun timeText(time: ListTime): String = when (time) {
    is ListTime.Clock -> time.text
    ListTime.Yesterday -> stringResource(R.string.mail_yesterday)
    is ListTime.Day -> time.text
    ListTime.Unknown -> ""
}

@Composable
private fun ComposeButton(onClick: () -> Unit, modifier: Modifier) {
    val colors = PlimailTheme.colors
    Row(
        modifier.height(Size.button).clip(RoundedCornerShape(26.dp)).background(colors.primary)
            .clickable(role = Role.Button, onClick = onClick).padding(horizontal = Space.s10),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.s4),
    ) {
        Icon(PlimailIcons.Compose, contentDescription = null, tint = colors.onPrimary, modifier = Modifier.size(18.dp))
        Text(stringResource(R.string.mail_compose), style = TextStyle(fontSize = FontSize.lg, fontWeight = FontWeight.SemiBold), color = colors.onPrimary)
    }
}

@Composable
private fun Toast(notice: Notice, actions: InboxActions, modifier: Modifier) {
    val colors = PlimailTheme.colors
    Row(
        modifier.fillMaxWidth().heightIn(min = Size.touch).clip(RoundedCornerShape(Radius.field)).background(colors.ink)
            .padding(start = Space.s8, end = Space.s2),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            noticeText(notice),
            style = TextStyle(fontSize = FontSize.base),
            color = colors.canvas,
            modifier = Modifier.weight(1f).padding(vertical = Space.s5),
        )
        Spacer(Modifier.width(Space.s6))
    }
}

@Composable
private fun noticeText(notice: Notice): String = when (notice) {
    Notice.SyncLimited -> stringResource(R.string.mail_sync_limited)
    Notice.Offline -> stringResource(R.string.mail_offline)
    is Notice.Failed -> stringResource(
        when (notice.failure.reason) {
            FailReason.Network -> R.string.mail_error_network
            FailReason.Offline -> R.string.mail_error_offline
            FailReason.NoArchiveFolder -> R.string.mail_error_no_archive_folder
            FailReason.NoTrash -> R.string.mail_error_no_trash
            FailReason.NoJunkFolder -> R.string.mail_error_no_junk
            FailReason.Changed -> R.string.mail_error_changed
            FailReason.NotFound -> R.string.mail_error_not_found
            FailReason.Other -> when (notice.failure.action) {
                MailAction.Read -> R.string.mail_error_read
                MailAction.Unread -> R.string.mail_error_unread
                MailAction.Star -> R.string.mail_error_star
                MailAction.Unstar -> R.string.mail_error_unstar
                MailAction.Archive -> R.string.mail_error_archive
                MailAction.Delete -> R.string.mail_error_delete
                MailAction.Junk -> R.string.mail_error_junk
                MailAction.NotSpam -> R.string.mail_error_not_spam
                MailAction.Label -> R.string.mail_error_label
            }
        },
    )
}

/** Rows left before the end of what is loaded when the next page is asked for. */
private const val LOAD_AHEAD = 10

/** Custom accessibility actions for the swipes, for TalkBack and switch access. */
@Composable
internal fun swipeActions(unread: Boolean, onToggleRead: () -> Unit, onArchive: () -> Unit, onTrash: () -> Unit): List<CustomAccessibilityAction> {
    val read = stringResource(if (unread) R.string.mail_mark_read else R.string.mail_mark_unread)
    val archive = stringResource(R.string.mail_archive)
    val trash = stringResource(R.string.mail_trash)
    return listOf(
        CustomAccessibilityAction(read) { onToggleRead(); true },
        CustomAccessibilityAction(archive) { onArchive(); true },
        CustomAccessibilityAction(trash) { onTrash(); true },
    )
}

internal fun Modifier.swipeSemantics(actions: List<CustomAccessibilityAction>, enabled: Boolean) =
    if (enabled) semantics { customActions = actions } else this
