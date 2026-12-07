package io.selfhostr.plimail.feature.maillist

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.PlimailIcons
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Radius
import io.selfhostr.plimail.core.designsystem.Space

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
        onSubmit = viewModel::submit,
        onLoadMore = viewModel::loadMore,
        // A search hit is one message: the reader opens it alone, not its conversation.
        onOpen = { onOpenMessage(OpenMessage(it.id, threadId = null)) },
    )
}

/** Search over every account: a field, then the same rows as the list. */
@Composable
fun SearchScreen(
    state: SearchUiState,
    onBack: () -> Unit,
    onQuery: (String) -> Unit,
    onSubmit: () -> Unit,
    onLoadMore: () -> Unit,
    onOpen: (MessageItem) -> Unit,
) {
    val colors = PlimailTheme.colors
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    Column(Modifier.fillMaxSize().background(colors.canvas).imePadding()) {
        Row(
            Modifier.statusBarsPadding().padding(horizontal = Space.s4, vertical = Space.s4),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Space.s2),
        ) {
            IconButton(onClick = onBack, modifier = Modifier.size(44.dp)) {
                Icon(PlimailIcons.Back, stringResource(R.string.search_back), tint = colors.ink, modifier = Modifier.size(24.dp))
            }
            Row(
                Modifier.weight(1f).height(44.dp).clip(RoundedCornerShape(Radius.field)).background(colors.surface2)
                    .padding(horizontal = Space.s6),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Space.s4),
            ) {
                Icon(PlimailIcons.Search, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(16.dp))
                Box(Modifier.weight(1f)) {
                    val hint = stringResource(R.string.search_hint)
                    if (state.query.isEmpty()) {
                        Text(hint, style = TextStyle(fontSize = FontSize.lg), color = colors.ink2)
                    }
                    BasicTextField(
                        value = state.query,
                        onValueChange = onQuery,
                        singleLine = true,
                        textStyle = TextStyle(fontSize = FontSize.lg, color = colors.ink),
                        cursorBrush = SolidColor(colors.ink),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                        keyboardActions = KeyboardActions(onSearch = { onSubmit() }),
                        modifier = Modifier.fillMaxWidth().focusRequester(focus),
                    )
                }
                if (state.query.isNotEmpty()) {
                    IconButton(onClick = { onQuery("") }, modifier = Modifier.size(32.dp)) {
                        Icon(PlimailIcons.Close, stringResource(R.string.search_clear), tint = colors.ink2, modifier = Modifier.size(16.dp))
                    }
                }
            }
        }
        HorizontalDivider(color = colors.line)
        Box(Modifier.weight(1f).fillMaxWidth()) {
            when {
                state.loading -> Spinner()
                state.failed -> Message(stringResource(R.string.search_failed))
                !state.searched -> Message(stringResource(R.string.search_idle))
                state.results.isEmpty() -> Message(stringResource(R.string.search_none))
                else -> Results(state, onLoadMore, onOpen)
            }
        }
    }
}

@Composable
private fun Message(text: String) {
    Text(
        text,
        style = TextStyle(fontSize = FontSize.base),
        color = PlimailTheme.colors.ink2,
        modifier = Modifier.fillMaxWidth().padding(Space.s12).semantics { heading() },
    )
}

@Composable
private fun Results(state: SearchUiState, onLoadMore: () -> Unit, onOpen: (MessageItem) -> Unit) {
    val listState = rememberLazyListState()
    val nearEnd by remember {
        derivedStateOf {
            val info = listState.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull()?.index ?: 0
            info.totalItemsCount > 0 && last >= info.totalItemsCount - 5
        }
    }
    LaunchedEffect(nearEnd, state.results.size, state.endReached) { if (nearEnd && !state.endReached) onLoadMore() }
    LazyColumn(state = listState, modifier = Modifier.fillMaxSize()) {
        items(state.results, key = { it.id }) { row ->
            MessageRow(row, selected = false, onClick = { onOpen(row) }, onLongClick = {})
        }
        if (state.loadingMore) item(key = "more") { Spinner() }
    }
}
