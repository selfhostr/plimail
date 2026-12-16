package io.selfhostr.plimail.feature.assistant

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Symbols

/**
 * The assistant's actions on the open message (iOS `AIMailSheet`), in a full-height sheet: the list of actions and a
 * question about the mail, then the answer alone, readable, with Copier / Ouvrir dans l'éditeur / Recommencer under
 * it. [onReply] gets the written reply: the reader opens the composer on it. The answer stays with the message while
 * the sheet is closed and opened again.
 */
@Composable
fun MailAssistantSheet(
    messageId: String,
    onReply: (String) -> Unit,
    onDismiss: () -> Unit,
    viewModel: MailAssistantViewModel = hiltViewModel(key = "assistant-$messageId"),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val clipboard = LocalClipboardManager.current
    MailAssistantContent(
        state = state,
        onDismiss = onDismiss,
        onRun = { viewModel.run(messageId, it) },
        onQuestion = viewModel::setQuestion,
        onAsk = { viewModel.ask(messageId) },
        onRetry = { viewModel.retry(messageId) },
        onBack = viewModel::back,
        onReply = onReply,
        onCopy = { clipboard.setText(AnnotatedString(it)) },
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MailAssistantContent(
    state: MailAssistantState,
    onDismiss: () -> Unit,
    onRun: (MailAction) -> Unit,
    onQuestion: (String) -> Unit,
    onAsk: () -> Unit,
    onRetry: () -> Unit,
    onBack: () -> Unit,
    onReply: (String) -> Unit,
    onCopy: (String) -> Unit,
) {
    val colors = PlimailTheme.colors
    // The answer is the content of the sheet: it opens at full height, never half hidden.
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.canvas,
    ) {
        MailAssistantPage(state, onDismiss, onRun, onQuestion, onAsk, onRetry, onBack, onReply, onCopy)
    }
}

/** What the sheet holds; drawn alone by the screenshot tests (a sheet does not show in them). */
@Composable
fun MailAssistantPage(
    state: MailAssistantState,
    onDismiss: () -> Unit,
    onRun: (MailAction) -> Unit,
    onQuestion: (String) -> Unit,
    onAsk: () -> Unit,
    onRetry: () -> Unit,
    onBack: () -> Unit,
    onReply: (String) -> Unit,
    onCopy: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier.fillMaxWidth().fillMaxHeight(0.94f).background(PlimailTheme.colors.canvas).navigationBarsPadding()) {
        TopLine(showBack = state.action != null, onBack = onBack, onDone = onDismiss)
        if (state.action == null) {
            Menu(state, onRun, onQuestion, onAsk, Modifier.weight(1f))
        } else {
            ResultPage(state, Modifier.weight(1f))
            if (!state.running && (state.text.isNotEmpty() || state.failure != null)) ResultActions(state, onCopy, onReply, onRetry)
        }
    }
}

/** The sheet's bar: "Actions" back on the left once an answer shows, the title, "OK" on the right. */
@Composable
private fun TopLine(showBack: Boolean, onBack: () -> Unit, onDone: () -> Unit) {
    val colors = PlimailTheme.colors
    Box(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 8.dp)) {
        if (showBack) {
            Row(
                Modifier.align(Alignment.CenterStart).heightIn(min = 48.dp).clip(RoundedCornerShape(8.dp))
                    .clickable(role = Role.Button, onClick = onBack).padding(end = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Symbols.ChevronLeft, contentDescription = null, tint = colors.info, modifier = Modifier.size(28.dp))
                Text(stringResource(R.string.assistant_mail_actions), color = colors.info, style = TextStyle(fontSize = 17.sp))
            }
        }
        Text(
            stringResource(R.string.assistant_mail_title),
            modifier = Modifier.align(Alignment.Center).semantics { heading() },
            style = TextStyle(fontSize = FontSize.navTitle, fontWeight = FontWeight.SemiBold), color = colors.ink,
        )
        Text(
            stringResource(R.string.assistant_mail_ok),
            modifier = Modifier.align(Alignment.CenterEnd).heightIn(min = 48.dp).clip(RoundedCornerShape(8.dp))
                .clickable(role = Role.Button, onClick = onDone).padding(horizontal = 8.dp, vertical = 11.dp),
            color = colors.info, style = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold),
        )
    }
}

@Composable
private fun Menu(state: MailAssistantState, onRun: (MailAction) -> Unit, onQuestion: (String) -> Unit, onAsk: () -> Unit, modifier: Modifier) {
    val colors = PlimailTheme.colors
    Column(modifier.verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp)) {
        Card {
            val enabled = !state.running
            Item(Symbols.FormatAlignLeft, R.string.assistant_mail_summarize, enabled) { onRun(MailAction.Summarize) }
            Divider()
            Item(Symbols.Reply, R.string.assistant_mail_reply, enabled) { onRun(MailAction.Reply) }
            Divider()
            Item(Symbols.Translate, R.string.assistant_mail_translate, enabled) { onRun(MailAction.Translate) }
            Divider()
            Item(Symbols.Checklist, R.string.assistant_mail_tasks, enabled) { onRun(MailAction.Tasks) }
            Divider()
            Item(Symbols.CalendarAddOn, R.string.assistant_mail_event, enabled) { onRun(MailAction.Event) }
        }
        Text(
            stringResource(R.string.assistant_mail_ask_title).uppercase(),
            modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 24.dp, bottom = 6.dp),
            style = TextStyle(fontSize = FontSize.md), color = colors.ink2,
        )
        Card {
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                val prompt = stringResource(R.string.assistant_mail_question)
                Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                    if (state.question.isEmpty()) Text(prompt, color = colors.ink3, style = TextStyle(fontSize = 17.sp))
                    BasicTextField(
                        value = state.question,
                        onValueChange = onQuestion,
                        singleLine = true,
                        textStyle = TextStyle(fontSize = 17.sp, color = colors.ink),
                        cursorBrush = SolidColor(colors.ink),
                        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Send),
                        keyboardActions = KeyboardActions(onSend = { onAsk() }),
                        modifier = Modifier.fillMaxWidth().semantics { contentDescription = prompt },
                    )
                }
                val ask = stringResource(R.string.assistant_mail_ask)
                Box(
                    Modifier.size(48.dp).clickable(enabled = state.canAsk, role = Role.Button, onClick = onAsk).semantics { contentDescription = ask },
                    contentAlignment = Alignment.Center,
                ) {
                    Box(
                        Modifier.size(28.dp).alpha(if (state.canAsk) 1f else 0.4f).clip(CircleShape).background(colors.primary),
                        contentAlignment = Alignment.Center,
                    ) { Icon(Symbols.ArrowUpward, contentDescription = null, tint = colors.onPrimary, modifier = Modifier.size(18.dp)) }
                }
            }
        }
    }
}

