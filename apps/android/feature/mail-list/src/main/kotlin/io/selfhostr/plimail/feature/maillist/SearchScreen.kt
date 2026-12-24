package io.selfhostr.plimail.feature.maillist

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
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.SearchCapsule
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.feature.maillist.data.FaviconSource

@Composable
fun SearchRoute(
    onBack: () -> Unit,
    onOpenMessage: (OpenMessage) -> Unit,
    viewModel: SearchViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    SearchScreen(
        state,
        onBack = onBack,
        onQuery = viewModel::onQuery,
        onSubmit = viewModel::remember,
        onFilter = viewModel::setFilter,
        onWithin = viewModel::setWithin,
        onRecent = viewModel::useRecent,
        // A search hit is one message: the reader opens it alone, not its conversation.
        onOpen = {
            viewModel.remember()
            onOpenMessage(OpenMessage(it.id, threadId = null))
        },
        favicons = viewModel.favicons,
    )
}

/**
 * The search of Courrier (iOS `InboxView.searchScreen`): the capsule, live, with its back arrow; the chips (Toutes,
 * Non lus, Pièces jointes, each account); the recent searches; then the results, drawn as the list's rows.
 */
@Composable
fun SearchScreen(
    state: SearchUiState,
    onBack: () -> Unit,
    onQuery: (String) -> Unit,
    onSubmit: () -> Unit,
    onFilter: (SearchFilter) -> Unit,
    onRecent: (String) -> Unit,
    onOpen: (MessageItem) -> Unit,
    favicons: FaviconSource? = null,
    onWithin: (SearchIn) -> Unit = {},
) {
    val colors = PlimailTheme.colors
    CompositionLocalProvider(LocalFavicons provides favicons) {
        Box(Modifier.fillMaxSize().background(colors.canvas).statusBarsPadding().imePadding()) {
            Column(Modifier.fillMaxSize()) {
                SearchCapsule(
                    prompt = stringResource(R.string.mail_search_prompt),
                    text = state.query,
                    onTextChange = onQuery,
                    active = true,
                    onMenu = {},
                    onOpen = {},
                    onBack = onBack,
                    onSubmit = onSubmit,
                )
                Filters(state, onFilter, onWithin)
                LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp)) {
                    if (state.recents.isNotEmpty()) {
                        item(key = "recents") { SectionLabel(stringResource(R.string.search_recents), top = 4) }
                        items(state.recents.take(4), key = { "recent-$it" }) { recent -> Recent(recent) { onRecent(recent) } }
                    }
                    if (state.typed) {
                        item(key = "results") { SectionLabel(stringResource(R.string.search_results), top = 12) }
                        if (state.fromPhone) {
                            item(key = "from-phone") {
                                Text(
                                    stringResource(R.string.search_from_phone),
                                    style = TextStyle(fontSize = 14.sp),
                                    color = colors.ink2,
                                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                                )
                            }
                        }
                        itemsIndexed(state.results, key = { _, row -> row.id }) { index, row ->
                            MessageRow(row, index = index, selected = false, onClick = { onOpen(row) }, onLongClick = {})
                        }
                        if (state.results.isEmpty()) {
                            item(key = "none") {
                                Text(
                                    stringResource(R.string.search_none),
                                    style = TextStyle(fontSize = 15.sp),
                                    color = colors.ink2,
                                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                                )
                            }
                        }
                    }
                }
            }
            state.notice?.let {
                ListToast(
                    stringResource(if (it == SearchNotice.TooMany) R.string.search_too_many else R.string.search_server_failed),
                    Modifier.align(Alignment.BottomCenter),
                )
            }
        }
    }
}

@Composable
private fun Filters(state: SearchUiState, onFilter: (SearchFilter) -> Unit, onWithin: (SearchIn) -> Unit) {
    LazyRow(Modifier.padding(top = 4.dp), contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        item(key = "within") { WithinChip(state, onWithin) }
        item(key = "all") { FilterChip(stringResource(R.string.mail_all), state.filter == SearchFilter.All) { onFilter(SearchFilter.All) } }
        item(key = "unread") { FilterChip(stringResource(R.string.search_unread), state.filter == SearchFilter.Unread) { onFilter(SearchFilter.Unread) } }
        item(key = "attachments") {
            FilterChip(stringResource(R.string.search_attachments), state.filter == SearchFilter.Attachments) { onFilter(SearchFilter.Attachments) }
        }
        items(state.accounts, key = { it.id }) { chip ->
            FilterChip(chip.name, state.filter == SearchFilter.Account(chip.id)) { onFilter(SearchFilter.Account(chip.id)) }
        }
    }
}

@Composable
private fun Recent(text: String, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Row(
        Modifier.fillMaxWidth().heightIn(min = 44.dp).clickable(role = Role.Button, onClick = onClick).padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Icon(Symbols.Schedule, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(18.dp))
        Text(text, style = TextStyle(fontSize = 15.sp), color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun withinLabel(within: SearchIn): String = stringResource(
    when (within) {
        SearchIn.Folder -> R.string.search_in_folder
        SearchIn.Account -> R.string.search_in_account
        SearchIn.All -> R.string.search_in_all
    },
)

/** « Dans : … »: a chip that opens the choices that make sense for the list shown. */
@Composable
private fun WithinChip(state: SearchUiState, onWithin: (SearchIn) -> Unit) {
    val colors = PlimailTheme.colors
    var open by remember { mutableStateOf(false) }
    Box {
        FilterChip(stringResource(R.string.search_in, withinLabel(state.within)), selected = state.within != SearchIn.All) {
            if (state.withinOptions.size > 1) open = true
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = colors.surfaceRaised) {
            state.withinOptions.forEach { option ->
                DropdownMenuItem(
                    text = { Text(withinLabel(option), style = TextStyle(fontSize = 16.sp), color = colors.ink) },
                    trailingIcon = {
                        if (option == state.within) Icon(Symbols.Check, contentDescription = null, tint = colors.ink, modifier = Modifier.size(20.dp))
                    },
                    onClick = {
                        open = false
                        onWithin(option)
                    },
                    modifier = Modifier.heightIn(min = 48.dp),
                )
            }
        }
    }
}
