package io.selfhostr.plimail.feature.contacts

import androidx.compose.runtime.remember
import io.selfhostr.plimail.core.designsystem.MenuAction
import io.selfhostr.plimail.core.designsystem.ThemedConfirmation
import androidx.compose.material3.TextButton
import androidx.compose.foundation.layout.FlowRow
import androidx.activity.compose.BackHandler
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.MainTab
import io.selfhostr.plimail.core.designsystem.MainTabBar
import io.selfhostr.plimail.core.designsystem.FloatingButton
import io.selfhostr.plimail.core.designsystem.reportsScroll
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.Symbols
import kotlinx.coroutines.launch

interface ContactsListActions {
    fun onQuery(value: String) {}
    fun onFilter(filter: ContactFilter) {}
    fun open(contact: ContactSummary) {}
    fun create() {}
    fun retry() {}
    fun refresh() {}
    fun dismissNotice(notice: ContactNotice) {}
    fun reopen(notice: ContactNotice) {}
    fun discard(notice: ContactNotice) {}
}

@Composable
fun ContactsListRoute(
    onOpen: (ContactSummary) -> Unit,
    onCreate: (ContactSource) -> Unit,
    onReopen: (String) -> Unit = {},
    onTab: (MainTab) -> Unit = {},
    viewModel: ContactsListViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val notices by viewModel.notices.collectAsStateWithLifecycle()
    ContactsListScreen(
        state,
        object : ContactsListActions {
            override fun onQuery(value: String) = viewModel.onQuery(value)
            override fun onFilter(filter: ContactFilter) = viewModel.onFilter(filter)
            override fun open(contact: ContactSummary) = onOpen(contact)
            override fun create() {
                // A new contact goes where the user looks, unless that book is read-only.
                val f = viewModel.state.value.filter
                onCreate(if (f is ContactFilter.InBook && !f.book.readOnly) f.source else ContactSource.Local)
            }
            override fun retry() = viewModel.retry()
            override fun refresh() = viewModel.refresh()
            override fun dismissNotice(notice: ContactNotice) = viewModel.dismissNotice(notice)
            override fun reopen(notice: ContactNotice) {
                notice.move?.let(onReopen)
            }
            override fun discard(notice: ContactNotice) = viewModel.discard(notice)
        },
        onTab,
        notices,
    )
}

