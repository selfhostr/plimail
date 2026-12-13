package io.selfhostr.plimail.feature.compose

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.PlimailIcons
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Radius
import io.selfhostr.plimail.core.designsystem.SecondaryButton
import io.selfhostr.plimail.core.designsystem.Space

/** What the composer can do; the ViewModel in the app, no-ops in screenshot tests. */
interface ComposeActions {
    fun cancel() {}
    fun send() {}
    fun retry() {}
    fun onFrom(identity: Identity) {}
    fun onFocus(field: RecipientField?) {}
    fun onRecipientInput(field: RecipientField, text: String) {}
    fun commitInput(field: RecipientField) {}
    fun pickSuggestion(field: RecipientField, recipient: Recipient) {}
    fun removeRecipient(field: RecipientField, recipient: Recipient) {}
    fun showCcBcc() {}
    fun onSubject(value: String) {}
    fun onBody(value: TextFieldValue) {}
    fun toggleRich() {}
    fun bold() {}
    fun italic() {}
    fun list() {}
    fun insert(text: String) {}
    fun toggleQuote() {}
    fun toggleSignature() {}
    fun toggleHighPriority() {}
    fun toggleReadReceipt() {}
    fun insertTemplate(template: MailTemplate) {}
    fun openSchedule() {}
    fun schedule(at: java.time.Instant, zone: java.time.ZoneId) {}
    fun attachFiles() {}
    fun attachPhotos() {}
    fun removeAttachment(key: String) {}
    fun undo() {}
    fun confirmSend() {}
    fun dismissDialog() {}
    fun dismissError() {}
    fun saveAndClose() {}
    fun discard() {}
    fun openAi() {}
    fun closeAi() {}
    fun onAiInput(text: String) {}
    fun askAi() {}
    fun insertAi() {}
}

@Composable
fun ComposeRoute(mode: ComposeMode, sourceId: String?, onClose: () -> Unit, initialText: String? = null, viewModel: ComposeViewModel = hiltViewModel()) {
    LaunchedEffect(mode, sourceId) { viewModel.start(mode, sourceId, initialText) }
    val state by viewModel.state.collectAsStateWithLifecycle()
    LaunchedEffect(state.closed) { if (state.closed) onClose() }
    val context = LocalContext.current
    val files = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        viewModel.addFiles(uris.mapNotNull { context.pickedFile(it) })
    }
    val photos = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia()) { uris ->
        viewModel.addFiles(uris.mapNotNull { context.pickedFile(it) })
    }
    val actions = remember(viewModel) {
        object : ComposeActions {
            override fun cancel() = viewModel.cancel()
            override fun send() = viewModel.send()
            override fun retry() = viewModel.retry()
            override fun onFrom(identity: Identity) = viewModel.onFrom(identity)
            override fun onFocus(field: RecipientField?) = viewModel.onFocus(field)
            override fun onRecipientInput(field: RecipientField, text: String) = viewModel.onRecipientInput(field, text)
            override fun commitInput(field: RecipientField) = viewModel.commitInput(field)
            override fun pickSuggestion(field: RecipientField, recipient: Recipient) = viewModel.pickSuggestion(field, recipient)
            override fun removeRecipient(field: RecipientField, recipient: Recipient) = viewModel.removeRecipient(field, recipient)
            override fun showCcBcc() = viewModel.showCcBcc()
            override fun onSubject(value: String) = viewModel.onSubject(value)
            override fun onBody(value: TextFieldValue) = viewModel.onBody(value)
            override fun toggleRich() = viewModel.toggleRich()
            override fun bold() = viewModel.bold()
            override fun italic() = viewModel.italic()
            override fun list() = viewModel.list()
            override fun insert(text: String) = viewModel.insert(text)
            override fun toggleQuote() = viewModel.toggleQuote()
            override fun toggleSignature() = viewModel.toggleSignature()
            override fun toggleHighPriority() = viewModel.toggleHighPriority()
            override fun insertTemplate(template: MailTemplate) = viewModel.insertTemplate(template)
            override fun toggleReadReceipt() = viewModel.toggleReadReceipt()
            override fun openSchedule() = viewModel.openSchedule()
            override fun schedule(at: java.time.Instant, zone: java.time.ZoneId) = viewModel.schedule(at, zone)
            override fun attachFiles() = files.launch(arrayOf("*/*"))
            override fun attachPhotos() =
                photos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo))
            override fun removeAttachment(key: String) = viewModel.removeAttachment(key)
            override fun undo() = viewModel.undo()
            override fun confirmSend() = viewModel.confirmSend()
            override fun dismissDialog() = viewModel.dismissDialog()
            override fun dismissError() = viewModel.dismissError()
            override fun saveAndClose() = viewModel.saveAndClose()
            override fun discard() = viewModel.discard()
            override fun openAi() = viewModel.openAi()
            override fun closeAi() = viewModel.closeAi()
            override fun onAiInput(text: String) = viewModel.onAiInput(text)
            override fun askAi() = viewModel.askAi()
            override fun insertAi() = viewModel.insertAi()
        }
    }
    BackHandler { if (state.ai != null) actions.closeAi() else actions.cancel() }
    ComposeScreen(state, actions)
}

