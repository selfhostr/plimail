package io.selfhostr.plimail.feature.maillist

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.testTag
import kotlinx.coroutines.launch
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import io.selfhostr.plimail.core.designsystem.FloatingButton
import io.selfhostr.plimail.core.designsystem.LabelPickerSheet
import io.selfhostr.plimail.core.designsystem.LocalProfileEntry
import io.selfhostr.plimail.core.designsystem.LocalShellChrome
import io.selfhostr.plimail.core.designsystem.ProfileButton
import io.selfhostr.plimail.core.designsystem.holdsToastAbove
import io.selfhostr.plimail.core.designsystem.MainTab
import io.selfhostr.plimail.core.designsystem.MainTabBar
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.SearchCapsule
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.core.designsystem.reportsScroll
import io.selfhostr.plimail.feature.maillist.data.FaviconSource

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
    // Each time the screen is in front: back from another screen, or the app brought back with its icon.
    LifecycleResumeEffect(viewModel) {
        viewModel.resumed()
        onPauseOrDispose {}
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(viewModel, lifecycle) { lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { viewModel.follow() } }
    val actions = object : InboxActions {
        override fun openMailboxes() = onOpenMailboxes()
        override fun showAll() = viewModel.showAll()
        override fun showAccount(id: String) = viewModel.showAccount(id)
        override fun refresh() = viewModel.refresh()
        override fun loadMore() = viewModel.loadMore()
        override fun open(item: MessageItem) {
            viewModel.opened(item.id)
            // The reader lists the conversation only when there is one, as the web does.
            val title = viewModel.state.value.title
            val unified = title == InboxTitle.Unified || title == InboxTitle.Promotions || title is InboxTitle.Label
            onOpenMessage(OpenMessage(item.id, item.threadId.takeIf { item.count > 1 }, unified = unified))
        }
        override fun toggleRead(id: String) = viewModel.toggleRead(id)
        override fun toggleStar(id: String) = viewModel.toggleStar(id)
        override fun archive(id: String) = viewModel.archive(id)
        override fun trash(id: String) = viewModel.trash(id)
        override fun junk(id: String) = viewModel.junk(id)
        override fun notSpam(id: String) = viewModel.notSpam(id)
        override fun select(id: String) = viewModel.select(id)
        override fun toggleSelectAll() = viewModel.toggleSelectAll()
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
        override fun askMarkAllRead() = viewModel.askMarkAllRead()
        override fun confirmMarkAllRead() = viewModel.confirmMarkAllRead()
        override fun dismissMarkAllRead() = viewModel.dismissMarkAllRead()
        override fun moveSelection() = viewModel.moveSelection()
        override fun moveTo(target: MoveTarget) = viewModel.moveTo(target)
        override fun closeMove() = viewModel.closeMove()
        override fun undo() = viewModel.undo()
        override fun dismissNotice() = viewModel.dismissNotice()
        override fun topSeen() = viewModel.topSeen()
        override fun shown(first: String, last: String) = viewModel.shown(first, last)
        override fun touched(down: Boolean) = viewModel.touched(down)
        override fun compose() = onCompose()
        override fun search() = onSearch()
    }
    InboxScreen(state, actions, onTab, viewModel.favicons)
}

