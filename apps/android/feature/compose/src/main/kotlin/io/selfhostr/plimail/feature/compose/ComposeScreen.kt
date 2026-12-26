package io.selfhostr.plimail.feature.compose

import io.selfhostr.plimail.core.ui.uses24Hour
import androidx.activity.compose.BackHandler
import androidx.annotation.PluralsRes
import androidx.annotation.StringRes
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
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
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.EditorHeader
import io.selfhostr.plimail.core.designsystem.EditorTitle
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Radius
import io.selfhostr.plimail.core.designsystem.SecondaryButton
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.Symbols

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
    fun toggleSignature() {}
    fun toggleHighPriority() {}
    fun toggleReadReceipt() {}
    fun insertTemplate(template: MailTemplate) {}
    fun openSchedule() {}
    fun schedule(at: java.time.Instant, zone: java.time.ZoneId) {}
    fun attachFiles() {}
    fun attachPhotos() {}
    fun removeAttachment(key: String) {}
    fun retryFiles() {}
    fun withoutFiles() {}
    fun sendAnyway() {}
    fun seeScheduled() {}
    fun undo() {}
    fun confirmSend() {}
    fun dismissDialog() {}
    fun dismissError() {}
    fun saveAndClose() {}
    fun discard() {}
    fun openAi() {}
    fun closeAi() {}
    fun runAi(action: DraftAction) {}
    fun applyAi() {}
}

@Composable
fun ComposeRoute(mode: ComposeMode, sourceId: String?, onClose: () -> Unit, initialText: String? = null, link: MailtoLink? = null, sharedId: String? = null, draft: DraftRef? = null, options: ReopenOptions = ReopenOptions(), localId: String? = null, onScheduled: () -> Unit = {}, viewModel: ComposeViewModel = hiltViewModel()) {
    LaunchedEffect(mode, sourceId) { viewModel.start(mode, sourceId, initialText, link, sharedId, draft, options, localId) }
    // The process may end any time from here.
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { viewModel.keepNow() }
    val state by viewModel.state.collectAsStateWithLifecycle()
    LaunchedEffect(state.closed) { if (state.closed) onClose() }
    val context = LocalContext.current
    val files = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        viewModel.addFiles(uris.mapNotNull { context.pickedFile(it) })
    }
    val photos = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia()) { uris ->
        viewModel.addFiles(uris.mapNotNull { context.pickedFile(it) })
    }
    val toScheduled by rememberUpdatedState(onScheduled)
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
            override fun retryFiles() = viewModel.retryFiles()
            override fun withoutFiles() = viewModel.withoutFiles()
            override fun sendAnyway() = viewModel.sendAnyway()
            override fun seeScheduled() {
                viewModel.seeScheduled()
                toScheduled()
            }
            override fun undo() = viewModel.undo()
            override fun confirmSend() = viewModel.confirmSend()
            override fun dismissDialog() = viewModel.dismissDialog()
            override fun dismissError() = viewModel.dismissError()
            override fun saveAndClose() = viewModel.saveAndClose()
            override fun discard() = viewModel.discard()
            override fun openAi() = viewModel.openAi()
            override fun closeAi() = viewModel.closeAi()
            override fun runAi(action: DraftAction) = viewModel.runAi(action)
            override fun applyAi() = viewModel.applyAi()
        }
    }
    BackHandler { if (state.ai != null) actions.closeAi() else actions.cancel() }
    ComposeScreen(state, actions)
}