/** The composer of docs/design/mobile/Compose.dc.html. */
@Composable
fun ComposeScreen(state: ComposeUiState, actions: ComposeActions) {
    val colors = PlimailTheme.colors
    Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(modifier = Modifier.fillMaxSize().safeDrawingPadding().imePadding()) {
            TopBar(state, actions)
            ErrorBanner(state.error, actions)
            when {
                state.loading -> Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(color = colors.ink2)
                }
                state.loadError != null -> LoadError(state.loadError, actions, Modifier.weight(1f))
                else -> {
                    Column(modifier = Modifier.weight(1f).verticalScroll(rememberScrollState())) {
                        Header(state, actions)
                        Body(state, actions)
                        Attachments(state, actions)
                    }
                    if (state.rich) FormatBar(actions)
                    BottomBar(state, actions)
                }
            }
        }
        state.ai?.let { AiSheet(it, actions) }
    }
    when (state.dialog) {
        ComposeDialog.NoSubject -> AlertDialog(
            onDismissRequest = actions::dismissDialog,
            title = { Text(stringResource(R.string.compose_confirm_title)) },
            text = { Text(stringResource(R.string.compose_confirm_no_subject)) },
            confirmButton = { TextButton(onClick = actions::confirmSend) { Text(stringResource(R.string.compose_send)) } },
            dismissButton = { TextButton(onClick = actions::dismissDialog) { Text(stringResource(R.string.compose_back_to_message)) } },
        )
        ComposeDialog.Discard -> AlertDialog(
            onDismissRequest = actions::dismissDialog,
            title = { Text(stringResource(R.string.compose_discard_title)) },
            text = { Text(stringResource(R.string.compose_discard_hint)) },
            confirmButton = { TextButton(onClick = actions::saveAndClose) { Text(stringResource(R.string.compose_keep_draft)) } },
            dismissButton = {
                Row {
                    TextButton(onClick = actions::discard) {
                        Text(stringResource(R.string.compose_delete_draft), color = colors.warning)
                    }
                    TextButton(onClick = actions::dismissDialog) { Text(stringResource(R.string.compose_keep_writing)) }
                }
            },
        )
        ComposeDialog.Schedule -> ScheduleDialog(
            onPick = { actions.schedule(it.toInstant(), it.zone) },
            onDismiss = actions::dismissDialog,
        )
        null -> Unit
    }
}

@Composable
private fun TopBar(state: ComposeUiState, actions: ComposeActions) {
    val colors = PlimailTheme.colors
    val title = when (state.mode) {
        ComposeMode.New -> R.string.compose_title_new
        ComposeMode.Reply, ComposeMode.ReplyAll -> R.string.compose_title_reply
        ComposeMode.Forward -> R.string.compose_title_forward
    }
    Box(modifier = Modifier.fillMaxWidth().padding(start = Space.s4, end = Space.s4, top = Space.s4, bottom = Space.s3)) {
        // Always there, top left (retour 90): closes at once when nothing was written, else offers to keep the
        // draft.
        IconButton(onClick = actions::cancel, modifier = Modifier.align(Alignment.CenterStart).size(Size.touch)) {
            Icon(PlimailIcons.Close, contentDescription = stringResource(R.string.compose_close), tint = colors.ink, modifier = Modifier.size(24.dp))
        }
        Text(
            stringResource(title),
            modifier = Modifier.align(Alignment.Center).semantics { heading() },
            style = TextStyle(fontSize = FontSize.navTitle, fontWeight = FontWeight.SemiBold),
            color = colors.ink,
        )
        val busy = state.phase != SendPhase.Editing
        val description = stringResource(R.string.compose_send)
        Box(
            modifier = Modifier.align(Alignment.CenterEnd).padding(end = Space.s3).size(Size.touch).background(colors.primary, CircleShape)
                .clickable(enabled = state.editable, onClick = actions::send)
                .semantics { contentDescription = description },
            contentAlignment = Alignment.Center,
        ) {
            if (busy && state.phase !is SendPhase.Unknown) {
                CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp, color = colors.onPrimary)
            } else {
                Icon(ComposeIcons.Send, contentDescription = null, tint = colors.onPrimary, modifier = Modifier.size(20.dp))
            }
        }
    }
}