/**
 * Courrier (iOS `InboxView`): the Gmail-like capsule (the menu opens Boîtes, a tap the search), what is shown in small
 * under it, the account chips, then the rows. The capsule and the chips give way while the list is read downward,
 * and always come back for a selection. « Nouveau message » and the bar are hidden while selecting, where the
 * selection's bar takes the bottom. Pull down: sync.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun InboxScreen(
    state: InboxUiState,
    actions: InboxActions,
    onTab: (MainTab) -> Unit = {},
    favicons: FaviconSource? = null,
) {
    val colors = PlimailTheme.colors
    val chrome = LocalShellChrome.current
    val showsHeader = state.selecting || !chrome.scrolledDown
    BackHandler(enabled = state.selecting) { actions.clearSelection() }
    SelectionStartFeedback(state.selecting)
    state.labelPicker?.let { current ->
        LabelPickerSheet(state.allLabels, current, onApply = actions::applyLabels, onDismiss = actions::closeLabels)
    }
    if (state.confirmMarkAll) MarkAllDialog(titleText(state.title), actions::confirmMarkAllRead, actions::dismissMarkAllRead)
    state.movePicker?.let { MoveSheet(it, actions) }
    CompositionLocalProvider(LocalFavicons provides favicons) {
        Scaffold(
            containerColor = colors.canvas,
            contentWindowInsets = WindowInsets(0, 0, 0, 0),
            bottomBar = {
                if (state.selecting) SelectionBar(state, actions) else MainTabBar(selected = MainTab.Mail, onSelect = onTab)
            },
            floatingActionButton = {
                if (!state.selecting) {
                    FloatingButton(Symbols.Add, stringResource(R.string.mail_compose), actions::compose)
                }
            },
        ) { padding ->
            Column(Modifier.padding(padding).fillMaxSize().statusBarsPadding()) {
                AnimatedVisibility(
                    visible = showsHeader,
                    enter = expandVertically(tween(220)) + fadeIn(tween(220)),
                    exit = shrinkVertically(tween(220)) + fadeOut(tween(220)),
                ) {
                    Header(state, actions, onContacts = { onTab(MainTab.Contacts) })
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
                    state.notice?.let { ListToast(noticeText(it), Modifier.align(Alignment.BottomCenter).padding(bottom = 72.dp)) }
                }
            }
        }
    }
}

@Composable
private fun Header(state: InboxUiState, actions: InboxActions, onContacts: () -> Unit) {
    val colors = PlimailTheme.colors
    Column(Modifier.fillMaxWidth().padding(bottom = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (state.selecting) {
            SelectionHeader(state, actions)
        } else {
            // The row of the title, the same as Agenda's and Messagerie's: the user's button, then « Courrier ».
            val hasProfile = LocalProfileEntry.current != null
            Row(Modifier.padding(start = if (hasProfile) 4.dp else 16.dp, end = 4.dp, top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                ProfileButton()
                Text(
                    stringResource(R.string.mail_title),
                    modifier = Modifier.weight(1f).heightIn(min = 48.dp).wrapContentHeight(Alignment.CenterVertically).semantics { heading() },
                    style = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            // Then one capsule, as in Gmail: the menu, the search, and the Contacts icon at its end. The name of what is
            // shown goes below, small.
            SearchCapsule(
                prompt = stringResource(R.string.mail_search_prompt),
                text = "",
                onTextChange = {},
                active = false,
                onMenu = actions::openMailboxes,
                onOpen = actions::search,
                onBack = {},
                menuLabel = stringResource(R.string.mail_mailboxes),
                // Contacts is not a tab: its icon sits at the end of the capsule.
                trailing = {
                    val contacts = stringResource(R.string.mail_contacts)
                    Box(
                        Modifier.size(48.dp).clickable(role = Role.Button, onClick = onContacts)
                            .semantics { contentDescription = contacts }.testTag("contactsButton"),
                        contentAlignment = Alignment.Center,
                    ) { Icon(Symbols.Group, contentDescription = null, tint = colors.ink, modifier = Modifier.size(24.dp)) }
                },
            )
            Place(state.title)
        }
        when {
            state.offline -> ListBanner(stringResource(R.string.mail_offline_banner), Symbols.Sync)
            state.stale && state.rows.isNotEmpty() -> ListBanner(stringResource(R.string.mail_stale_banner), Symbols.Warning)
        }
        // Inside one mailbox or one folder the line above says where one is: no other mailbox is offered there.
        if (state.title == InboxTitle.Unified) AccountChips(state, actions)
    }
}

/**
 * Where one is, in small: « Toutes les boîtes »; in a mailbox its colour, « Boîte de réception » and its name; in another
 * folder the mailbox's colour and the folder's name (a screen reader also hears whose it is).
 */
