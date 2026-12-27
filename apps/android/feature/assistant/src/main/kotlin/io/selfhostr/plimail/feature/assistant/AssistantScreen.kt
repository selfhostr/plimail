package io.selfhostr.plimail.feature.assistant

import io.selfhostr.plimail.core.network.isEncryptedSnippet
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.api.models.AiConversationSummary
import io.selfhostr.plimail.api.models.AiFoundMessage
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Radius
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.Symbols

/** What the assistant's screen can do; the ViewModel in the app, no-ops in tests. */
interface AssistantActions {
    fun setDraft(text: String) {}
    fun setSearching(on: Boolean) {}
    fun send() {}
    fun stop() {}
    fun newConversation() {}
    fun openHistory() {}
    fun closeHistory() {}
    fun retryHistory() {}
    fun open(id: String) {}
    fun delete(id: String) {}
    fun askDeleteAll(ask: Boolean) {}
    fun deleteAll() {}
    fun openMessage(id: String) {}
    fun allowOtherMails() {}
}

@Composable
fun AssistantRoute(onBack: () -> Unit, onOpenMessage: (String) -> Unit, viewModel: AssistantViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val actions = object : AssistantActions {
        override fun setDraft(text: String) = viewModel.setDraft(text)
        override fun setSearching(on: Boolean) = viewModel.setSearching(on)
        override fun send() = viewModel.send()
        override fun stop() = viewModel.stop()
        override fun newConversation() = viewModel.newConversation()
        override fun openHistory() = viewModel.openHistory()
        override fun closeHistory() = viewModel.closeHistory()
        override fun retryHistory() = viewModel.loadHistory()
        override fun open(id: String) = viewModel.open(id)
        override fun delete(id: String) = viewModel.delete(id)
        override fun askDeleteAll(ask: Boolean) = viewModel.askDeleteAll(ask)
        override fun deleteAll() = viewModel.deleteAll()
        override fun openMessage(id: String) = onOpenMessage(id)
        override fun allowOtherMails() = viewModel.allowOtherMails()
    }
    AssistantScreen(state, actions, onBack)
}

/** The assistant, a page of its own (iOS `AIView`): no tab bar, a back arrow. */
@Composable
fun AssistantScreen(state: AssistantUiState, actions: AssistantActions, onBack: () -> Unit = {}) {
    val colors = PlimailTheme.colors
    Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(modifier = Modifier.fillMaxSize().statusBarsPadding()) {
            val history = state.history
            Box(modifier = Modifier.weight(1f).fillMaxWidth().navigationBarsPadding().imePadding()) {
                if (history != null) History(history, actions) else Chat(state, actions, onBack)
            }
        }
    }
    state.history?.takeIf { it.confirmDeleteAll }?.let {
        AlertDialog(
            onDismissRequest = { actions.askDeleteAll(false) },
            containerColor = colors.surfaceRaised,
            title = { Text(stringResource(R.string.assistant_history_delete_all_title)) },
            text = { Text(stringResource(R.string.assistant_history_delete_all_text)) },
            confirmButton = { TextButton(onClick = actions::deleteAll) { Text(stringResource(R.string.assistant_history_delete_confirm)) } },
            dismissButton = { TextButton(onClick = { actions.askDeleteAll(false) }) { Text(stringResource(R.string.assistant_cancel)) } },
        )
    }
}

@Composable
private fun Header(title: String, onBack: (() -> Unit)? = null, content: @Composable () -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(start = if (onBack != null) Space.s2 else Space.s8, end = Space.s4, top = Space.s6, bottom = Space.s4),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (onBack != null) {
            IconButton(onClick = onBack, modifier = Modifier.size(Size.touch)) {
                Icon(Symbols.ArrowBack, contentDescription = stringResource(R.string.assistant_back), tint = PlimailTheme.colors.ink, modifier = Modifier.size(24.dp))
            }
        }
        Text(
            title,
            modifier = Modifier.weight(1f).semantics { heading() },
            style = TextStyle(fontSize = 30.sp, fontWeight = FontWeight.SemiBold),
            color = PlimailTheme.colors.ink,
            maxLines = 1, overflow = TextOverflow.Ellipsis,
        )
        content()
    }
}