@Composable
private fun ErrorBanner(error: ComposeError?, actions: ComposeActions) {
    if (error == null) return
    val colors = PlimailTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = Space.s8, vertical = Space.s2)
            .background(colors.surface2, RoundedCornerShape(Radius.field))
            .border(1.dp, colors.warning.copy(alpha = 0.5f), RoundedCornerShape(Radius.field))
            .padding(start = Space.s6, top = Space.s2, bottom = Space.s2)
            .semantics { liveRegion = LiveRegionMode.Polite },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(errorText(error), modifier = Modifier.weight(1f), color = colors.warningInk, style = TextStyle(fontSize = FontSize.base))
        IconButton(onClick = actions::dismissError, modifier = Modifier.size(Size.touch)) {
            Icon(ComposeIcons.Close, contentDescription = stringResource(R.string.compose_dismiss), tint = colors.ink2, modifier = Modifier.size(16.dp))
        }
    }
}

@Composable
internal fun errorText(error: ComposeError): String = when (error) {
    ComposeError.LoadFailed -> stringResource(R.string.compose_error_load)
    ComposeError.Network -> stringResource(R.string.compose_error_network)
    ComposeError.NoAccount -> stringResource(R.string.compose_error_no_account)
    ComposeError.NoRecipient -> stringResource(R.string.compose_error_no_recipient)
    is ComposeError.BadRecipient -> stringResource(R.string.compose_error_bad_recipient, error.text)
    ComposeError.WaitFiles -> stringResource(R.string.compose_error_wait_files)
    is ComposeError.TooLarge -> stringResource(R.string.compose_error_too_large, error.name)
    ComposeError.StorageFull -> stringResource(R.string.compose_error_storage_full)
    is ComposeError.UploadFailed -> stringResource(R.string.compose_error_upload, error.name)
    ComposeError.RateLimited -> stringResource(R.string.compose_error_rate_limited)
    ComposeError.SmtpDisabled -> stringResource(R.string.compose_error_smtp_disabled)
    is ComposeError.SendFailed ->
        error.detail?.takeIf { it.isNotBlank() }?.let { stringResource(R.string.compose_error_send_detail, it) }
            ?: stringResource(R.string.compose_error_send)
    ComposeError.SendUnknown -> stringResource(R.string.compose_error_unknown)
    ComposeError.ScheduleFailed -> stringResource(R.string.compose_error_schedule)
    ComposeError.ScheduleTooSoon -> stringResource(R.string.compose_error_schedule_soon)
    ComposeError.ScheduleTooFar -> stringResource(R.string.compose_error_schedule_far)
    ComposeError.ScheduleTooMany -> stringResource(R.string.compose_error_schedule_many)
    ComposeError.UndoTooLate -> stringResource(R.string.compose_error_undo_late)
    ComposeError.UndoFailed -> stringResource(R.string.compose_error_undo_failed)
    ComposeError.SaveFailed -> stringResource(R.string.compose_save_failed)
    ComposeError.DeleteFailed -> stringResource(R.string.compose_error_delete)
}

@Composable
private fun LoadError(error: ComposeError, actions: ComposeActions, modifier: Modifier) {
    Column(
        modifier = modifier.fillMaxWidth().padding(Space.s12),
        verticalArrangement = Arrangement.spacedBy(Space.s8, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(errorText(error), color = PlimailTheme.colors.ink2, style = TextStyle(fontSize = FontSize.lg))
        SecondaryButton(stringResource(R.string.compose_retry), onClick = actions::retry, modifier = Modifier.widthIn(max = 280.dp))
    }
}

// ---- De, À, Cc, Cci, Objet --------------------------------------------------------------------------------

@Composable
private fun Header(state: ComposeUiState, actions: ComposeActions) {
    Column(modifier = Modifier.padding(horizontal = Space.s8)) {
        FromRow(state, actions)
        RecipientRow(RecipientField.To, stringResource(R.string.compose_to), state, actions)
        if (state.showCcBcc) {
            RecipientRow(RecipientField.Cc, stringResource(R.string.compose_cc), state, actions)
            RecipientRow(RecipientField.Bcc, stringResource(R.string.compose_bcc), state, actions)
        }
        FieldRow(label = stringResource(R.string.compose_subject)) {
            InlineField(
                value = state.subject,
                onValueChange = actions::onSubject,
                description = stringResource(R.string.compose_subject),
                enabled = state.editable,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Next),
                modifier = Modifier.weight(1f),
            )
        }
    }
}

/** A line of the header: the label in a 40 wide column, a line under it. */
@Composable
private fun FieldRow(label: String, content: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit) {
    val colors = PlimailTheme.colors
    Column {
        Row(
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(vertical = Space.s3),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Space.s5),
        ) {
            Text(label, modifier = Modifier.width(40.dp), color = colors.ink2, style = TextStyle(fontSize = FontSize.lg))
            content()
        }
        HorizontalDivider(color = colors.line)
    }
}