@Composable
private fun Place(title: InboxTitle) {
    val colors = PlimailTheme.colors
    val account = when (title) {
        is InboxTitle.Account -> title.account
        is InboxTitle.Folder -> title.account
        else -> null
    }
    val name = if (title is InboxTitle.Account) stringResource(R.string.folder_inbox) else titleText(title)
    val spoken = if (account == null) name else "$name, ${account.name}"
    Row(
        Modifier.padding(horizontal = 20.dp).clearAndSetSemantics { contentDescription = spoken; heading(); testTag = "place" },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (account != null) Box(Modifier.size(8.dp).background(Color(account.color), CircleShape))
        Text(name, style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.Medium), color = if (account == null) colors.ink2 else colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
        if (title is InboxTitle.Account) {
            Text(title.account.name, style = TextStyle(fontSize = 13.sp), color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
        }
    }
}

/** « N sélectionné(s) », « Tout sélectionner », the « … » of « Tout marquer comme lu », « Terminé ». */
@Composable
private fun SelectionHeader(state: InboxUiState, actions: InboxActions) {
    val colors = PlimailTheme.colors
    Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        // « Tout sélectionner » shrinks to 12 sp in 106 dp at most (iOS minimumScaleFactor(0.8)); the count takes the rest.
        Text(
            pluralStringResource(R.plurals.mail_selected_count, state.selection.size, state.selection.size),
            style = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.SemiBold),
            color = colors.ink,
            maxLines = 1,
            softWrap = false,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(start = 12.dp).weight(1f).semantics { heading() },
        )
        Box(Modifier.widthIn(max = 106.dp), contentAlignment = Alignment.CenterEnd) {
            HeaderTextButton(
                stringResource(if (state.allSelected) R.string.mail_deselect_all else R.string.mail_select_all),
                actions::toggleSelectAll,
                shrinks = true,
            )
        }
        if (state.canMarkAll) {
            var open by remember { mutableStateOf(false) }
            val more = stringResource(R.string.mail_more)
            Box {
                Box(
                    Modifier.size(48.dp).clickable(role = Role.Button) { open = true }.semantics { contentDescription = more },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Symbols.MoreHoriz, contentDescription = null, tint = colors.info, modifier = Modifier.size(22.dp))
                }
                DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = colors.surfaceRaised) {
                    MenuItem(Symbols.Drafts, stringResource(R.string.mail_mark_all_read)) {
                        open = false
                        actions.askMarkAllRead()
                    }
                }
            }
        }
        Box(Modifier.padding(start = 8.dp, end = 12.dp)) { HeaderTextButton(stringResource(R.string.mail_done), actions::clearSelection) }
    }
}

@Composable
private fun HeaderTextButton(text: String, onClick: () -> Unit, shrinks: Boolean = false) {
    val color = PlimailTheme.colors.info
    Box(
        // 44 on iOS; 48, Android's smallest target.
        Modifier.heightIn(min = 48.dp).widthIn(min = 48.dp).clickable(role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        if (shrinks) {
            BasicText(
                text,
                style = TextStyle(fontSize = 15.sp, color = color),
                maxLines = 1,
                softWrap = false,
                overflow = TextOverflow.Clip,
                autoSize = TextAutoSize.StepBased(minFontSize = 12.sp, maxFontSize = 15.sp),
            )
        } else {
            Text(text, style = TextStyle(fontSize = 15.sp), color = color, maxLines = 1)
        }
    }
}

/** In « Toutes les boîtes »: « Toutes », lit, then each account by its name, which opens it. */
@Composable
private fun AccountChips(state: InboxUiState, actions: InboxActions) {
    LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        item(key = "all") { FilterChip(stringResource(R.string.mail_all), true, actions::showAll) }
        items(state.accounts, key = { it.id }) { chip ->
            FilterChip(chip.name, false) { actions.showAccount(chip.id) }
        }
    }
}