@Composable
private fun Chat(state: AssistantUiState, actions: AssistantActions, onBack: () -> Unit) {
    val colors = PlimailTheme.colors
    Column(modifier = Modifier.fillMaxSize()) {
        Header(stringResource(R.string.assistant_title), onBack) {
            TextButton(onClick = actions::openHistory, modifier = Modifier.heightIn(min = Size.touch)) {
                Text(stringResource(R.string.assistant_history), color = colors.ink)
            }
            if (state.turns.isNotEmpty()) {
                IconButton(onClick = actions::newConversation, modifier = Modifier.size(Size.touch)) {
                    Icon(Symbols.EditSquare, contentDescription = stringResource(R.string.assistant_new), tint = colors.ink, modifier = Modifier.size(22.dp))
                }
            }
        }
        val list = rememberLazyListState()
        val last = state.turns.lastOrNull()
        LaunchedEffect(state.turns.size, last?.text, last?.found?.size) {
            if (state.turns.isNotEmpty()) list.scrollToItem(state.turns.size)
        }
        LazyColumn(
            state = list,
            modifier = Modifier.weight(1f).fillMaxWidth(),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = Space.s8, vertical = Space.s4),
            verticalArrangement = Arrangement.spacedBy(Space.s6),
        ) {
            if (state.turns.isEmpty()) {
                item { Text(stringResource(R.string.assistant_intro), color = colors.ink2, style = TextStyle(fontSize = FontSize.lg)) }
            }
            items(state.turns.size) { index ->
                val isLast = index == state.turns.lastIndex
                Turn(state.turns[index], running = state.running && isLast, last = isLast, actions)
            }
            state.failure?.let { item { Text(stringResource(it.text()), color = colors.warningInk, style = TextStyle(fontSize = FontSize.base)) } }
            item { Box(Modifier.size(1.dp)) }
        }
        Composer(state, actions)
    }
}

@Composable
private fun Turn(turn: ChatTurn, running: Boolean, last: Boolean, actions: AssistantActions) {
    val colors = PlimailTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(Space.s3), modifier = Modifier.fillMaxWidth()) {
        Box(modifier = Modifier.fillMaxWidth(), contentAlignment = if (turn.fromUser) Alignment.CenterEnd else Alignment.CenterStart) {
            Text(
                turn.text.ifEmpty { if (running) stringResource(R.string.assistant_thinking) else "…" },
                modifier = Modifier
                    .background(if (turn.fromUser) colors.primary else colors.surface2, RoundedCornerShape(14.dp))
                    .padding(horizontal = Space.s6, vertical = Space.s4),
                color = if (turn.fromUser) colors.onPrimary else colors.inkBody,
                style = TextStyle(fontSize = FontSize.lg),
            )
        }
        turn.searches.forEach {
            Text(stringResource(R.string.assistant_searched, it), color = colors.ink2, style = TextStyle(fontSize = FontSize.md))
        }
        // Beside the searches: the mails it opened by itself, each once, a tap opens the mail.
        turn.reads.forEach { mail ->
            Text(
                stringResource(R.string.assistant_read, mail.subject?.takeIf { it.isNotBlank() } ?: stringResource(R.string.assistant_no_subject)),
                modifier = Modifier.fillMaxWidth().heightIn(min = Size.touch).clickable(role = Role.Button) { actions.openMessage(mail.id) }
                    .padding(vertical = Space.s3),
                color = colors.info, style = TextStyle(fontSize = FontSize.md), maxLines = 2, overflow = TextOverflow.Ellipsis,
            )
        }
        if (turn.found.isNotEmpty()) Found(turn.found, actions::openMessage)
        if (last && !running) turn.asks?.let { OtherMails(it, actions::allowOtherMails) }
    }
}