@Composable
private fun FromRow(state: ComposeUiState, actions: ComposeActions) {
    val colors = PlimailTheme.colors
    var open by rememberSaveable { mutableStateOf(false) }
    val choose = stringResource(R.string.compose_choose_from)
    FieldRow(label = stringResource(R.string.compose_from)) {
        Box(modifier = Modifier.weight(1f)) {
            Row(
                modifier = Modifier.fillMaxWidth().heightIn(min = Size.touch)
                    .clickable(enabled = state.editable && state.identities.size > 1) { open = true }
                    .semantics { contentDescription = "$choose, ${state.from?.email.orEmpty()}" },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    state.from?.email.orEmpty(),
                    modifier = Modifier.weight(1f),
                    color = colors.ink,
                    style = TextStyle(fontSize = FontSize.lg),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (state.identities.size > 1) Icon(ComposeIcons.Chevron, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(16.dp))
            }
            DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                state.identities.forEach { identity ->
                    DropdownMenuItem(
                        text = {
                            Column {
                                Text(identity.name, style = TextStyle(fontSize = FontSize.lg), color = colors.ink)
                                Text(identity.email, style = TextStyle(fontSize = FontSize.md), color = colors.ink2)
                            }
                        },
                        onClick = {
                            open = false
                            actions.onFrom(identity)
                        },
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun RecipientRow(field: RecipientField, label: String, state: ComposeUiState, actions: ComposeActions) {
    val colors = PlimailTheme.colors
    val recipients = state.recipients(field)
    Column {
        FieldRow(label = label) {
            FlowRow(
                modifier = Modifier.weight(1f),
                horizontalArrangement = Arrangement.spacedBy(Space.s3),
                verticalArrangement = Arrangement.spacedBy(Space.s3),
                itemVerticalAlignment = Alignment.CenterVertically,
            ) {
                recipients.forEach { r -> Chip(r, enabled = state.editable) { actions.removeRecipient(field, r) } }
                InlineField(
                    value = state.input(field),
                    onValueChange = { actions.onRecipientInput(field, it) },
                    description = stringResource(R.string.compose_add_recipient_in, label),
                    enabled = state.editable,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next, autoCorrectEnabled = false),
                    keyboardActions = KeyboardActions(onNext = { actions.commitInput(field) }),
                    modifier = Modifier.widthIn(min = 80.dp).weight(1f)
                        .onFocusChanged { if (it.isFocused) actions.onFocus(field) else if (state.activeField == field) actions.onFocus(null) },
                )
            }
            if (field == RecipientField.To && !state.showCcBcc) {
                Text(
                    stringResource(R.string.compose_cc_bcc),
                    modifier = Modifier.clickable(onClick = actions::showCcBcc).heightIn(min = Size.touch).padding(start = Space.s4, top = 12.dp),
                    color = colors.ink3,
                    style = TextStyle(fontSize = FontSize.lg),
                )
            }
        }
        if (state.activeField == field && state.suggestions.isNotEmpty()) Suggestions(field, state.suggestions, actions)
    }
}

@Composable
private fun Chip(recipient: Recipient, enabled: Boolean, onRemove: () -> Unit) {
    val colors = PlimailTheme.colors
    val remove = stringResource(R.string.compose_remove, recipient.label)
    Row(
        modifier = Modifier.height(30.dp).background(colors.selected, RoundedCornerShape(15.dp))
            .then(if (recipient.valid) Modifier else Modifier.border(1.dp, colors.warning, RoundedCornerShape(15.dp)))
            .padding(start = Space.s5, end = Space.s2),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            recipient.label,
            color = if (recipient.valid) colors.ink else colors.warningInk,
            style = TextStyle(fontSize = FontSize.base),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.widthIn(max = 220.dp),
        )
        // A 26 dp slot in the 30 dp chip of the mockup, with a 48 dp touch target centred on it.
        Box(modifier = Modifier.size(26.dp), contentAlignment = Alignment.Center) {
            Box(
                modifier = Modifier.requiredSize(Size.touch).clickable(enabled = enabled, onClick = onRemove).semantics { contentDescription = remove },
                contentAlignment = Alignment.Center,
            ) { Icon(ComposeIcons.Close, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(12.dp)) }
        }
    }
}

@Composable
private fun Suggestions(field: RecipientField, suggestions: List<Recipient>, actions: ComposeActions) {
    val colors = PlimailTheme.colors
    val title = stringResource(R.string.compose_suggestions)
    Column(
        modifier = Modifier.fillMaxWidth().padding(vertical = Space.s2).background(colors.surfaceRaised, RoundedCornerShape(Radius.field))
            .border(1.dp, colors.lineStrong, RoundedCornerShape(Radius.field)).semantics { contentDescription = title },
    ) {
        suggestions.forEach { s ->
            // The name, then the address on the same line. The address keeps up to two thirds of the row, so a
            // long name never pushes it out: two contacts with the same name stay apart.
            BoxWithConstraints(
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable { actions.pickSuggestion(field, s) }
                    .padding(horizontal = Space.s6, vertical = Space.s3),
                contentAlignment = Alignment.CenterStart,
            ) {
                val full = maxWidth
                val emailMax = full * 2 / 3
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s3)) {
                    if (s.name != null) {
                        Text(
                            s.name,
                            color = colors.ink,
                            style = TextStyle(fontSize = FontSize.lg),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                    }
                    Text(
                        s.email,
                        color = colors.ink2,
                        style = TextStyle(fontSize = FontSize.md),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.widthIn(max = if (s.name != null) emailMax else full),
                    )
                }
            }
        }
    }
}

/** A borderless one-line field of the header (recipients, subject). */
@Composable
private fun InlineField(
    value: String,
    onValueChange: (String) -> Unit,
    description: String,
    enabled: Boolean,
    modifier: Modifier = Modifier,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    keyboardActions: KeyboardActions = KeyboardActions.Default,
) {
    val colors = PlimailTheme.colors
    BasicTextField(
        value = value,
        onValueChange = onValueChange,
        enabled = enabled,
        singleLine = true,
        textStyle = TextStyle(fontSize = FontSize.lg, color = colors.ink),
        cursorBrush = SolidColor(colors.ink),
        keyboardOptions = keyboardOptions,
        keyboardActions = keyboardActions,
        modifier = modifier.heightIn(min = Size.touch).semantics { contentDescription = description },
        decorationBox = { inner -> Box(contentAlignment = Alignment.CenterStart, modifier = Modifier.heightIn(min = Size.touch)) { inner() } },
    )
}

// ---- Body, signature, quote -------------------------------------------------------------------------------

@Composable
private fun Body(state: ComposeUiState, actions: ComposeActions) {
    val colors = PlimailTheme.colors
    val bodyStyle = TextStyle(fontSize = FontSize.input, lineHeight = 24.sp, color = colors.inkBody)
    val description = stringResource(R.string.compose_body)
    Column(modifier = Modifier.padding(Space.s8), verticalArrangement = Arrangement.spacedBy(Space.s6)) {
        BasicTextField(
            value = state.body,
            onValueChange = actions::onBody,
            enabled = state.editable,
            textStyle = bodyStyle,
            cursorBrush = SolidColor(colors.ink),
            visualTransformation = if (state.rich) RichText.transformation(colors.ink3) else VisualTransformation.None,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            modifier = Modifier.fillMaxWidth().heightIn(min = 120.dp).semantics { contentDescription = description },
        )
        val signature = state.signature
        if (!state.signatureInText && (signature != null || (state.signatureRemoved && state.from?.signatureHtml != null))) {
            Column(verticalArrangement = Arrangement.spacedBy(Space.s2)) {
                if (signature != null) Text("--\n$signature", color = colors.ink2, style = bodyStyle.copy(color = colors.ink2))
                SmallAction(stringResource(if (state.signatureRemoved) R.string.compose_add_signature else R.string.compose_remove_signature), actions::toggleSignature)
            }
        }
        // A reopened draft keeps only the reply headers here: its quote is in the text.
        val quote = state.quote?.takeIf { it.text.isNotBlank() }
        if (quote != null) {
            Column(verticalArrangement = Arrangement.spacedBy(Space.s2)) {
                SmallAction(stringResource(if (state.showQuote) R.string.compose_hide_quote else R.string.compose_show_quote), actions::toggleQuote)
                if (state.showQuote) {
                    Text(
                        quote.text.trim(),
                        modifier = Modifier.fillMaxWidth().border(1.dp, colors.line, RoundedCornerShape(Radius.block)).padding(Space.s6),
                        color = colors.ink2,
                        style = TextStyle(fontSize = FontSize.base, lineHeight = 20.sp),
                    )
                } else {
                    Text(stringResource(R.string.compose_quoted_note), color = colors.ink3, style = TextStyle(fontSize = FontSize.md))
                }
            }
        }
    }
}

@Composable
private fun SmallAction(text: String, onClick: () -> Unit) {
    Text(
        text,
        modifier = Modifier.heightIn(min = Size.touch).clickable(onClick = onClick).padding(vertical = 12.dp),
        color = PlimailTheme.colors.info,
        style = TextStyle(fontSize = FontSize.base),
    )
}

// ---- Attachments ------------------------------------------------------------------------------------------

@Composable
private fun Attachments(state: ComposeUiState, actions: ComposeActions) {
    if (state.chips.isEmpty()) return
    val colors = PlimailTheme.colors
    Column(modifier = Modifier.padding(horizontal = Space.s8).padding(bottom = Space.s8), verticalArrangement = Arrangement.spacedBy(Space.s4)) {
        state.chips.forEach { a ->
            val remove = stringResource(R.string.compose_remove, a.name)
            Row(
                modifier = Modifier.fillMaxWidth().background(colors.surface2, RoundedCornerShape(Radius.field))
                    .border(1.dp, colors.line, RoundedCornerShape(Radius.field)).padding(start = Space.s6),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(ComposeIcons.File, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(20.dp))
                Column(modifier = Modifier.weight(1f).padding(horizontal = Space.s5, vertical = Space.s4), verticalArrangement = Arrangement.spacedBy(Space.s1)) {
                    Text(a.name, color = colors.ink, style = TextStyle(fontSize = FontSize.base), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    val upload = a as? ComposeAttachment.Upload
                    val detail = when {
                        upload?.uploading == true && upload.progress != null ->
                            stringResource(R.string.compose_uploading, a.size?.let(::formatSize).orEmpty(), (upload.progress * 100).toInt())
                        a is ComposeAttachment.Forwarded -> "${formatSize(a.size)} · ${stringResource(R.string.compose_forwarded)}"
                        else -> a.size?.let(::formatSize).orEmpty()
                    }
                    Text(detail, color = colors.ink2, style = TextStyle(fontSize = FontSize.sm))
                    if (upload?.uploading == true) {
                        val p = upload.progress
                        if (p != null) {
                            LinearProgressIndicator(progress = { p }, modifier = Modifier.fillMaxWidth().height(3.dp), color = colors.ink, trackColor = colors.lineStrong)
                        } else {
                            LinearProgressIndicator(modifier = Modifier.fillMaxWidth().height(3.dp), color = colors.ink, trackColor = colors.lineStrong)
                        }
                    }
                }
                IconButton(onClick = { actions.removeAttachment(a.key) }, enabled = state.editable, modifier = Modifier.size(Size.touch)) {
                    Icon(ComposeIcons.Close, contentDescription = remove, tint = colors.ink2, modifier = Modifier.size(16.dp))
                }
            }
        }
    }
}

// ---- Bottom bars --------------------------------------------------------------------------------------------

@Composable
private fun FormatBar(actions: ComposeActions) {
    val colors = PlimailTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth().background(colors.surface).padding(horizontal = Space.s5),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ToolButton(ComposeIcons.Format, stringResource(R.string.compose_bold), actions::bold)
        ToolButton(ComposeIcons.Italic, stringResource(R.string.compose_italic), actions::italic)
        ToolButton(ComposeIcons.List, stringResource(R.string.compose_list), actions::list)
    }
}

private val EMOJIS = listOf(
    "😀", "😊", "😉", "😂", "🙂", "😍", "🤔", "😅", "👍", "👎", "👏", "🙏",
    "🎉", "❤️", "🔥", "✅", "❌", "⚠️", "📎", "📅", "☕", "🚀", "💡", "👋",
)

@Composable
private fun BottomBar(state: ComposeUiState, actions: ComposeActions) {
    val colors = PlimailTheme.colors
    Column(modifier = Modifier.fillMaxWidth().background(colors.surface)) {
        HorizontalDivider(color = colors.line)
        when (val phase = state.phase) {
            is SendPhase.Held -> HeldBar(stringResource(R.string.compose_held, phase.secondsLeft), actions::undo)
            is SendPhase.Scheduled -> HeldBar(stringResource(R.string.compose_scheduled, scheduleLabel(phase.at)), null)
            SendPhase.Sending, SendPhase.Delivering, SendPhase.Sent -> HeldBar(stringResource(R.string.compose_sending), null)
            else -> Row(
                modifier = Modifier.fillMaxWidth().navigationBarsPadding().padding(start = 10.dp, end = 10.dp, top = Space.s4, bottom = Space.s4),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                val enabled = state.editable
                ToolButton(ComposeIcons.Attach, stringResource(R.string.compose_attach), actions::attachFiles, enabled)
                ToolButton(ComposeIcons.Photo, stringResource(R.string.compose_photo), actions::attachPhotos, enabled)
                ToolButton(ComposeIcons.Format, stringResource(R.string.compose_formatting), actions::toggleRich, enabled, selected = state.rich)
                EmojiButton(enabled, actions)
                if (state.aiReady) ToolButton(ComposeIcons.Assistant, stringResource(R.string.compose_ai), actions::openAi, enabled)
                OptionsButton(state, actions)
                Spacer(Modifier.weight(1f))
                DraftLine(state.draftStatus)
            }
        }
    }
}

@Composable
private fun HeldBar(text: String, onUndo: (() -> Unit)?) {
    val colors = PlimailTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth().navigationBarsPadding().heightIn(min = 60.dp).padding(horizontal = Space.s8)
            .semantics { liveRegion = LiveRegionMode.Polite },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(text, modifier = Modifier.weight(1f), color = colors.ink, style = TextStyle(fontSize = FontSize.lg))
        if (onUndo != null) {
            TextButton(onClick = onUndo, modifier = Modifier.heightIn(min = Size.touch)) {
                Text(stringResource(R.string.compose_undo), color = colors.info, style = TextStyle(fontSize = FontSize.input, fontWeight = FontWeight.SemiBold))
            }
        }
    }
}

@Composable
private fun DraftLine(status: DraftStatus) {
    val text = when (status) {
        DraftStatus.Idle -> return
        DraftStatus.Saving -> stringResource(R.string.compose_saving)
        is DraftStatus.Saved -> stringResource(R.string.compose_saved_at, status.at)
        DraftStatus.Failed -> stringResource(R.string.compose_save_failed)
    }
    Text(
        text,
        modifier = Modifier.padding(end = Space.s3).widthIn(max = 120.dp),
        color = if (status == DraftStatus.Failed) PlimailTheme.colors.warningInk else PlimailTheme.colors.ink3,
        style = TextStyle(fontSize = FontSize.xs),
        maxLines = 2,
    )
}

@Composable
private fun ToolButton(icon: ImageVector, label: String, onClick: () -> Unit, enabled: Boolean = true, selected: Boolean = false) {
    val colors = PlimailTheme.colors
    IconButton(
        onClick = onClick,
        enabled = enabled,
        modifier = Modifier.size(Size.touch).background(if (selected) colors.selected else colors.surface, RoundedCornerShape(10.dp)),
    ) { Icon(icon, contentDescription = label, tint = if (enabled) colors.inkSoft else colors.ink3, modifier = Modifier.size(20.dp)) }
}

@Composable
private fun EmojiButton(enabled: Boolean, actions: ComposeActions) {
    var open by remember { mutableStateOf(false) }
    Box {
        ToolButton(ComposeIcons.Emoji, stringResource(R.string.compose_emoji), { open = true }, enabled)
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            EMOJIS.chunked(6).forEach { row ->
                Row {
                    row.forEach { e ->
                        Box(
                            modifier = Modifier.size(Size.touch).clickable {
                                open = false
                                actions.insert(e)
                            },
                            contentAlignment = Alignment.Center,
                        ) { Text(e, style = TextStyle(fontSize = 22.sp)) }
                    }
                }
            }
        }
    }
}