@Composable
private fun titleText(title: InboxTitle): String = when (title) {
    InboxTitle.Unified -> stringResource(R.string.mail_unified)
    InboxTitle.Promotions -> stringResource(R.string.promo_title)
    is InboxTitle.Account -> title.account.name
    is InboxTitle.Folder -> folderLabel(title.kind)
    is InboxTitle.Label -> title.name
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
    // At its top the list stays at its top, whatever comes in above (new mails, a mail given back by a refused archive);
    // read lower, nothing moves and a pill says how many came in. The count lives in the view model: leaving the screen
    // does not lose it, and only seeing the top clears it.
    val firstId = state.rows.firstOrNull()?.id
    val before = remember { arrayOfNulls<String>(1) }
    val newMails = state.newMails
    SideEffect {
        // Before the new layout: the list still tells where it was.
        val atTop = listState.firstVisibleItemIndex == 0 && listState.firstVisibleItemScrollOffset == 0
        val changed = before[0] != null && firstId != null && firstId != before[0]
        if (atTop && (changed || newMails > 0)) listState.requestScrollToItem(0)
        if (atTop && newMails > 0) actions.topSeen()
        if (firstId != null) before[0] = firstId
    }
    LaunchedEffect(listState) {
        snapshotFlow { listState.firstVisibleItemIndex == 0 && listState.firstVisibleItemScrollOffset == 0 }
            .collect { if (it) actions.topSeen() }
    }
    val current by rememberUpdatedState(actions)
    LaunchedEffect(listState) {
        snapshotFlow { listState.layoutInfo.visibleItemsInfo.filter { it.contentType == "row" }.let { it.firstOrNull()?.key to it.lastOrNull()?.key } }
            .collect { (first, last) -> if (first is String && last is String) current.shown(first, last) }
    }
    DisposableEffect(Unit) { onDispose { current.touched(false) } }
    val scope = rememberCoroutineScope()
    Box(
        // Only looked at: the rows and the scroll get every touch.
        Modifier.fillMaxSize().pointerInput(Unit) {
            awaitPointerEventScope { while (true) current.touched(awaitPointerEvent(PointerEventPass.Initial).changes.any { it.pressed }) }
        },
    ) {
        LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxSize().reportsScroll(listState),
            // Room for « Nouveau message » over the last row.
            contentPadding = PaddingValues(bottom = 88.dp),
        ) {
            if (state.loading) {
                item(key = "loading") { Spinner() }
                return@LazyColumn
            }
            if (state.rows.isEmpty() && state.endReached) {
                item(key = "empty") {
                    Box(Modifier.fillParentMaxSize(), contentAlignment = Alignment.Center) {
                        if (state.stale && !state.offline) {
                            EmptyState(stringResource(R.string.mail_load_failed), Symbols.Warning, retry = actions::refresh)
                        } else {
                            EmptyState(stringResource(R.string.mail_empty), Symbols.Inbox)
                        }
                    }
                }
                return@LazyColumn
            }
            itemsIndexed(state.rows, key = { _, row -> row.id }, contentType = { _, _ -> "row" }) { index, row ->
                ListRow(row, index, state, actions)
            }
            if (!state.endReached) {
                item(key = "more") {
                    Box(Modifier.fillMaxWidth().heightIn(min = 56.dp), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp, color = colors.ink2)
                    }
                }
            }
        }
        if (newMails > 0) {
            val text = pluralStringResource(if (state.newMailsMore) R.plurals.mail_new_above_more else R.plurals.mail_new_above, newMails, newMails)
            Box(
                Modifier.align(Alignment.TopCenter).padding(top = 8.dp).heightIn(min = 48.dp)
                    .clip(RoundedCornerShape(24.dp)).background(colors.primary)
                    .clickable(role = Role.Button) { scope.launch { listState.animateScrollToItem(0) } }
                    .padding(horizontal = 18.dp)
                    .semantics { liveRegion = LiveRegionMode.Polite }
                    .testTag("newMail"),
                contentAlignment = Alignment.Center,
            ) { Text(text, style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.SemiBold), color = colors.onPrimary) }
        }
    }
}

@Composable
private fun ListRow(row: MessageItem, index: Int, state: InboxUiState, actions: InboxActions) {
    val colors = PlimailTheme.colors
    val selected = row.id in state.selection
    val readLabel = stringResource(if (row.unread) R.string.mail_swipe_read else R.string.mail_swipe_unread)
    val trash = stringResource(R.string.mail_trash)
    val archive = stringResource(R.string.mail_archive)
    val junk = stringResource(if (state.inJunk) R.string.mail_not_spam else R.string.mail_junk)
    val open = stringResource(R.string.mail_open)
    val star = stringResource(if (row.starred) R.string.mail_unstar else R.string.mail_star)
    val select = stringResource(R.string.mail_select)
    val junkAction = { if (state.inJunk) actions.notSpam(row.id) else actions.junk(row.id) }
    SwipeRow(
        enabled = !state.selecting,
        leading = SwipeAction(if (row.unread) Symbols.Drafts else Symbols.MarkEmailUnread, readLabel, colors.info) { actions.toggleRead(row.id) },
        trailing = listOf(
            SwipeAction(Symbols.Delete, trash, colors.warning) { actions.trash(row.id) },
            SwipeAction(Symbols.Archive, archive, colors.connector) { actions.archive(row.id) },
            SwipeAction(if (state.inJunk) Symbols.MoveToInbox else Symbols.Report, junk, colors.ink3) { junkAction() },
        ),
        accessibility = listOf(
            CustomAccessibilityAction(open) { actions.open(row); true },
            CustomAccessibilityAction(readLabel) { actions.toggleRead(row.id); true },
            CustomAccessibilityAction(star) { actions.toggleStar(row.id); true },
            CustomAccessibilityAction(archive) { actions.archive(row.id); true },
            CustomAccessibilityAction(trash) { actions.trash(row.id); true },
            CustomAccessibilityAction(select) { actions.select(row.id); true },
        ),
    ) {
        MessageRow(
            row,
            index = index,
            selected = selected,
            onClick = { if (state.selecting) actions.select(row.id) else actions.open(row) },
            onLongClick = { if (!state.selecting) actions.select(row.id) },
            onAvatarClick = { actions.select(row.id) },
        )
    }
}