/** The composer of the mobile mockup Compose. */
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
                    Column(modifier = Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
                        Header(state, actions)
                        Attachments(state, actions)
                        Body(state, actions)
                    }
                    if (state.rich) FormatBar(actions)
                    BottomBar(state, actions)
                }
            }
        }
        state.ai?.let { AiSheet(it, state, actions) }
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
        ComposeDialog.SendWithoutFiles, ComposeDialog.ScheduleWithoutFiles -> WithoutFiles(R.plurals.compose_send_without, state, actions)
        ComposeDialog.SendChanged -> MaybeSent(R.string.compose_changed_title, R.string.compose_changed_text, actions)
        ComposeDialog.SendAgain -> MaybeSent(R.string.compose_again_title, R.string.compose_again_text, actions)
        ComposeDialog.ScheduleChanged -> MaybeSent(R.string.compose_schedule_changed_title, R.string.compose_schedule_changed_text, actions, R.string.compose_schedule)
        ComposeDialog.ScheduleExists -> AlertDialog(
            onDismissRequest = actions::dismissDialog,
            title = { Text(stringResource(R.string.compose_schedule_exists_title)) },
            text = { Text(stringResource(R.string.compose_schedule_exists_text)) },
            confirmButton = { TextButton(onClick = actions::seeScheduled) { Text(stringResource(R.string.compose_see_scheduled)) } },
            dismissButton = {
                Row {
                    TextButton(onClick = actions::sendAnyway) { Text(stringResource(R.string.compose_schedule_too)) }
                    TextButton(onClick = actions::dismissDialog) { Text(stringResource(R.string.compose_back_to_message)) }
                }
            },
        )
        ComposeDialog.SaveWithoutFiles -> WithoutFiles(R.plurals.compose_save_without, state, actions)
        null -> Unit
    }
}

/** An earlier try may have gone: this one goes only on the person's word. */
@Composable
private fun MaybeSent(@StringRes title: Int, @StringRes text: Int, actions: ComposeActions, @StringRes go: Int = R.string.compose_send) = AlertDialog(
    onDismissRequest = actions::dismissDialog,
    title = { Text(stringResource(title)) },
    text = { Text(stringResource(text)) },
    confirmButton = { TextButton(onClick = actions::sendAnyway) { Text(stringResource(go)) } },
    dismissButton = { TextButton(onClick = actions::dismissDialog) { Text(stringResource(R.string.compose_back_to_message)) } },
)

/** Files could not be attached: tried again, or left out on purpose. */
@Composable
private fun WithoutFiles(@PluralsRes question: Int, state: ComposeUiState, actions: ComposeActions) {
    val files = state.missing
    AlertDialog(
        onDismissRequest = actions::dismissDialog,
        title = { Text(pluralStringResource(question, files.size)) },
        text = { Text(pluralStringResource(R.plurals.compose_files_missing, files.size, files.joinToString { it.name })) },
        confirmButton = { TextButton(onClick = actions::retryFiles) { Text(stringResource(R.string.compose_retry)) } },
        dismissButton = {
            TextButton(onClick = actions::withoutFiles) { Text(stringResource(R.string.compose_go_without), color = PlimailTheme.colors.warning) }
        },
    )
}