/** The assistant wanted to look at other mails, with a stranger's text in front of it: the person says whether it may. */
@Composable
private fun OtherMails(asks: OtherMailsAsk, onAllow: () -> Unit) {
    val colors = PlimailTheme.colors
    val quoted = stringResource(R.string.assistant_quoted)
    val wanted = asks.searches.map { quoted.format(it) } + listOfNotNull(
        when (asks.inbox) {
            "unread" -> stringResource(R.string.assistant_inbox_unread)
            "waiting" -> stringResource(R.string.assistant_inbox_waiting)
            else -> null
        },
    )
    Column(modifier = Modifier.fillMaxWidth()) {
        Text(
            stringResource(R.string.assistant_other_mails, wanted.joinToString(", ")),
            color = colors.ink2, style = TextStyle(fontSize = FontSize.md),
        )
        TextButton(onClick = onAllow, modifier = Modifier.heightIn(min = Size.touch)) {
            Text(stringResource(R.string.assistant_search_toggle), color = colors.info)
        }
    }
}

@Composable
private fun Found(found: List<AiFoundMessage>, onOpen: (String) -> Unit) {
    val colors = PlimailTheme.colors
    Column(modifier = Modifier.fillMaxWidth()) {
        Text(
            if (found.size == 1) stringResource(R.string.assistant_found_one) else stringResource(R.string.assistant_found_many, found.size),
            modifier = Modifier.padding(bottom = Space.s3),
            color = colors.ink2, style = TextStyle(fontSize = FontSize.md, fontWeight = FontWeight.SemiBold),
        )
        found.forEach { mail ->
            Column(
                modifier = Modifier.fillMaxWidth().heightIn(min = Size.touch).clickable { onOpen(mail.id) }.padding(vertical = Space.s4),
                verticalArrangement = Arrangement.spacedBy(Space.s1),
            ) {
                Text(
                    mail.fromName?.takeIf { it.isNotBlank() } ?: mail.fromEmail ?: stringResource(R.string.assistant_unknown_sender),
                    color = colors.ink, style = TextStyle(fontSize = FontSize.md, fontWeight = FontWeight.SemiBold), maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
                Text(
                    mail.subject?.takeIf { it.isNotBlank() } ?: stringResource(R.string.assistant_no_subject),
                    color = colors.inkBody, style = TextStyle(fontSize = FontSize.base), maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
                mail.snippet?.takeIf { it.isNotBlank() && !it.isEncryptedSnippet() }?.let {
                    Text(it, color = colors.ink2, style = TextStyle(fontSize = FontSize.md), maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
            }
            HorizontalDivider(color = colors.line)
        }
    }
}

@Composable
private fun Composer(state: AssistantUiState, actions: AssistantActions) {
    val colors = PlimailTheme.colors
    Column(modifier = Modifier.fillMaxWidth().background(colors.surface).padding(horizontal = Space.s8, vertical = Space.s4)) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().heightIn(min = Size.touch)) {
            Text(stringResource(R.string.assistant_search_toggle), modifier = Modifier.weight(1f), color = colors.ink, style = TextStyle(fontSize = FontSize.base))
            Switch(checked = state.searching, onCheckedChange = actions::setSearching, enabled = !state.running)
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s4)) {
            OutlinedTextField(
                value = state.draft,
                onValueChange = actions::setDraft,
                modifier = Modifier.weight(1f).heightIn(min = Size.field),
                placeholder = { Text(stringResource(R.string.assistant_input)) },
                maxLines = 4,
                textStyle = TextStyle(fontSize = FontSize.input, color = colors.ink),
                shape = RoundedCornerShape(Radius.field),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedContainerColor = colors.surface2, unfocusedContainerColor = colors.surface2,
                    unfocusedBorderColor = colors.lineStrong, focusedBorderColor = colors.ink2,
                    unfocusedPlaceholderColor = colors.ink3, focusedPlaceholderColor = colors.ink3,
                ),
            )
            if (state.running) {
                IconButton(onClick = actions::stop, modifier = Modifier.size(Size.touch)) {
                    Icon(Symbols.Close, contentDescription = stringResource(R.string.assistant_stop), tint = colors.ink, modifier = Modifier.size(24.dp))
                }
            } else {
                IconButton(onClick = actions::send, enabled = state.canSend, modifier = Modifier.size(Size.touch)) {
                    Icon(
                        Symbols.Send, contentDescription = stringResource(R.string.assistant_send),
                        tint = if (state.canSend) colors.ink else colors.ink3, modifier = Modifier.size(24.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun History(history: HistoryState, actions: AssistantActions) {
    val colors = PlimailTheme.colors
    Column(modifier = Modifier.fillMaxSize()) {
        Header(stringResource(R.string.assistant_history_title)) {
            IconButton(onClick = actions::closeHistory, modifier = Modifier.size(Size.touch)) {
                Icon(Symbols.Close, contentDescription = stringResource(R.string.assistant_history_back), tint = colors.ink, modifier = Modifier.size(22.dp))
            }
        }
        val items = history.items
        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
            when {
                history.failed && items == null -> Column(modifier = Modifier.padding(Space.s8), verticalArrangement = Arrangement.spacedBy(Space.s4)) {
                    Text(stringResource(R.string.assistant_history_failed), color = colors.warningInk)
                    TextButton(onClick = actions::retryHistory) { Text(stringResource(R.string.assistant_mail_retry), color = colors.ink) }
                }
                items == null -> CircularProgressIndicator(modifier = Modifier.align(Alignment.Center).size(28.dp), strokeWidth = 2.dp)
                items.isEmpty() -> Text(
                    stringResource(R.string.assistant_history_empty),
                    modifier = Modifier.padding(Space.s8), color = colors.ink2, style = TextStyle(fontSize = FontSize.lg),
                )
                else -> LazyColumn(modifier = Modifier.fillMaxSize()) {
                    if (history.openFailed || history.failed) {
                        item {
                            Text(
                                stringResource(if (history.openFailed) R.string.assistant_history_open_failed else R.string.assistant_history_failed),
                                modifier = Modifier.padding(horizontal = Space.s8, vertical = Space.s4), color = colors.warningInk,
                            )
                        }
                    }
                    items(items, key = { it.id }) { Conversation(it, actions) }
                    item {
                        TextButton(onClick = { actions.askDeleteAll(true) }, modifier = Modifier.padding(horizontal = Space.s4).heightIn(min = Size.touch)) {
                            Text(stringResource(R.string.assistant_history_delete_all), color = colors.warningInk)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Conversation(item: AiConversationSummary, actions: AssistantActions) {
    val colors = PlimailTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp).clickable { actions.open(item.id) }.padding(start = Space.s8, end = Space.s2),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            item.title.ifBlank { stringResource(R.string.assistant_title) },
            modifier = Modifier.weight(1f), color = colors.ink, style = TextStyle(fontSize = FontSize.input), maxLines = 2, overflow = TextOverflow.Ellipsis,
        )
        IconButton(onClick = { actions.delete(item.id) }, modifier = Modifier.size(Size.touch)) {
            Icon(
                Symbols.Delete,
                contentDescription = stringResource(R.string.assistant_history_delete_one, item.title),
                tint = colors.ink2, modifier = Modifier.size(22.dp),
            )
        }
    }
    HorizontalDivider(color = colors.line)
}

internal fun AssistantFailure.text() = when (this) {
    AssistantFailure.NotConfigured -> R.string.assistant_not_configured
    AssistantFailure.Quota -> R.string.assistant_quota
    AssistantFailure.Unreachable -> R.string.assistant_unreachable
    AssistantFailure.Failed -> R.string.assistant_failed
}