/**
 * A firm tap when the selection starts (iOS `.sensoryFeedback(.impact(weight: .medium))` on `selection != nil`):
 * once on the way in, not on each row added, not on a screen that opens already selecting.
 */
@Composable
internal fun SelectionStartFeedback(selecting: Boolean) {
    val haptics = LocalHapticFeedback.current
    var was by remember { mutableStateOf(selecting) }
    LaunchedEffect(selecting) {
        if (selecting && !was) haptics.performHapticFeedback(HapticFeedbackType.LongPress)
        was = selecting
    }
}

@Composable
internal fun Spinner() {
    Box(Modifier.fillMaxWidth().padding(32.dp), contentAlignment = Alignment.Center) {
        CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp, color = PlimailTheme.colors.ink2)
    }
}

/** The selection's bar at the bottom (iOS `selectionBar`): read, archive, move, trash, and « Plus ». */
@Composable
private fun SelectionBar(state: InboxUiState, actions: InboxActions) {
    val colors = PlimailTheme.colors
    val none = state.selection.isEmpty()
    val allRead = !state.selectionHasUnread
    Column(Modifier.fillMaxWidth().holdsToastAbove().background(colors.canvas).navigationBarsPadding()) {
        RowDivider()
        Row(Modifier.fillMaxWidth().alpha(if (none) 0.4f else 1f), verticalAlignment = Alignment.CenterVertically) {
            BarButton(
                if (allRead) Symbols.MarkEmailUnread else Symbols.Drafts,
                stringResource(if (allRead) R.string.mail_mark_unread else R.string.mail_mark_read),
                enabled = !none,
                onClick = actions::readSelection,
            )
            BarButton(Symbols.Archive, stringResource(R.string.mail_archive), enabled = !none, onClick = actions::archiveSelection)
            BarButton(
                Symbols.Folder,
                stringResource(R.string.mail_move),
                enabled = !none && state.selectionOneAccount,
                onClick = actions::moveSelection,
            )
            BarButton(Symbols.Delete, stringResource(R.string.mail_trash), enabled = !none, onClick = actions::trashSelection)
            var more by remember { mutableStateOf(false) }
            Box(Modifier.weight(1f)) {
                SelectionLabel(Symbols.MoreHoriz, stringResource(R.string.mail_more_short), enabled = !none) { more = true }
                DropdownMenu(expanded = more, onDismissRequest = { more = false }, containerColor = colors.surfaceRaised) {
                    MenuItem(
                        if (state.selectionAllStarred) Symbols.Star else Symbols.StarFilled,
                        stringResource(if (state.selectionAllStarred) R.string.mail_unstar else R.string.mail_star),
                    ) { more = false; actions.starSelection() }
                    if (state.inJunk) {
                        MenuItem(Symbols.MoveToInbox, stringResource(R.string.mail_not_spam)) { more = false; actions.notSpamSelection() }
                    } else {
                        MenuItem(Symbols.Report, stringResource(R.string.mail_junk)) { more = false; actions.junkSelection() }
                    }
                    MenuItem(Symbols.Sell, stringResource(R.string.mail_labels)) { more = false; actions.labelSelection() }
                }
            }
        }
    }
}

/** An icon over its label (iOS `SelectionLabel`): 19 over 11, two lines at most. */
@Composable
private fun androidx.compose.foundation.layout.RowScope.BarButton(icon: ImageVector, label: String, enabled: Boolean, onClick: () -> Unit) {
    Box(Modifier.weight(1f)) { SelectionLabel(icon, label, enabled, onClick) }
}