/**
 * The contacts tab as on iOS (ContactsView): the search capsule (the filters under it while searching), the list
 * by letter with the A to Z index down the right edge, and « Nouveau contact » at the bottom right.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ContactsListScreen(state: ContactsListUiState, actions: ContactsListActions, onTab: (MainTab) -> Unit = {}, notices: List<ContactNotice> = emptyList()) {
    val colors = PlimailTheme.colors
    var searching by rememberSaveable { mutableStateOf(state.query.isNotEmpty() || state.filter != ContactFilter.All) }
    val focusManager = LocalFocusManager.current
    val closeSearch = {
        focusManager.clearFocus()
        searching = false
        if (state.query.isNotEmpty()) actions.onQuery("")
        actions.onFilter(ContactFilter.All)
    }
    BackHandler(enabled = searching, onBack = closeSearch)
    val listState = rememberLazyListState()
    Surface(modifier = Modifier.fillMaxSize(), color = colors.canvas) {
        Column(modifier = Modifier.fillMaxSize().statusBarsPadding()) {
            Column(modifier = Modifier.padding(bottom = Space.s2), verticalArrangement = Arrangement.spacedBy(Space.s4)) {
                SearchCapsule(
                    prompt = if (searching) searchPrompt(state) else stringResource(R.string.contacts_search_rest),
                    active = searching,
                    query = state.query,
                    onQuery = actions::onQuery,
                    onOpen = { searching = true },
                    onBack = closeSearch,
                )
                if (searching) FilterChips(state, actions)
            }
            notices.forEach { NoticeBanner(it, actions) }
            Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                val refreshLabel = stringResource(R.string.contacts_refresh)
                PullToRefreshBox(
                    isRefreshing = state.refreshing,
                    onRefresh = actions::refresh,
                    modifier = Modifier.fillMaxSize().semantics {
                        customActions = listOf(CustomAccessibilityAction(refreshLabel) { actions.refresh(); true })
                    },
                ) {
                    when {
                        state.error != null && state.groups.isEmpty() ->
                            EmptyState(stringResource(state.error.message), Symbols.Warning, retry = actions::retry)
                        state.loading && state.groups.isEmpty() -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                            CircularProgressIndicator(modifier = Modifier.size(28.dp), strokeWidth = 2.dp, color = colors.ink2)
                        }
                        state.empty -> if (state.query.isBlank()) {
                            EmptyState(stringResource(R.string.contacts_empty), Symbols.Group)
                        } else {
                            EmptyState(stringResource(R.string.contacts_no_match), Symbols.Search)
                        }
                        else -> ContactList(state, actions, listState)
                    }
                }
                val scope = rememberCoroutineScope()
                if (state.groups.size > 1) {
                    val letters = state.groups.map { it.first }
                    AlphabetIndex(
                        letters = letters,
                        onJump = { letter -> scope.launch { listState.scrollToItem(headerIndex(state, letter)) } },
                        modifier = Modifier.align(Alignment.TopEnd),
                    )
                }
                // The shell's button: it shrinks to the symbol while the list is read downward, as on iOS.
                val newLabel = stringResource(R.string.contacts_new)
                FloatingButton(
                    icon = Symbols.Add,
                    title = newLabel,
                    label = newLabel,
                    onClick = actions::create,
                    modifier = Modifier.align(Alignment.BottomEnd).padding(end = Space.s8, bottom = Space.s8),
                )
            }
            MainTabBar(selected = MainTab.Contacts, onSelect = onTab)
        }
    }
}

/** As the banners of the agenda: it stays until it is closed, or what it tells about is opened again or thrown away. */
@Composable
private fun NoticeBanner(notice: ContactNotice, actions: ContactsListActions) {
    val colors = PlimailTheme.colors
    var discard by remember(notice) { mutableStateOf(false) }
    val untouched = notice.kind == ContactNotice.Kind.Untouched
    Column(
        Modifier.padding(horizontal = Space.s8, vertical = Space.s2).fillMaxWidth()
            .background(colors.surface2, RoundedCornerShape(12.dp)).padding(start = Space.s6),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(notice.message, notice.name), modifier = Modifier.weight(1f).padding(vertical = Space.s5), fontSize = 14.sp, color = colors.warningInk)
            if (!notice.lost) {
                IconButton(onClick = { if (untouched) actions.discard(notice) else actions.dismissNotice(notice) }, modifier = Modifier.size(Size.touch)) {
                    Icon(Symbols.Close, contentDescription = stringResource(R.string.contacts_notice_close), tint = colors.ink2, modifier = Modifier.size(18.dp))
                }
            }
        }
        if (notice.lost || untouched) {
            FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                if (notice.lost) TextButton(onClick = { discard = true }) { Text(stringResource(R.string.contacts_move_discard)) }
                TextButton(onClick = { actions.reopen(notice) }) { Text(stringResource(R.string.contacts_move_reopen)) }
            }
        }
    }
    if (discard) {
        ThemedConfirmation(
            title = stringResource(R.string.contacts_move_discard_title, notice.name),
            message = stringResource(R.string.contacts_move_discard_body),
            actions = listOf(MenuAction(stringResource(R.string.contacts_move_discard), destructive = true) { actions.discard(notice) }),
            cancel = stringResource(R.string.contacts_cancel),
            onDismiss = { discard = false },
        )
    }
}

/** « Rechercher 236 contacts » while nothing is typed and no filter is chosen, else « Rechercher ». */
@Composable
private fun searchPrompt(state: ContactsListUiState): String =
    if (state.total > 0 && state.query.isEmpty() && state.filter == ContactFilter.All) {
        pluralStringResource(R.plurals.contacts_search_count, state.total, state.total)
    } else {
        stringResource(R.string.contacts_search)
    }