@Composable
private fun OptionsButton(state: ComposeUiState, actions: ComposeActions) {
    var open by remember { mutableStateOf(false) }
    var templates by remember { mutableStateOf(false) }
    val colors = PlimailTheme.colors
    Box {
        ToolButton(ComposeIcons.Options, stringResource(R.string.compose_options), { open = true }, state.editable)
        DropdownMenu(expanded = templates, onDismissRequest = { templates = false }) {
            if (state.templates.isEmpty()) {
                DropdownMenuItem(text = { Text(stringResource(R.string.compose_no_templates), color = colors.ink2) }, enabled = false, onClick = {})
            }
            state.templates.forEach { template ->
                DropdownMenuItem(
                    text = { Text(template.name) },
                    onClick = {
                        templates = false
                        actions.insertTemplate(template)
                    },
                )
            }
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.compose_high_priority)) },
                trailingIcon = { if (state.highPriority) Text("✓", color = colors.ink) },
                onClick = {
                    open = false
                    actions.toggleHighPriority()
                },
            )
            DropdownMenuItem(
                text = { Text(stringResource(R.string.compose_read_receipt)) },
                trailingIcon = { if (state.readReceipt) Text("✓", color = colors.ink) },
                onClick = {
                    open = false
                    actions.toggleReadReceipt()
                },
            )
            DropdownMenuItem(
                text = { Text(stringResource(R.string.compose_templates)) },
                onClick = {
                    open = false
                    templates = true
                },
            )
            DropdownMenuItem(
                text = { Text(stringResource(R.string.compose_send_later)) },
                onClick = {
                    open = false
                    actions.openSchedule()
                },
            )
            DropdownMenuItem(
                text = { Text(stringResource(R.string.compose_delete_draft), color = colors.warning) },
                onClick = {
                    open = false
                    actions.discard()
                },
            )
        }
    }
}