@Composable
private fun Card(content: @Composable () -> Unit) {
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(PlimailTheme.colors.surfaceRaised)) { content() }
}

@Composable
private fun Divider() = HorizontalDivider(Modifier.padding(start = 54.dp), color = PlimailTheme.colors.line)

@Composable
private fun Item(icon: ImageVector, label: Int, enabled: Boolean, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick).padding(horizontal = 16.dp).alpha(if (enabled) 1f else 0.5f),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Icon(icon, contentDescription = null, tint = colors.ink, modifier = Modifier.size(22.dp))
        Text(stringResource(label), color = colors.ink, style = TextStyle(fontSize = 17.sp))
    }
}

/** The answer alone, in a scrolling page: readable text first, the buttons in a bar under it that never covers it. */
@Composable
private fun ResultPage(state: MailAssistantState, modifier: Modifier) {
    val colors = PlimailTheme.colors
    Column(modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        if (state.running && state.text.isEmpty()) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp, color = colors.ink2)
                Text(stringResource(R.string.assistant_mail_thinking), color = colors.ink2, style = TextStyle(fontSize = FontSize.lg))
            }
        }
        if (state.text.isNotEmpty()) {
            SelectionContainer {
                Text(state.text, color = colors.ink, style = TextStyle(fontSize = 17.sp, lineHeight = 27.sp), modifier = Modifier.fillMaxWidth())
            }
            if (state.running) CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = colors.ink2)
        }
        if (state.done) Structured(state)
        state.failure?.let { Text(stringResource(it.text()), color = colors.warningInk, style = TextStyle(fontSize = FontSize.input)) }
    }
}

/** The tasks and the meeting the assistant found. */
@Composable
private fun Structured(state: MailAssistantState) {
    val colors = PlimailTheme.colors
    state.tasks.forEach { task ->
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(Symbols.CheckCircle, contentDescription = null, tint = colors.ink, modifier = Modifier.size(20.dp))
                Text(task.summary, color = colors.ink, style = TextStyle(fontSize = FontSize.input))
            }
            task.due?.let { Text(stringResource(R.string.assistant_mail_due, it.`value`), color = colors.ink2, style = TextStyle(fontSize = FontSize.md)) }
        }
    }
    if (state.action == MailAction.Tasks && state.tasks.isEmpty()) {
        Text(stringResource(R.string.assistant_mail_no_tasks), color = colors.ink, style = TextStyle(fontSize = 17.sp))
    }
    val event = state.event
    if (event != null) {
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(Symbols.CalendarMonth, contentDescription = null, tint = colors.ink, modifier = Modifier.size(20.dp))
                Text(event.summary, color = colors.ink, style = TextStyle(fontSize = FontSize.input))
            }
            Text("${event.start} → ${event.end}", color = colors.ink2, style = TextStyle(fontSize = FontSize.md))
            event.location?.takeIf { it.isNotBlank() }?.let { Text(it, color = colors.ink2, style = TextStyle(fontSize = FontSize.md)) }
        }
    } else if (state.action == MailAction.Event) {
        Text(stringResource(R.string.assistant_mail_no_event), color = colors.ink, style = TextStyle(fontSize = 17.sp))
    }
}

/** Copier, Ouvrir dans l'éditeur (a written reply), Recommencer (not for a question), on the grey bar. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ResultActions(state: MailAssistantState, onCopy: (String) -> Unit, onReply: (String) -> Unit, onRetry: () -> Unit) {
    FlowRow(
        Modifier.fillMaxWidth().background(PlimailTheme.colors.surface2).padding(horizontal = 16.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (state.text.isNotEmpty()) BorderedButton(Symbols.ContentCopy, stringResource(R.string.assistant_mail_copy)) { onCopy(state.text) }
        if (state.action == MailAction.Reply && state.text.isNotEmpty()) {
            BorderedButton(Symbols.EditSquare, stringResource(R.string.assistant_mail_open_compose)) { onReply(state.text) }
        }
        if (state.action != null && state.action != MailAction.Ask) BorderedButton(Symbols.Refresh, stringResource(R.string.assistant_mail_retry), onRetry)
    }
}

/** The iOS `.bordered` button: a soft grey fill, the icon and the title in ink. */
@Composable
private fun BorderedButton(icon: ImageVector, label: String, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Row(
        Modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(10.dp)).background(colors.lineStrong)
            .clickable(role = Role.Button, onClick = onClick).padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Icon(icon, contentDescription = null, tint = colors.ink, modifier = Modifier.size(18.dp))
        Text(label, color = colors.ink, style = TextStyle(fontSize = FontSize.lg, fontWeight = FontWeight.Medium))
    }
}