/** The position of [letter]'s heading in the list: each group is its heading, then its rows. */
internal fun headerIndex(state: ContactsListUiState, letter: String): Int {
    var index = 0
    for ((l, people) in state.groups) {
        if (l == letter) return index
        index += 1 + people.size
    }
    return 0
}

@Composable
private fun FilterChips(state: ContactsListUiState, actions: ContactsListActions) {
    val fixed = listOf(
        ContactFilter.All to stringResource(R.string.contacts_filter_all),
        ContactFilter.Saved to stringResource(R.string.contacts_filter_saved),
        ContactFilter.Collected to stringResource(R.string.contacts_filter_collected),
    )
    val chips = fixed + state.books.map { ContactFilter.InBook(it) to it.name }
    LazyRow(
        horizontalArrangement = Arrangement.spacedBy(Space.s4),
        contentPadding = PaddingValues(horizontal = Space.s8),
    ) {
        items(chips, key = { (f, _) -> if (f is ContactFilter.InBook) "book:${f.book.id}" else f.toString() }) { (filter, label) ->
            val selected = filter == state.filter ||
                (filter is ContactFilter.InBook && (state.filter as? ContactFilter.InBook)?.book?.id == filter.book.id)
            FilterChip(label, selected) { actions.onFilter(filter) }
        }
    }
}

@Composable
private fun ContactList(state: ContactsListUiState, actions: ContactsListActions, listState: LazyListState) {
    val colors = PlimailTheme.colors
    // Room for « Nouveau contact » over the last row.
    LazyColumn(state = listState, modifier = Modifier.fillMaxSize().reportsScroll(listState), contentPadding = PaddingValues(bottom = 96.dp)) {
        state.groups.forEachIndexed { g, (letter, people) ->
            item(key = "h:$letter") {
                Text(
                    letter,
                    modifier = Modifier.fillMaxWidth()
                        .padding(start = Space.s8, end = Space.s8, top = if (g == 0) 0.dp else Space.s6, bottom = Space.s2)
                        .semantics { heading() },
                    style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.Medium),
                    color = colors.ink2,
                )
            }
            itemsIndexed(people, key = { _, it -> "${it.source.key}:${it.id}" }) { i, contact ->
                ContactRow(contact, alternate = i % 2 == 0, last = i == people.lastIndex) { actions.open(contact) }
            }
        }
        if (state.truncated) {
            item(key = "truncated") {
                FootNote(
                    stringResource(R.string.contacts_truncated),
                    modifier = Modifier.padding(horizontal = Space.s8, vertical = Space.s6),
                )
            }
        }
    }
}

/** A row as on iOS: the initial on alternating greys, the name and the address, a line under all but the last. */
@Composable
private fun ContactRow(contact: ContactSummary, alternate: Boolean, last: Boolean, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth().background(colors.canvas).clickable(onClick = onClick)
            .padding(start = Space.s8, end = 32.dp),
        horizontalArrangement = Arrangement.spacedBy(Space.s6),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Avatar(contact.initial, size = 40, background = if (alternate) colors.selected else colors.lineStrong)
        Box(modifier = Modifier.weight(1f).heightIn(min = 60.dp), contentAlignment = Alignment.CenterStart) {
            Column(modifier = Modifier.padding(vertical = Space.s3)) {
                Text(contact.name, style = TextStyle(fontSize = 15.sp), color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                val second = contact.email ?: contact.organization
                if (second != null && second != contact.name) {
                    Text(second, style = TextStyle(fontSize = 13.sp), color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            if (!last) RowDivider(Modifier.align(Alignment.BottomCenter))
        }
    }
}

/** The round initial of a contact (`selected` background, as in the mockup). */
@Composable
internal fun Avatar(initial: String, size: Int, fontSize: Int = (size * 0.38f).toInt(), background: Color = PlimailTheme.colors.selected) {
    Box(
        modifier = Modifier.size(size.dp).clip(CircleShape).background(background),
        contentAlignment = Alignment.Center,
    ) {
        Text(initial, style = TextStyle(fontSize = fontSize.sp, fontWeight = FontWeight.SemiBold), color = PlimailTheme.colors.ink)
    }
}
