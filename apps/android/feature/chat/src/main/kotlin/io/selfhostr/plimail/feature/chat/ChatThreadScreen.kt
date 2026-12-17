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
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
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
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.core.ui.clockText
import io.selfhostr.plimail.core.ui.uses24Hour
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** What a conversation asks of its owner. */
internal interface ChatThreadActions {
    fun back() {}
    fun onDraft(value: String) {}
    fun send() {}
    fun loadOlder() {}
    fun retry() {}
}

@Composable
internal fun ChatThreadRoute(onBack: () -> Unit, viewModel: ChatThreadViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    PollWhileStarted(ChatThreadViewModel.POLL_MS, viewModel::sync)
    ChatThreadScreen(
        state,
        object : ChatThreadActions {
            override fun back() = onBack()
            override fun onDraft(value: String) = viewModel.onDraft(value)
            override fun send() = viewModel.send()
            override fun loadOlder() = viewModel.loadOlder()
            override fun retry() = viewModel.retry()
        },
    )
}

/**
 * A conversation (iOS `ChatThreadView`): the newest message at the bottom, one author's consecutive messages as a
 * run of touching bubbles with the name above the first and the time under the last, the composer under it. Reading
 * up to the top loads older messages.
 */
@Composable
internal fun ChatThreadScreen(state: ChatThreadUiState, actions: ChatThreadActions) {
    val colors = PlimailTheme.colors
    Surface(Modifier.fillMaxSize(), color = colors.canvas) {
        Column(Modifier.fillMaxSize().statusBarsPadding().imePadding()) {
            ThreadBar(state, actions)
            Box(Modifier.weight(1f).fillMaxWidth()) {
                when {
                    state.error != null && state.messages.isEmpty() ->
                        ChatEmpty(stringResource(state.error.message), Symbols.Warning, retry = actions::retry)
                    state.loading && state.messages.isEmpty() -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(Modifier.size(28.dp), strokeWidth = 2.dp, color = colors.ink2)
                    }
                    state.empty -> ChatEmpty(stringResource(R.string.chat_no_message), null)
                    else -> MessageList(state, actions)
                }
            }
            state.notice?.let { ChatNotice(stringResource(it.message)) }
            if (state.tooLong) ChatNotice(stringResource(R.string.chat_too_long))
            Composer(state, actions)
        }
    }
}

@Composable
private fun ThreadBar(state: ChatThreadUiState, actions: ChatThreadActions) {
    val colors = PlimailTheme.colors
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().padding(start = 4.dp, end = 16.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            val back = stringResource(R.string.chat_back)
            Box(
                Modifier.size(Size.touch).clickable(role = Role.Button, onClick = actions::back).semantics { contentDescription = back }
                    .testTag("chatBackButton"),
                contentAlignment = Alignment.Center,
            ) { Icon(Symbols.ArrowBack, contentDescription = null, tint = colors.ink, modifier = Modifier.size(24.dp)) }
            ChatAvatar(if (state.direct) initialOf(state.title) else "#", size = 36, background = if (state.direct) colors.selected else colors.lineStrong)
            Text(
                state.title,
                style = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).padding(start = Space.s6).semantics { heading() },
            )
        }
        RowDivider()
    }
}

@Composable
private fun MessageList(state: ChatThreadUiState, actions: ChatThreadActions) {
    val zone = remember { ZoneId.systemDefault() }
    val items = remember(state.messages, state.myId, state.direct) { buildThread(state.messages, state.myId, zone, showNames = !state.direct) }
    // Newest first, drawn bottom-up: the newest message sits at the bottom edge, and a keyboard or a new message
    // does not move what is being read.
    val reversed = remember(items) { items.asReversed() }
    val listState = rememberLazyListState()
    val today = remember { LocalDate.now() }
    val newest = state.messages.lastOrNull()
    // A message arrives: follow it when the bottom is in view, or when it is the user's own.
    LaunchedEffect(newest?.id) {
        if (newest != null && (listState.firstVisibleItemIndex <= 1 || newest.authorId == state.myId)) listState.animateScrollToItem(0)
    }
    // The top is in view: older messages.
    LaunchedEffect(listState, reversed.size) {
        snapshotFlow { listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0 }.collect { last ->
            if (reversed.isNotEmpty() && last >= reversed.lastIndex - 2) actions.loadOlder()
        }
    }
    LazyColumn(
        Modifier.fillMaxSize().testTag("chatMessages"),
        state = listState,
        reverseLayout = true,
        contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 8.dp, bottom = 8.dp),
    ) {
        items(reversed, key = { it.key }) { item ->
            when (item) {
                is ThreadItem.Day -> DayHeader(item.date, today)
                is ThreadItem.Bubble -> BubbleRow(item)
            }
        }
        if (state.loadingMore) {
            item(key = "older") {
                val label = stringResource(R.string.chat_loading_older)
                Box(Modifier.fillMaxWidth().padding(12.dp).semantics { contentDescription = label }, contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = PlimailTheme.colors.ink2)
                }
            }
        }
    }
}

private val dayMonth = DateTimeFormatter.ofPattern("EEEE d MMMM", Locale.FRENCH)
private val dayMonthYear = DateTimeFormatter.ofPattern("d MMMM yyyy", Locale.FRENCH)