@Composable
private fun SelectionLabel(icon: ImageVector, label: String, enabled: Boolean, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Column(
        Modifier.fillMaxWidth().heightIn(min = 52.dp).alpha(if (enabled) 1f else 0.4f)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick).padding(vertical = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(3.dp, Alignment.CenterVertically),
    ) {
        Box(Modifier.height(24.dp), contentAlignment = Alignment.Center) {
            Icon(icon, contentDescription = null, tint = colors.ink, modifier = Modifier.size(22.dp))
        }
        Text(label, style = TextStyle(fontSize = 11.sp, textAlign = TextAlign.Center), color = colors.ink2, maxLines = 2)
    }
}

@Composable
private fun MenuItem(icon: ImageVector, label: String, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    DropdownMenuItem(
        text = { Text(label, style = TextStyle(fontSize = 16.sp), color = colors.ink) },
        leadingIcon = { Icon(icon, contentDescription = null, tint = colors.ink, modifier = Modifier.size(22.dp)) },
        onClick = onClick,
        modifier = Modifier.heightIn(min = 44.dp),
    )
}

/** iOS's confirmation of « Tout marquer comme lu »: the whole folder, not only the rows on screen. */
@Composable
internal fun MarkAllDialog(title: String, onConfirm: () -> Unit, onDismiss: () -> Unit) {
    val colors = PlimailTheme.colors
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = colors.surfaceRaised,
        title = { Text(stringResource(R.string.mail_mark_all_title, title), style = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold), color = colors.ink) },
        text = { Text(stringResource(R.string.mail_mark_all_message), style = TextStyle(fontSize = 15.sp), color = colors.ink2) },
        confirmButton = {
            TextButton(onClick = onConfirm) {
                Text(stringResource(R.string.mail_mark_all_read), style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.SemiBold), color = colors.info)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.mail_cancel), style = TextStyle(fontSize = 15.sp), color = colors.info) }
        },
    )
}

/** « Déplacer vers » (iOS `MoveSheet`): the folders of the selection's account, then those of the other accounts. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MoveSheet(picker: MovePicker, actions: InboxActions) {
    val colors = PlimailTheme.colors
    ModalBottomSheet(onDismissRequest = actions::closeMove, containerColor = colors.canvas) {
        Column(Modifier.fillMaxWidth()) {
            Box(Modifier.fillMaxWidth().padding(horizontal = 8.dp), contentAlignment = Alignment.Center) {
                Box(Modifier.align(Alignment.CenterStart)) { HeaderTextButton(stringResource(R.string.mail_cancel), actions::closeMove) }
                Text(
                    stringResource(R.string.mail_move_to),
                    style = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    modifier = Modifier.semantics { heading() },
                )
            }
            when {
                picker.loading && picker.sections.isEmpty() -> Spinner()
                picker.sections.isEmpty() -> EmptyState(stringResource(R.string.mail_move_none), null, Modifier.fillMaxWidth())
                else -> Column(
                    Modifier.verticalScroll(rememberScrollState()).padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    picker.sections.forEachIndexed { i, section ->
                        section.header?.let {
                            Text(
                                it,
                                style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.SemiBold),
                                color = colors.ink2,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.padding(start = 4.dp, end = 4.dp, top = if (i > 0) 8.dp else 0.dp).semantics { heading() },
                            )
                        }
                        val shape = RoundedCornerShape(14.dp)
                        Column(Modifier.fillMaxWidth().clip(shape).background(colors.surfaceRaised).border(1.dp, colors.line, shape)) {
                            section.targets.forEach { target ->
                                Column(Modifier.fillMaxWidth().clickable(role = Role.Button) { actions.moveTo(target) }) {
                                    Box(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 14.dp), contentAlignment = Alignment.CenterStart) {
                                        Text(folderLabel(target.kind), style = TextStyle(fontSize = 16.sp), color = colors.ink)
                                    }
                                    RowDivider()
                                }
                            }
                        }
                    }
                    Spacer(Modifier.height(16.dp))
                }
            }
        }
    }
}

@Composable
private fun noticeText(notice: Notice): String = when (notice) {
    Notice.SyncLimited -> stringResource(R.string.mail_sync_limited)
    Notice.Offline -> stringResource(R.string.mail_offline)
    is Notice.Failed -> stringResource(notice.failure.messageRes())
}

/** Rows left before the end of what is loaded when the next page is asked for. */
private const val LOAD_AHEAD = 10