/** iOS `EditorHeader`: the round cross, the title with the draft's state under it, the round send button. */
@Composable
private fun TopBar(state: ComposeUiState, actions: ComposeActions) {
    val colors = PlimailTheme.colors
    val title = when (state.mode) {
        ComposeMode.Reply, ComposeMode.ReplyAll -> R.string.compose_title_reply
        ComposeMode.New, ComposeMode.Forward -> R.string.compose_title_new
    }
    // Always there: closing with something written offers to keep the draft.
    EditorHeader(
        onClose = actions::cancel,
        confirmIcon = Symbols.ArrowUpward,
        confirmLabel = stringResource(R.string.compose_send),
        canConfirm = state.editable && state.hasRecipient,
        busy = state.phase != SendPhase.Editing && state.phase !is SendPhase.Unknown,
        onConfirm = actions::send,
        closeLabel = stringResource(R.string.compose_close),
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(1.dp)) {
            EditorTitle(stringResource(title))
            val status = when (state.draftStatus) {
                DraftStatus.Saving -> stringResource(R.string.compose_saving)
                is DraftStatus.Saved -> stringResource(R.string.compose_saved)
                DraftStatus.Failed -> stringResource(R.string.compose_save_failed)
                DraftStatus.Idle -> null
            }
            if (status != null) {
                Text(
                    status,
                    color = if (state.draftStatus == DraftStatus.Failed) colors.warningInk else colors.ink3,
                    style = TextStyle(fontSize = FontSize.sm),
                    maxLines = 1,
                )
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
    ComposeError.DraftEncrypted -> stringResource(R.string.compose_error_draft_encrypted)
    ComposeError.SmtpDisabled -> stringResource(R.string.compose_error_smtp_disabled)
    is ComposeError.SendFailed ->
        (error.reason?.let { stringResource(it.message) } ?: error.said)?.let { stringResource(R.string.compose_error_send_detail, it) }
            ?: stringResource(R.string.compose_error_send)
    ComposeError.SendUnknown -> stringResource(R.string.compose_error_unknown)
    ComposeError.ScheduleFailed -> stringResource(R.string.compose_error_schedule)
    ComposeError.ScheduleTooSoon -> stringResource(R.string.compose_error_schedule_soon)
    ComposeError.ScheduleTooFar -> stringResource(R.string.compose_error_schedule_far)
    ComposeError.ScheduleTooMany -> stringResource(R.string.compose_error_schedule_many)
    ComposeError.UndoTooLate -> stringResource(R.string.compose_error_undo_late)
    ComposeError.UndoFailed -> stringResource(R.string.compose_error_undo_failed)
    ComposeError.SaveFailed -> stringResource(R.string.compose_save_failed)
    ComposeError.DraftIncomplete -> stringResource(R.string.compose_error_draft_incomplete)
    ComposeError.DraftElsewhere -> stringResource(R.string.compose_error_draft_elsewhere)
    is ComposeError.FilesLost -> stringResource(R.string.compose_error_files_lost, error.names)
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
    Column {
        FromRow(state, actions)
        RecipientRow(RecipientField.To, stringResource(R.string.compose_to), state, actions)
        if (state.replyTo.isNotEmpty()) {
            Text(
                stringResource(R.string.compose_reply_to, state.replyTo.joinToString(", ")),
                modifier = Modifier.fillMaxWidth().padding(vertical = Space.s3).testTag("replyTo"),
                color = PlimailTheme.colors.ink,
                style = TextStyle(fontSize = FontSize.md),
            )
        }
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

/** iOS `EditorRow`: the label 15 sp in a 44 dp column, 48 dp high at least, a line under it. */
@Composable
private fun FieldRow(label: String, content: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit) {
    val colors = PlimailTheme.colors
    Column {
        Row(
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(label, modifier = Modifier.widthIn(min = 44.dp), color = colors.ink2, style = TextStyle(fontSize = FontSize.lg))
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
    Column {
        Box(Modifier.fillMaxWidth().padding(vertical = 16.dp)) {
            if (state.body.text.isEmpty()) Text(stringResource(R.string.compose_body_prompt), style = bodyStyle.copy(color = colors.ink3))
            BasicTextField(
                value = state.body,
                onValueChange = actions::onBody,
                enabled = state.editable,
                textStyle = bodyStyle,
                cursorBrush = SolidColor(colors.ink),
                visualTransformation = if (state.rich) RichText.transformation(colors.ink3) else VisualTransformation.None,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                modifier = Modifier.fillMaxWidth().heightIn(min = 200.dp).semantics { contentDescription = description },
            )
        }
        SignatureBlock(state, actions)
        // A reopened draft keeps only the reply headers here: its quote is in the text.
        val quote = state.quote?.takeIf { it.text.isNotBlank() }
        if (quote != null) {
            val label = stringResource(R.string.compose_quoted)
            Row(Modifier.padding(bottom = 24.dp).height(IntrinsicSize.Min).semantics(mergeDescendants = true) { contentDescription = label }) {
                Box(Modifier.width(2.dp).fillMaxHeight().background(colors.lineStrong))
                Text(
                    quote.text.trim(),
                    modifier = Modifier.padding(start = 10.dp),
                    color = colors.ink2,
                    style = TextStyle(fontSize = FontSize.base, lineHeight = 20.sp),
                )
            }
        }
    }
}

/** iOS: the signature that will go, in grey, with a cross that takes it off; once off, "Ajouter la signature". */
@Composable
private fun SignatureBlock(state: ComposeUiState, actions: ComposeActions) {
    if (state.signatureInText || state.from?.signatureHtml == null) return
    val colors = PlimailTheme.colors
    val signature = state.signature?.trim()
    if (state.signatureRemoved || signature.isNullOrEmpty()) {
        if (!state.signatureRemoved) return
        Text(
            stringResource(R.string.compose_add_signature),
            modifier = Modifier.padding(bottom = 8.dp).heightIn(min = 48.dp).clickable(enabled = state.editable, role = Role.Button, onClick = actions::toggleSignature)
                .padding(vertical = 12.dp),
            color = colors.ink, style = TextStyle(fontSize = FontSize.base),
        )
        return
    }
    Row(Modifier.padding(bottom = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(
            signature,
            modifier = Modifier.weight(1f).semantics { contentDescription = signature },
            color = colors.ink2, style = TextStyle(fontSize = FontSize.base, lineHeight = 20.sp),
        )
        val remove = stringResource(R.string.compose_remove_signature)
        Box(
            Modifier.size(48.dp).clickable(enabled = state.editable, role = Role.Button, onClick = actions::toggleSignature)
                .semantics { contentDescription = remove },
            contentAlignment = Alignment.Center,
        ) { Icon(ComposeIcons.Close, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(14.dp)) }
    }
}

// ---- Attachments ------------------------------------------------------------------------------------------

/** iOS: the files as capsules in a line that scrolls sideways, under the subject; a spinner while one uploads. */
@Composable
private fun Attachments(state: ComposeUiState, actions: ComposeActions) {
    if (state.chips.isEmpty()) return
    val colors = PlimailTheme.colors
    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        state.chips.forEach { a ->
            val remove = stringResource(R.string.compose_remove, a.name)
            val upload = a as? ComposeAttachment.Upload
            Row(
                Modifier.height(32.dp).clip(RoundedCornerShape(16.dp)).background(colors.selected).padding(start = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Icon(ComposeIcons.File, contentDescription = null, tint = colors.ink, modifier = Modifier.size(15.dp))
                Text(a.name, color = colors.ink, style = TextStyle(fontSize = FontSize.md), maxLines = 1, overflow = TextOverflow.MiddleEllipsis, modifier = Modifier.widthIn(max = 200.dp))
                val size = when {
                    upload?.failed == true -> stringResource(R.string.compose_file_missing)
                    upload?.uploading == true && upload.progress != null ->
                        stringResource(R.string.compose_uploading, a.size?.let(::formatSize).orEmpty(), (upload.progress * 100).toInt())
                    else -> a.size?.let(::formatSize).orEmpty()
                }
                if (size.isNotEmpty()) Text(size, color = if (upload?.failed == true) colors.warningInk else colors.ink2, style = TextStyle(fontSize = FontSize.sm), maxLines = 1)
                if (upload?.uploading == true) {
                    val p = upload.progress
                    if (p != null) {
                        CircularProgressIndicator(progress = { p }, modifier = Modifier.size(14.dp), strokeWidth = 2.dp, color = colors.ink, trackColor = colors.lineStrong)
                    } else {
                        CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp, color = colors.ink)
                    }
                }
                // A 32 dp slot in the 32 dp capsule, with a 48 dp touch target centred on it.
                Box(Modifier.size(32.dp), contentAlignment = Alignment.Center) {
                    Box(
                        Modifier.requiredSize(Size.touch).clickable(enabled = state.editable, role = Role.Button) { actions.removeAttachment(a.key) }
                            .semantics { contentDescription = remove },
                        contentAlignment = Alignment.Center,
                    ) { Icon(ComposeIcons.Close, contentDescription = null, tint = colors.ink, modifier = Modifier.size(12.dp)) }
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

/** iOS toolbar: file, photo, the assistant to their right, then the options at the far end. */
@Composable
private fun BottomBar(state: ComposeUiState, actions: ComposeActions) {
    val colors = PlimailTheme.colors
    Column(modifier = Modifier.fillMaxWidth().background(colors.surface)) {
        HorizontalDivider(color = colors.line)
        when (val phase = state.phase) {
            is SendPhase.Held -> HeldBar(stringResource(R.string.compose_held, phase.secondsLeft), actions::undo)
            is SendPhase.Scheduled -> HeldBar(stringResource(R.string.compose_scheduled, scheduleLabel(phase.at, h24 = uses24Hour())), null)
            SendPhase.Delivering -> when (state.waiting) {
                0 -> HeldBar(stringResource(R.string.compose_sending), null)
                1 -> HeldBar(stringResource(R.string.compose_waiting), null)
                // After a minute: the send goes on without this screen, which may be closed.
                else -> HeldBar(stringResource(R.string.compose_waiting_long), actions::cancel, stringResource(R.string.compose_leave))
            }
            SendPhase.Sending, SendPhase.Sent -> HeldBar(stringResource(R.string.compose_sending), null)
            else -> Row(
                modifier = Modifier.fillMaxWidth().navigationBarsPadding().padding(start = 10.dp, end = 10.dp, top = 8.dp, bottom = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                val enabled = state.editable
                ToolButton(ComposeIcons.Attach, stringResource(R.string.compose_attach), actions::attachFiles, enabled)
                ToolButton(ComposeIcons.Photo, stringResource(R.string.compose_photo), actions::attachPhotos, enabled)
                if (state.aiReady) ToolButton(ComposeIcons.Assistant, stringResource(R.string.compose_ai), actions::openAi, enabled)
                Spacer(Modifier.weight(1f))
                OptionsButton(state, actions)
            }
        }
    }
}

@Composable
private fun HeldBar(text: String, onUndo: (() -> Unit)?, action: String = stringResource(R.string.compose_undo)) {
    val colors = PlimailTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth().navigationBarsPadding().heightIn(min = 60.dp).padding(horizontal = Space.s8)
            .semantics { liveRegion = LiveRegionMode.Polite },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(text, modifier = Modifier.weight(1f), color = colors.ink, style = TextStyle(fontSize = FontSize.lg))
        if (onUndo != null) {
            TextButton(onClick = onUndo, modifier = Modifier.heightIn(min = Size.touch)) {
                Text(action, color = colors.info, style = TextStyle(fontSize = FontSize.input, fontWeight = FontWeight.SemiBold))
            }
        }
    }
}

/** An icon of the toolbar: 22 dp, `inkSoft`, in a 48 dp target. */
@Composable
private fun ToolButton(icon: ImageVector, label: String, onClick: () -> Unit, enabled: Boolean = true) {
    val colors = PlimailTheme.colors
    Box(
        modifier = Modifier.size(Size.touch).clickable(enabled = enabled, role = Role.Button, onClick = onClick).semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) { Icon(icon, contentDescription = null, tint = if (enabled) colors.inkSoft else colors.ink3, modifier = Modifier.size(22.dp)) }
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
                trailingIcon = { if (state.highPriority) Icon(Symbols.Check, contentDescription = null, tint = colors.ink) },
                onClick = {
                    open = false
                    actions.toggleHighPriority()
                },
            )
            DropdownMenuItem(
                text = { Text(stringResource(R.string.compose_read_receipt)) },
                trailingIcon = { if (state.readReceipt) Icon(Symbols.Check, contentDescription = null, tint = colors.ink) },
                onClick = {
                    open = false
                    actions.toggleReadReceipt()
                },
            )
            DropdownMenuItem(
                text = { Text(stringResource(R.string.compose_send_later)) },
                enabled = state.hasRecipient,
                onClick = {
                    open = false
                    actions.openSchedule()
                },
            )
            DropdownMenuItem(
                text = { Text(stringResource(R.string.compose_templates)) },
                leadingIcon = { Icon(Symbols.Notes, contentDescription = null, tint = colors.ink) },
                onClick = {
                    open = false
                    templates = true
                },
            )
            // Not on iOS, kept from the Android composer: the bold/italic/list bar, sent as HTML.
            DropdownMenuItem(
                text = { Text(stringResource(R.string.compose_formatting)) },
                trailingIcon = { if (state.rich) Icon(Symbols.Check, contentDescription = null, tint = colors.ink) },
                onClick = {
                    open = false
                    actions.toggleRich()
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
 * iOS `AIDraftSheet`: Corriger, Reformuler, Raccourcir the text being written, the answer under them, then
 * "Remplacer mon texte" (which puts it in place of the text) and "Copier". Drawn over the composer, as a sheet.
 */
@Composable
private fun AiSheet(ai: AiDraftState, state: ComposeUiState, actions: ComposeActions) {
    val colors = PlimailTheme.colors
    val close = stringResource(R.string.compose_ai_close)
    val clipboard = LocalClipboardManager.current
    val empty = state.body.text.isBlank()
    Box(modifier = Modifier.fillMaxSize()) {
        Box(
            modifier = Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.45f))
                .clickable(onClickLabel = close, onClick = actions::closeAi),
        )
        Surface(
            modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth().heightIn(max = 620.dp),
            color = colors.canvas,
            shape = RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp),
        ) {
            Column(modifier = Modifier.navigationBarsPadding()) {
                Box(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(horizontal = 8.dp)) {
                    Text(
                        stringResource(R.string.compose_ai_title),
                        modifier = Modifier.align(Alignment.Center).semantics { heading() },
                        color = colors.ink, style = TextStyle(fontSize = FontSize.navTitle, fontWeight = FontWeight.SemiBold),
                    )
                    Text(
                        stringResource(R.string.compose_ai_ok),
                        modifier = Modifier.align(Alignment.CenterEnd).heightIn(min = 48.dp).clip(RoundedCornerShape(8.dp))
                            .clickable(role = Role.Button, onClick = actions::closeAi).padding(horizontal = 8.dp, vertical = 11.dp),
                        color = colors.info, style = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold),
                    )
                }
                Column(
                    Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, bottom = 16.dp),
                    verticalArrangement = Arrangement.spacedBy(20.dp),
                ) {
                    if (empty) AiCard { Text(stringResource(R.string.compose_ai_empty), color = colors.ink, style = TextStyle(fontSize = 17.sp), modifier = Modifier.padding(16.dp)) }
                    AiCard {
                        val enabled = !ai.running && !empty
                        AiRow(Symbols.CheckCircle, stringResource(R.string.compose_ai_fix), enabled) { actions.runAi(DraftAction.Fix) }
                        HorizontalDivider(Modifier.padding(start = 54.dp), color = colors.line)
                        AiRow(Symbols.Sync, stringResource(R.string.compose_ai_improve), enabled) { actions.runAi(DraftAction.Improve) }
                        HorizontalDivider(Modifier.padding(start = 54.dp), color = colors.line)
                        AiRow(Symbols.CloseFullscreen, stringResource(R.string.compose_ai_shorten), enabled) { actions.runAi(DraftAction.Shorten) }
                    }
                    if (ai.action != null) {
                        AiCard {
                            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                if (ai.running && ai.text.isEmpty()) CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp, color = colors.ink2)
                                if (ai.text.isNotEmpty()) {
                                    SelectionContainer { Text(ai.text, color = colors.ink, style = TextStyle(fontSize = 17.sp, lineHeight = 24.sp)) }
                                }
                                ai.failure?.let { failure ->
                                    val text = stringResource(
                                        when (failure) {
                                            AiFailure.NotConfigured -> R.string.compose_ai_not_configured
                                            AiFailure.Quota -> R.string.compose_ai_quota
                                            AiFailure.Unreachable -> R.string.compose_ai_unreachable
                                            AiFailure.Failed -> R.string.compose_ai_failed
                                        },
                                    )
                                    Text(text, color = colors.warningInk, style = TextStyle(fontSize = 17.sp), modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
                                }
                            }
                        }
                        val answer = ai.answer
                        if (answer != null) {
                            AiCard {
                                AiRow(Symbols.Undo, stringResource(R.string.compose_ai_replace), true, tint = colors.info, onClick = actions::applyAi)
                                HorizontalDivider(Modifier.padding(start = 54.dp), color = colors.line)
                                AiRow(Symbols.ContentCopy, stringResource(R.string.compose_ai_copy), true, tint = colors.info) {
                                    clipboard.setText(AnnotatedString(answer))
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun AiCard(content: @Composable () -> Unit) {
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(PlimailTheme.colors.surfaceRaised)) { content() }
}

@Composable
private fun AiRow(icon: ImageVector, label: String, enabled: Boolean, tint: Color = PlimailTheme.colors.ink, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 16.dp).alpha(if (enabled) 1f else 0.4f),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(22.dp))
        Text(label, color = tint, style = TextStyle(fontSize = 17.sp))
    }
}