// ---- Assistant -----------------------------------------------------------------------------------------------

/**
 * "Assistant IA": a sheet over the composer with the conversation, the answer as it streams in, a field to ask, and
 * "Insérer", which puts the last answer into the message.
 */
@Composable
private fun AiSheet(chat: AiChatState, actions: ComposeActions) {
    val colors = PlimailTheme.colors
    val title = stringResource(R.string.compose_ai)
    val close = stringResource(R.string.compose_ai_close)
    Box(modifier = Modifier.fillMaxSize()) {
        Box(
            modifier = Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.45f))
                .clickable(onClickLabel = close, onClick = actions::closeAi),
        )
        Surface(
            modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth().heightIn(max = 560.dp),
            color = colors.surfaceRaised,
            shape = RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp),
        ) {
            Column(modifier = Modifier.navigationBarsPadding().imePadding().padding(horizontal = Space.s8, vertical = Space.s4)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        title,
                        modifier = Modifier.weight(1f).semantics { heading() },
                        color = colors.ink,
                        style = TextStyle(fontSize = FontSize.navTitle, fontWeight = FontWeight.SemiBold),
                    )
                    IconButton(onClick = actions::closeAi, modifier = Modifier.size(Size.touch)) {
                        Icon(ComposeIcons.Close, contentDescription = close, tint = colors.ink2, modifier = Modifier.size(16.dp))
                    }
                }
                Column(
                    modifier = Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(vertical = Space.s4),
                    verticalArrangement = Arrangement.spacedBy(Space.s4),
                ) {
                    if (chat.turns.isEmpty()) {
                        Text(stringResource(R.string.compose_ai_hint), color = colors.ink3, style = TextStyle(fontSize = FontSize.base))
                    }
                    chat.turns.forEach { turn -> AiBubble(turn, streaming = chat.streaming && turn === chat.turns.last()) }
                    chat.failure?.let { failure ->
                        val text = stringResource(
                            when (failure) {
                                AiFailure.NotConfigured -> R.string.compose_ai_not_configured
                                AiFailure.Quota -> R.string.compose_ai_quota
                                AiFailure.Unreachable -> R.string.compose_ai_unreachable
                                AiFailure.Failed -> R.string.compose_ai_failed
                            },
                        )
                        Text(text, color = colors.warningInk, style = TextStyle(fontSize = FontSize.base), modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
                    }
                }
                val answer = chat.lastAnswer
                if (answer != null) {
                    SecondaryButton(stringResource(R.string.compose_ai_insert), onClick = actions::insertAi, modifier = Modifier.fillMaxWidth())
                    Spacer(Modifier.height(Space.s4))
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s3)) {
                    val field = stringResource(R.string.compose_ai_field)
                    Box(
                        modifier = Modifier.weight(1f).heightIn(min = Size.touch).border(1.dp, colors.lineStrong, RoundedCornerShape(Radius.field))
                            .padding(horizontal = Space.s6, vertical = Space.s4),
                        contentAlignment = Alignment.CenterStart,
                    ) {
                        if (chat.input.isEmpty()) Text(field, color = colors.ink3, style = TextStyle(fontSize = FontSize.lg))
                        BasicTextField(
                            value = chat.input,
                            onValueChange = actions::onAiInput,
                            enabled = !chat.streaming,
                            textStyle = TextStyle(fontSize = FontSize.lg, color = colors.ink),
                            cursorBrush = SolidColor(colors.ink),
                            maxLines = 4,
                            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Send),
                            keyboardActions = KeyboardActions(onSend = { actions.askAi() }),
                            modifier = Modifier.fillMaxWidth().semantics { contentDescription = field },
                        )
                    }
                    val ask = stringResource(R.string.compose_ai_ask)
                    val canAsk = !chat.streaming && chat.input.isNotBlank()
                    Box(
                        modifier = Modifier.size(Size.touch).background(if (canAsk) colors.primary else colors.selected, CircleShape)
                            .clickable(enabled = canAsk, onClick = actions::askAi).semantics { contentDescription = ask },
                        contentAlignment = Alignment.Center,
                    ) {
                        if (chat.streaming) {
                            CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp, color = colors.ink2)
                        } else {
                            Icon(ComposeIcons.Send, contentDescription = null, tint = if (canAsk) colors.onPrimary else colors.ink3, modifier = Modifier.size(18.dp))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun AiBubble(turn: AiTurn, streaming: Boolean) {
    val colors = PlimailTheme.colors
    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = if (turn.fromUser) Arrangement.End else Arrangement.Start) {
        Text(
            turn.text.ifEmpty { if (streaming) "…" else "" },
            modifier = Modifier.widthIn(max = 300.dp)
                .background(if (turn.fromUser) colors.selected else colors.surface, RoundedCornerShape(Radius.block))
                .padding(horizontal = Space.s6, vertical = Space.s4)
                .then(if (streaming) Modifier.semantics { liveRegion = LiveRegionMode.Polite } else Modifier),
            color = colors.ink,
            style = TextStyle(fontSize = FontSize.base, lineHeight = 20.sp),
        )
    }
}