@Composable
private fun DayHeader(date: LocalDate, today: LocalDate) {
    val text = when {
        date == today -> stringResource(R.string.chat_today)
        date == today.minusDays(1) -> stringResource(R.string.chat_yesterday)
        date.year == today.year -> date.format(dayMonth).replaceFirstChar { it.titlecase(Locale.FRENCH) }
        else -> date.format(dayMonthYear)
    }
    Box(Modifier.fillMaxWidth().padding(top = 14.dp, bottom = 6.dp), contentAlignment = Alignment.Center) {
        Text(text, style = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.Medium), color = PlimailTheme.colors.ink2, modifier = Modifier.semantics { heading() })
    }
}

@Composable
private fun BubbleRow(item: ThreadItem.Bubble) {
    val colors = PlimailTheme.colors
    val h24 = uses24Hour()
    val message = item.message
    val big = 18.dp
    val small = 5.dp
    // The side the bubbles of a run touch on: right for the user's own, left for the others.
    val shape = if (item.mine) {
        RoundedCornerShape(big, if (item.joinsPrevious) small else big, if (item.joinsNext) small else big, big)
    } else {
        RoundedCornerShape(if (item.joinsPrevious) small else big, big, big, if (item.joinsNext) small else big)
    }
    Column(
        Modifier.fillMaxWidth().padding(top = if (item.joinsPrevious) 2.dp else 10.dp),
        horizontalAlignment = if (item.mine) Alignment.End else Alignment.Start,
    ) {
        if (item.showAuthor) {
            Text(
                message.authorName,
                style = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.Medium),
                color = colors.ink2,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(start = 12.dp, bottom = 3.dp),
            )
        }
        Column(
            Modifier.widthIn(max = 300.dp).clip(shape).background(if (item.mine) colors.primary else colors.surface2)
                .padding(horizontal = 14.dp, vertical = 9.dp),
        ) {
            val ink = if (item.mine) colors.onPrimary else colors.ink
            if (message.text.isNotEmpty()) Text(message.text, style = TextStyle(fontSize = 16.sp, lineHeight = 21.sp), color = ink)
            message.card?.let { CardBody(it, ink) }
        }
        if (item.showTime && item.time != null) {
            Text(
                clockText(item.time, h24),
                style = TextStyle(fontSize = 11.sp),
                color = colors.ink3,
                modifier = Modifier.padding(top = 3.dp, start = 12.dp, end = 12.dp),
            )
        }
    }
}

/** The card of a webhook message: its title and its label and value lines. */
@Composable
private fun CardBody(card: ChatCard, ink: androidx.compose.ui.graphics.Color) {
    val colors = PlimailTheme.colors
    Column(Modifier.padding(top = 6.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        val dot = when (card.status) {
            "ok" -> colors.signal
            "warn" -> colors.advisory
            "bad" -> colors.warning
            else -> null
        }
        if (card.title != null || dot != null) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (dot != null) Box(Modifier.size(8.dp).background(dot, CircleShape))
                card.title?.let { Text(it, style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.SemiBold), color = ink) }
            }
        }
        card.fields.forEach {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(it.label, style = TextStyle(fontSize = 13.sp), color = ink.copy(alpha = 0.7f))
                Text(it.value, style = TextStyle(fontSize = 13.sp), color = ink)
            }
        }
    }
}

@Composable
private fun Composer(state: ChatThreadUiState, actions: ChatThreadActions) {
    val colors = PlimailTheme.colors
    Column(Modifier.fillMaxWidth().navigationBarsPadding()) {
        RowDivider()
        Row(
            Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            val hint = stringResource(R.string.chat_compose_hint)
            Box(
                Modifier.weight(1f).heightIn(min = 44.dp).clip(RoundedCornerShape(22.dp)).background(colors.surface2)
                    .padding(horizontal = 16.dp, vertical = 10.dp),
                contentAlignment = Alignment.CenterStart,
            ) {
                if (state.draft.isEmpty()) Text(hint, style = TextStyle(fontSize = 16.sp), color = colors.ink2)
                BasicTextField(
                    value = state.draft,
                    onValueChange = actions::onDraft,
                    textStyle = TextStyle(fontSize = 16.sp, color = colors.ink),
                    cursorBrush = SolidColor(colors.ink),
                    maxLines = 6,
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                    modifier = Modifier.fillMaxWidth().testTag("chatInput").semantics { contentDescription = hint },
                )
            }
            val send = stringResource(R.string.chat_send)
            val enabled = state.canSend
            Box(
                Modifier.size(Size.touch).clip(CircleShape).background(if (enabled) colors.primary else colors.surface2)
                    .clickable(enabled = enabled, role = Role.Button, onClick = actions::send)
                    .semantics { contentDescription = send }.testTag("chatSendButton"),
                contentAlignment = Alignment.Center,
            ) {
                if (state.sending) {
                    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = colors.ink2)
                } else {
                    Icon(Symbols.ArrowUpward, contentDescription = null, tint = if (enabled) colors.onPrimary else colors.ink3, modifier = Modifier.size(22.dp))
                }
            }
        }
    }
}
