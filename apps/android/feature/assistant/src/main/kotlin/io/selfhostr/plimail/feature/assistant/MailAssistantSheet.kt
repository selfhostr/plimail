package io.selfhostr.plimail.feature.assistant

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Radius
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.Symbols

/**
 * The assistant's actions on the open message (summarize, write a reply, translate, ask a question), in a sheet.
 * [onReply] gets the written reply: the reader opens the composer on it. The answer stays with the message while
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
    onReply: (String) -> Unit,
    onCopy: (String) -> Unit,
) {
    val colors = PlimailTheme.colors
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = colors.surfaceRaised) {
        Column(modifier = Modifier.navigationBarsPadding().verticalScroll(rememberScrollState()).padding(bottom = Space.s8)) {
            Text(
                stringResource(R.string.assistant_mail_title),
                modifier = Modifier.padding(horizontal = Space.s8, vertical = Space.s4).semantics { heading() },
                style = TextStyle(fontSize = FontSize.navTitle, fontWeight = FontWeight.SemiBold), color = colors.ink,
            )
            Item(R.string.assistant_mail_summarize, !state.running) { onRun(MailAction.Summarize) }
            Item(R.string.assistant_mail_reply, !state.running) { onRun(MailAction.Reply) }
            Item(R.string.assistant_mail_translate, !state.running) { onRun(MailAction.Translate) }
            Text(
                stringResource(R.string.assistant_mail_ask_title),
                modifier = Modifier.padding(start = Space.s8, end = Space.s8, top = Space.s6, bottom = Space.s3),
                style = TextStyle(fontSize = FontSize.md, fontWeight = FontWeight.SemiBold), color = colors.ink2,
            )
            Row(
                modifier = Modifier.padding(horizontal = Space.s8),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Space.s4),
            ) {
                OutlinedTextField(
                    value = state.question,
                    onValueChange = onQuestion,
                    modifier = Modifier.weight(1f).heightIn(min = Size.field),
                    placeholder = { Text(stringResource(R.string.assistant_mail_question)) },
                    singleLine = true,
                    textStyle = TextStyle(fontSize = FontSize.input, color = colors.ink),
                    shape = RoundedCornerShape(Radius.field),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedContainerColor = colors.surface2, unfocusedContainerColor = colors.surface2,
                        unfocusedBorderColor = colors.lineStrong, focusedBorderColor = colors.ink2,
                        unfocusedPlaceholderColor = colors.ink3, focusedPlaceholderColor = colors.ink3,
                    ),
                )
                IconButton(onClick = onAsk, enabled = state.canAsk, modifier = Modifier.size(Size.touch)) {
                    Icon(
                        Symbols.Send, contentDescription = stringResource(R.string.assistant_mail_ask),
                        tint = if (state.canAsk) colors.ink else colors.ink3, modifier = Modifier.size(24.dp),
                    )
                }
            }
            Answer(state, onRetry, onReply, onCopy)
        }
    }
}

@Composable
private fun Answer(state: MailAssistantState, onRetry: () -> Unit, onReply: (String) -> Unit, onCopy: (String) -> Unit) {
    val colors = PlimailTheme.colors
    if (state.action == null) return
    Column(modifier = Modifier.padding(horizontal = Space.s8, vertical = Space.s6), verticalArrangement = Arrangement.spacedBy(Space.s4)) {
        if (state.running) {
            CircularProgressIndicator(modifier = Modifier.size(24.dp), strokeWidth = 2.dp, color = colors.ink2)
        }
        if (state.text.isNotEmpty()) {
            SelectionContainer {
                Text(state.text, color = colors.inkBody, style = TextStyle(fontSize = FontSize.input, lineHeight = 24.sp))
            }
        }
        state.failure?.let { Text(stringResource(it.text()), color = colors.warningInk, style = TextStyle(fontSize = FontSize.base)) }
        if (!state.running && state.text.isNotEmpty()) {
            if (state.action == MailAction.Reply) {
                TextButton(onClick = { onReply(state.text) }, modifier = Modifier.heightIn(min = Size.touch)) {
                    Text(stringResource(R.string.assistant_mail_open_compose), color = colors.ink, fontWeight = FontWeight.SemiBold)
                }
            }
            TextButton(onClick = { onCopy(state.text) }, modifier = Modifier.heightIn(min = Size.touch)) {
                Text(stringResource(R.string.assistant_mail_copy), color = colors.ink)
            }
        }
        if (!state.running && (state.text.isNotEmpty() || state.failure != null)) {
            TextButton(onClick = onRetry, modifier = Modifier.heightIn(min = Size.touch)) {
                Text(stringResource(R.string.assistant_mail_retry), color = colors.ink)
            }
        }
    }
}

@Composable
private fun Item(label: Int, enabled: Boolean, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick).padding(horizontal = Space.s8),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(stringResource(label), color = if (enabled) colors.ink else colors.ink3, style = TextStyle(fontSize = FontSize.input))
    }
}
