package io.selfhostr.plimail.feature.mailread

import io.selfhostr.plimail.core.designsystem.SecondaryButton
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.core.ui.uses24Hour
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.network.isEncryptedSnippet
import io.selfhostr.plimail.core.designsystem.LabelChips
import io.selfhostr.plimail.core.designsystem.LabelPickerSheet
import io.selfhostr.plimail.core.designsystem.LocalAssistantAvailable
import io.selfhostr.plimail.core.designsystem.PlimailIcons
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.PrimaryButton
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.holdsToastAbove
import io.selfhostr.plimail.core.ui.ToastCard
import io.selfhostr.plimail.feature.assistant.MailAssistantSheet
import io.selfhostr.plimail.feature.maillist.LocalFavicons
import io.selfhostr.plimail.feature.maillist.SenderAvatar
import io.selfhostr.plimail.feature.maillist.data.FaviconSource
import io.selfhostr.plimail.feature.maillist.data.faviconDomain

/** What the reader can do; the ViewModel in the app, no-ops in screenshot tests. */
interface ReadActions {
    fun back() {}
    fun retry() {}

    /** Shows another mail of the conversation. */
    fun select(id: String) {}
    fun retryBody(id: String) {}
    fun showImages(id: String) {}
    fun openAttachment(id: String, attachment: Attachment) {}
    fun shareAttachment(id: String, attachment: Attachment) {}
    fun archive() {}
    fun delete() {}
    fun openMove() {}
    fun closeMove() {}
    fun moveTo(path: String) {}
    fun moveToAccount(accountId: String, path: String) {}
    fun compose(mode: ComposeMode) {}

    /** The assistant wrote a reply: the composer opens on it. */
    fun replyWith(text: String) {}
    fun toggleFlag() {}
    fun markUnread() {}
    fun markSpam() {}
    fun markHam() {}
    fun openLabels() {}
    fun closeLabels() {}
    fun applyLabels(add: List<String>, remove: List<String>) {}
    fun askUnsubscribe() {}
    fun confirmUnsubscribe() {}
    fun dismissUnsubscribe() {}
    fun notPromotion() {}
    fun undoNotPromotion() {}
    fun confirmLink() {}
    fun dismissLink() {}
    fun dismissNotice() {}
}

/** Draws a message body. The app's is a locked-down WebView ([MessageBodyView]); tests draw the text. */
typealias BodyRenderer = @Composable (messageId: String, body: ReaderBody) -> Unit

/** The text of a body, for screenshot tests (Robolectric draws no WebView). */
val PlainBodyRenderer: BodyRenderer = { _, body ->
    Text(
        body.text.orEmpty(),
        style = TextStyle(fontSize = FontSize.input, lineHeight = 24.8.sp),
        color = PlimailTheme.colors.inkBody,
    )
}

/**
 * The reader (iOS `ReadView`): no app bar, a 52 dp top line (back, the sender's avatar, name and "À mailbox · time",
 * the assistant), then De / À / Cc with their addresses, the subject, the conversation, the labels, the attachments,
 * the images banner and the body; the action bar at the bottom (archive, delete, move, reply, more).
 */
@Composable
fun ReadScreen(
    state: ReadUiState,
    actions: ReadActions,
    renderBody: BodyRenderer = PlainBodyRenderer,
    favicons: FaviconSource? = null,
    /** The card of the invitation the mail carries (by message id), above its body; none by default. */
    invitationCard: @Composable (String) -> Unit = {},
) {
    val colors = PlimailTheme.colors
    val snackbar = remember { SnackbarHostState() }
    var assistantOpen by rememberSaveable { mutableStateOf(false) }
    val noticeText = state.notice?.let { stringResource(it.text()) }
    LaunchedEffect(state.notice) {
        if (noticeText != null) {
            snackbar.showSnackbar(noticeText)
            actions.dismissNotice()
        }
    }
    val message = state.message
    val shown = state.shown
    val assistant = LocalAssistantAvailable.current
    Scaffold(
        containerColor = colors.canvas,
        // The reader's notices take the app's toast look, and a swipe down sends them away too.
        snackbarHost = {
            SnackbarHost(snackbar) { data -> ToastCard(data.visuals.message, onDismiss = data::dismiss, Modifier.padding(bottom = 16.dp)) }
        },
        topBar = {
            CompositionLocalProvider(LocalFavicons provides favicons) {
                Header(shown, actions, onAssistant = if (assistant && shown != null) ({ assistantOpen = true }) else null)
            }
        },
        bottomBar = {
            if (message != null) {
                // The app's toast (« Annuler » after a flag) shows above the bar.
                Box(Modifier.holdsToastAbove()) {
                    ActionBar(message, enabled = !state.busy, assistant = assistant, actions, onAssistant = { assistantOpen = true })
                }
            }
        },
    ) { padding ->
        Box(modifier = Modifier.fillMaxSize().padding(padding)) {
            when {
                state.loading -> Loading(Modifier.align(Alignment.Center))
                state.error != null || message == null || shown == null -> ErrorPane(state.error ?: ReadError.Unknown, actions::retry)
                else -> Column(
                    modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState())
                        .padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 24.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    Participants(shown)
                    // Said in one plain line, not as an alarm: nothing more than the server could not confirm it.
                    if ((state.bodies[shown.id] as? BodyState.Ready)?.body?.senderWarning == true) {
                        Text(
                            stringResource(R.string.read_sender_unconfirmed),
                            style = TextStyle(fontSize = FontSize.md, lineHeight = 18.sp), color = colors.ink2,
                        )
                    }
                    Text(
                        shown.subject?.takeIf { it.isNotBlank() } ?: message.subject?.takeIf { it.isNotBlank() } ?: stringResource(R.string.read_no_subject),
                        modifier = Modifier.semantics { heading() },
                        style = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.SemiBold, lineHeight = 27.sp),
                        color = colors.ink,
                    )
                    PromotionBanner(shown, state, actions)
                    // Its place is kept while the other mails are on their way: the body under it does not move.
                    val conversation = if (state.threadLoading) maxOf(state.thread.size, state.threadCount) else state.thread.size
                    if (conversation > 1) ThreadStrip(state.thread, conversation, shown.id, actions::select)
                    LabelChips(state.messageLabels)
                    invitationCard(shown.id)
                    MessageContent(shown, state, actions, renderBody)
                }
            }
        }
    }

    if (assistantOpen && shown != null) {
        MailAssistantSheet(
            messageId = shown.id,
            onReply = { assistantOpen = false; actions.replyWith(it) },
            onDismiss = { assistantOpen = false },
        )
    }
    state.move?.let { MoveSheetView(it, actions) }
    if (state.labelSheet && message != null) {
        LabelPickerSheet(state.labels, listOf(message.labelIds), onApply = actions::applyLabels, onDismiss = actions::closeLabels)
    }
    if (state.confirmUnsubscribe) {
        AlertDialog(
            onDismissRequest = actions::dismissUnsubscribe,
            title = { Text(stringResource(R.string.read_unsubscribe_title)) },
            text = { Text(stringResource(R.string.read_unsubscribe_text)) },
            confirmButton = { TextButton(onClick = actions::confirmUnsubscribe) { Text(stringResource(R.string.read_action_unsubscribe)) } },
            dismissButton = { TextButton(onClick = actions::dismissUnsubscribe) { Text(stringResource(R.string.read_cancel)) } },
        )
    }
    state.pendingLink?.let { url ->
        AlertDialog(
            onDismissRequest = actions::dismissLink,
            title = { Text(stringResource(R.string.read_link_title)) },
            text = { Text(stringResource(R.string.read_link_text, url)) },
            confirmButton = { TextButton(onClick = actions::confirmLink) { Text(stringResource(R.string.read_link_open)) } },
            dismissButton = { TextButton(onClick = actions::dismissLink) { Text(stringResource(R.string.read_cancel)) } },
        )
    }
}

private fun ReadNotice.text() = when (this) {
    ReadNotice.ActionFailed -> R.string.read_notice_failed
    ReadNotice.DownloadFailed -> R.string.read_notice_download_failed
    ReadNotice.NotKept -> R.string.read_notice_not_kept
    ReadNotice.NoApp -> R.string.read_notice_no_app
    ReadNotice.Offline -> R.string.read_notice_offline
    ReadNotice.Unsubscribed -> R.string.read_notice_unsubscribed
    ReadNotice.UnsubscribeMail -> R.string.read_notice_unsubscribe_mail
    ReadNotice.UnsubscribeNone -> R.string.read_notice_unsubscribe_none
    ReadNotice.LabelsFailed -> R.string.read_notice_labels_failed
    ReadNotice.PromoFailed -> R.string.read_promo_failed
    ReadNotice.Saved -> R.string.read_notice_saved
    ReadNotice.SaveFailed -> R.string.read_notice_save_failed
}

/** Why the mail is in Promotions, and the way out; then where it went, with « Annuler ». */
@Composable
private fun PromotionBanner(message: ReaderMessage, state: ReadUiState, actions: ReadActions) {
    val colors = PlimailTheme.colors
    val correction = state.correction?.takeIf { it.shownId == message.id }
    if (correction == null && state.promotions?.filedHere(message.accountId, message.folder) != true) return
    Column(
        Modifier.fillMaxWidth().background(colors.surface2, RoundedCornerShape(12.dp)).padding(horizontal = 14.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Icon(Symbols.Campaign, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(18.dp))
            Text(
                stringResource(
                    when {
                        correction == null -> R.string.read_promo_filed
                        correction.stays -> R.string.read_promo_back
                        else -> R.string.read_promo_back_plain
                    },
                ),
                style = TextStyle(fontSize = 14.sp, lineHeight = 19.sp), color = colors.ink,
            )
        }
        if (correction == null) {
            SecondaryButton(stringResource(R.string.read_promo_not), actions::notPromotion)
        } else if (correction.id != null) {
            SecondaryButton(stringResource(R.string.read_promo_undo), actions::undoNotPromotion, enabled = !correction.busy)
        }
    }
}

private fun ReadError.text() = when (this) {
    ReadError.NotFound -> R.string.read_error_not_found
    ReadError.Network -> R.string.read_error_network
    ReadError.ServerBusy -> R.string.read_error_busy
    ReadError.Unknown -> R.string.read_error_unknown
}

/** The top line, 52 dp: back, the sender's avatar, name and "À mailbox · time", and the assistant's sparkles. */
@Composable
private fun Header(message: ReaderMessage?, actions: ReadActions, onAssistant: (() -> Unit)?) {
    val colors = PlimailTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth().background(colors.canvas).statusBarsPadding().heightIn(min = 52.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val back = stringResource(R.string.read_back)
        Box(
            Modifier.padding(start = 2.dp).size(48.dp).clickable(role = Role.Button, onClick = actions::back)
                .semantics { contentDescription = back },
            contentAlignment = Alignment.Center,
        ) { Icon(ReadIcons.Back, contentDescription = null, tint = colors.ink, modifier = Modifier.size(22.dp)) }
        if (message != null) {
            Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Avatar(message)
                Column(Modifier.weight(1f)) {
                    Text(
                        message.senderLabel.ifEmpty { stringResource(R.string.read_unknown_sender) },
                        style = TextStyle(fontSize = FontSize.lg, fontWeight = FontWeight.SemiBold),
                        color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    )
                    val line = recipientsLine(message)
                    if (line.isNotEmpty()) {
                        Text(line, style = TextStyle(fontSize = FontSize.md), color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
            Spacer(Modifier.width(8.dp))
        } else {
            Spacer(Modifier.weight(1f))
        }
        if (onAssistant != null) {
            val label = stringResource(R.string.read_action_assistant)
            Box(
                Modifier.padding(end = 6.dp).size(48.dp).clickable(role = Role.Button, onClick = onAssistant)
                    .semantics { contentDescription = label },
                contentAlignment = Alignment.Center,
            ) { Icon(PlimailIcons.Sparkles, contentDescription = null, tint = colors.ink, modifier = Modifier.size(24.dp)) }
        }
    }
}

/** The sender's icon (the domain's favicon, as in the list and on iOS), else the initial on the selected grey. */
@Composable
private fun Avatar(message: ReaderMessage) {
    val initial = message.senderLabel.trim().firstOrNull { it.isLetterOrDigit() }?.uppercaseChar()?.toString() ?: "?"
    // No decoration beside a mail's sender: it shows in the Messagerie only.
    SenderAvatar(
        initial = initial,
        background = PlimailTheme.colors.selected,
        domain = faviconDomain(message.fromEmail),
        chosen = false,
    )
}

/** "À Perso · aujourd'hui 10:42": never "moi", the mailbox that received the mail says more. */
@Composable
private fun recipientsLine(message: ReaderMessage): String {
    val names = recipientNames(message)
    val to = if (names.isEmpty()) null else stringResource(R.string.read_to_one, names.joinToString(", "))
    val date = message.date?.let { readDate(it) }
    return listOfNotNull(to, date).joinToString(" · ")
}

@Composable
private fun readDate(instant: java.time.Instant): String {
    val w = readWhen(instant, LocalReadClock.current, uses24Hour())
    return when (w.day) {
        Day.Today -> stringResource(R.string.read_today, w.time)
        Day.Yesterday -> stringResource(R.string.read_yesterday, w.time)
        Day.Other -> stringResource(R.string.read_on_day, w.date, w.time)
    }
}

/**
 * Always shown: the name alone cannot tell two people apart, nor stop a display name from passing for someone
 * else's, so the sender, the recipients and the copies each carry their address.
 */
@Composable
private fun Participants(message: ReaderMessage) {
    val email = message.fromEmail.orEmpty()
    val hasAddress = email.isNotEmpty() && !email.equals(message.senderLabel, ignoreCase = true)
    val elsewhere = message.replyElsewhere
    if (!hasAddress && elsewhere.isEmpty() && message.to.isEmpty() && message.cc.isEmpty()) return
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (hasAddress) ParticipantLine(stringResource(R.string.read_header_from), listOf(Address(message.fromName.orEmpty(), email)))
        if (elsewhere.isNotEmpty()) {
            Text(
                stringResource(R.string.read_reply_to, elsewhere.joinToString(", ")),
                modifier = Modifier.fillMaxWidth().testTag("replyTo"),
                style = TextStyle(fontSize = FontSize.md, lineHeight = 18.sp),
                color = PlimailTheme.colors.ink2,
            )
        }
        if (message.to.isNotEmpty()) ParticipantLine(stringResource(R.string.read_header_to), message.to)
        if (message.cc.isNotEmpty()) ParticipantLine(stringResource(R.string.read_header_cc), message.cc)
    }
}

/** "À  Anna Rey <anna@example.ch>, bob@x.ch": the name, then its address in the quieter colour. */
@Composable
private fun ParticipantLine(label: String, people: List<Address>) {
    val colors = PlimailTheme.colors
    val text = buildAnnotatedString {
        withStyle(SpanStyle(color = colors.ink2)) { append("$label  ") }
        people.forEachIndexed { index, person ->
            if (index > 0) withStyle(SpanStyle(color = colors.ink2)) { append(", ") }
            val name = person.name.trim()
            if (name.isEmpty()) {
                withStyle(SpanStyle(color = colors.inkBody)) { append(person.email) }
            } else {
                withStyle(SpanStyle(color = colors.inkBody)) { append("$name ") }
                withStyle(SpanStyle(color = colors.ink2)) { append("<${person.email}>") }
            }
        }
    }
    SelectionContainer {
        Text(text, modifier = Modifier.fillMaxWidth(), style = TextStyle(fontSize = FontSize.md, lineHeight = 18.sp))
    }
}

@Composable
private fun Loading(modifier: Modifier) {
    val label = stringResource(R.string.read_loading)
    CircularProgressIndicator(modifier = modifier.size(28.dp).semantics { contentDescription = label }, strokeWidth = 2.dp, color = PlimailTheme.colors.ink2)
}

@Composable
private fun ErrorPane(error: ReadError, onRetry: () -> Unit) {
    Column(
        modifier = Modifier.fillMaxSize().padding(Space.s12),
        verticalArrangement = Arrangement.spacedBy(Space.s8, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(stringResource(error.text()), color = PlimailTheme.colors.inkSoft, style = TextStyle(fontSize = FontSize.lg, lineHeight = 22.sp))
        if (error != ReadError.NotFound) {
            PrimaryButton(stringResource(R.string.read_retry), onClick = onRetry, modifier = Modifier.widthIn(max = 320.dp))
        }
    }
}

/** The attachments, the images banner and the body of the mail on screen. */
@Composable
private fun MessageContent(message: ReaderMessage, state: ReadUiState, actions: ReadActions, renderBody: BodyRenderer) {
    val colors = PlimailTheme.colors
    when (val body = state.bodies[message.id]) {
        null, BodyState.Loading -> Box(Modifier.fillMaxWidth().heightIn(min = 120.dp), contentAlignment = Alignment.Center) { Loading(Modifier) }
        is BodyState.Failed -> Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            val reason = body.error.takeIf { it == ReadError.Network || it == ReadError.ServerBusy }?.text() ?: R.string.read_body_failed
            Text(stringResource(reason), color = colors.warningInk, style = TextStyle(fontSize = FontSize.base))
            Text(
                stringResource(R.string.read_retry),
                modifier = Modifier.heightIn(min = 48.dp).clickable(role = Role.Button) { actions.retryBody(message.id) }.padding(vertical = 12.dp),
                color = colors.info, style = TextStyle(fontSize = FontSize.lg, fontWeight = FontWeight.Medium),
            )
        }
        is BodyState.Ready -> {
            if (body.body.encrypted) {
                // The phone holds no key: the armor is never shown, a draft is not opened for editing.
                Text(
                    stringResource(if (message.isDraft) R.string.read_draft_encrypted else R.string.read_encrypted),
                    color = colors.ink2, style = TextStyle(fontSize = FontSize.base),
                )
                return
            }
            if (body.body.attachments.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    body.body.attachments.forEach { attachment ->
                        val key = AttachmentKey(message.id, attachment.part)
                        AttachmentRow(
                            attachment, state.downloads[key], state.thumbnails[key],
                            onShare = { actions.shareAttachment(message.id, attachment) },
                            onOpen = { actions.openAttachment(message.id, attachment) },
                        )
                    }
                }
            }
            if (body.body.imagesHidden) ImagesBanner(blockedBySettings = body.body.imagesRefused, onShow = { actions.showImages(message.id) })
            if (body.body.html.isNullOrBlank() && body.body.text.isNullOrBlank()) {
                Text(stringResource(R.string.read_empty_body), color = colors.ink2, style = TextStyle(fontSize = FontSize.base))
            } else {
                renderBody(message.id, body.body)
            }
        }
    }
}

@Composable
private fun ImagesBanner(blockedBySettings: Boolean, onShow: () -> Unit) {
    val colors = PlimailTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(colors.surface2).padding(horizontal = 12.dp, vertical = 2.dp)
            .heightIn(min = 48.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Icon(ReadIcons.Image, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(18.dp))
        Text(
            stringResource(if (blockedBySettings) R.string.read_images_blocked else R.string.read_images_hidden),
            modifier = Modifier.weight(1f), color = colors.inkBody, style = TextStyle(fontSize = FontSize.md),
        )
        if (!blockedBySettings) {
            Box(
                modifier = Modifier.heightIn(min = 48.dp).clickable(role = Role.Button, onClick = onShow),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    stringResource(R.string.read_images_show),
                    modifier = Modifier.clip(RoundedCornerShape(8.dp)).background(colors.lineStrong).heightIn(min = 32.dp)
                        .padding(horizontal = 10.dp, vertical = 7.dp),
                    color = colors.ink, style = TextStyle(fontSize = FontSize.md, fontWeight = FontWeight.Medium),
                )
            }
        }
    }
}

/** iOS `AttachmentRow`: a 52 dp card (badge, name, size) that opens the file, and the share button beside it. */
@Composable
private fun AttachmentRow(attachment: Attachment, download: DownloadState?, thumbnail: ImageBitmap?, onShare: () -> Unit, onOpen: () -> Unit) {
    val colors = PlimailTheme.colors
    val running = download is DownloadState.Running
    val name = attachment.filename.ifEmpty { stringResource(R.string.read_attachment_unnamed) }
    val (value, unit) = sizeParts(attachment.size)
    val size = stringResource(
        when (unit) {
            SizeUnit.Bytes -> R.string.read_size_bytes
            SizeUnit.Kilo -> R.string.read_size_kilo
            SizeUnit.Mega -> R.string.read_size_mega
        },
        value,
    )
    val description = stringResource(R.string.read_attachment_label, name, size)
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(
            modifier = Modifier.weight(1f).height(52.dp).clip(RoundedCornerShape(12.dp)).background(colors.surface2)
                .border(1.dp, colors.line, RoundedCornerShape(12.dp))
                .clickable(enabled = !running, role = Role.Button, onClickLabel = stringResource(R.string.read_attachment_open_hint), onClick = onOpen)
                .semantics { contentDescription = description }
                .padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            val pdf = attachment.type == "application/pdf" || attachment.badge == "PDF"
            Box(
                modifier = Modifier.width(28.dp).height(32.dp).clip(RoundedCornerShape(4.dp))
                    .background(if (pdf) colors.warning.copy(alpha = 0.12f) else colors.lineStrong),
                contentAlignment = Alignment.Center,
            ) {
                if (thumbnail != null) {
                    Image(thumbnail, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                } else {
                    Text(
                        attachment.badge,
                        color = if (pdf) colors.warningInk else colors.ink2,
                        style = TextStyle(fontSize = 9.sp, fontWeight = FontWeight.SemiBold),
                        maxLines = 1,
                    )
                }
            }
            Column(Modifier.weight(1f)) {
                Text(name, color = colors.ink, style = TextStyle(fontSize = FontSize.md), maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
                Text(
                    if (download == DownloadState.Failed) stringResource(R.string.read_attachment_retry) else size,
                    color = if (download == DownloadState.Failed) colors.warningInk else colors.ink2,
                    style = TextStyle(fontSize = FontSize.sm), maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
            }
            if (download is DownloadState.Running) {
                val progress = download.progress
                if (progress != null) {
                    CircularProgressIndicator(progress = { progress }, modifier = Modifier.size(18.dp), strokeWidth = 2.dp, color = colors.ink2, trackColor = colors.line)
                } else {
                    CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp, color = colors.ink2)
                }
            }
        }
        val share = stringResource(R.string.read_attachment_share, name)
        Box(
            Modifier.size(48.dp).clickable(enabled = !running, role = Role.Button, onClick = onShare).semantics { contentDescription = share },
            contentAlignment = Alignment.Center,
        ) { Icon(ReadIcons.Share, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(22.dp)) }
    }
}

/**
 * iOS `ThreadStrip`: the mails of the conversation, four at first, the one on screen tinted. [count] is above their number
 * while some are on their way.
 */
@Composable
private fun ThreadStrip(messages: List<ReaderMessage>, count: Int, selected: String, onSelect: (String) -> Unit) {
    val colors = PlimailTheme.colors
    var expanded by rememberSaveable { mutableStateOf(false) }
    val shown = if (expanded) messages else messages.take(THREAD_FOLDED)
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(colors.surface2)) {
        Text(
            stringResource(R.string.read_thread_title, count),
            modifier = Modifier.padding(start = 12.dp, end = 12.dp, top = 10.dp, bottom = 4.dp).semantics { heading() },
            style = TextStyle(fontSize = FontSize.md, fontWeight = FontWeight.SemiBold), color = colors.ink2,
        )
        shown.forEach { message ->
            val chosen = message.id == selected
            Row(
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)
                    .background(if (chosen) colors.selected.copy(alpha = 0.5f) else androidx.compose.ui.graphics.Color.Transparent)
                    .clickable(role = Role.Button) { onSelect(message.id) }
                    .semantics { this.selected = chosen }
                    .padding(horizontal = 12.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Box(
                    Modifier.padding(top = 6.dp).size(8.dp).clip(CircleShape)
                        .background(if (message.isRead) androidx.compose.ui.graphics.Color.Transparent else colors.info),
                )
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(
                            message.senderLabel.ifEmpty { stringResource(R.string.read_unknown_sender) },
                            modifier = Modifier.weight(1f),
                            style = TextStyle(fontSize = FontSize.base, fontWeight = if (message.isRead) FontWeight.Normal else FontWeight.SemiBold),
                            color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis,
                        )
                        message.date?.let { Text(listDate(it), style = TextStyle(fontSize = FontSize.sm), color = colors.ink2, maxLines = 1) }
                    }
                    val snippet = when {
                        message.isDraft && message.snippet.isEncryptedSnippet() -> stringResource(R.string.read_encrypted)
                        message.isDraft -> stringResource(R.string.read_draft)
                        message.snippet.isEncryptedSnippet() -> stringResource(R.string.read_encrypted)
                        else -> message.snippet.orEmpty()
                    }
                    if (snippet.isNotEmpty()) {
                        Text(
                            snippet, style = TextStyle(fontSize = FontSize.md),
                            color = if (message.isDraft) colors.warningInk else colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }
        // One still to come takes the room of its row: a name over a line of text.
        repeat(minOf(count, THREAD_FOLDED) - shown.size) {
            Column(Modifier.heightIn(min = 48.dp).padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text("", style = TextStyle(fontSize = FontSize.base), maxLines = 1)
                Text("", style = TextStyle(fontSize = FontSize.md), maxLines = 1)
            }
        }
        if (!expanded && count > THREAD_FOLDED) {
            Text(
                stringResource(R.string.read_thread_show_all, count),
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Button) { expanded = true }
                    .padding(horizontal = 12.dp, vertical = 13.dp),
                style = TextStyle(fontSize = FontSize.md, fontWeight = FontWeight.Medium), color = colors.info,
            )
        }
    }
}

private const val THREAD_FOLDED = 4

/** The date of a list row: the time today, else the day. */
@Composable
private fun listDate(instant: java.time.Instant): String {
    val w = whenOf(instant, LocalReadClock.current, uses24Hour())
    return if (w.day == Day.Today) w.time else w.date
}

/** iOS action bar: five icons, their titles as accessibility labels; « Répondre » and « Plus » open a menu. */
@Composable
private fun ActionBar(message: ReaderMessage, enabled: Boolean, assistant: Boolean, actions: ReadActions, onAssistant: () -> Unit) {
    val colors = PlimailTheme.colors
    Column(modifier = Modifier.fillMaxWidth().background(colors.surfaceRaised)) {
        HorizontalDivider(color = colors.line)
        Row(modifier = Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 8.dp, vertical = 4.dp)) {
            BarAction(ReadIcons.Archive, stringResource(R.string.read_action_archive), enabled, actions::archive)
            BarAction(ReadIcons.Delete, stringResource(R.string.read_action_delete), enabled, actions::delete)
            BarAction(ReadIcons.Move, stringResource(R.string.read_action_move), enabled, actions::openMove)
            ReplyAction(enabled, actions)
            MoreAction(message, enabled, assistant, actions, onAssistant)
        }
    }
}

/** One « Répondre » that offers the three answers, as Apple Mail does. */
@Composable
private fun RowScope.ReplyAction(enabled: Boolean, actions: ReadActions) {
    var open by rememberSaveable { mutableStateOf(false) }
    Box(Modifier.weight(1f)) {
        Row { BarAction(ReadIcons.Reply, stringResource(R.string.read_action_reply), enabled) { open = true } }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = PlimailTheme.colors.surfaceRaised) {
            MenuItem(ReadIcons.Reply, stringResource(R.string.read_action_reply)) { open = false; actions.compose(ComposeMode.Reply) }
            MenuItem(ReadIcons.ReplyAll, stringResource(R.string.read_action_reply_all)) { open = false; actions.compose(ComposeMode.ReplyAll) }
            MenuItem(ReadIcons.Forward, stringResource(R.string.read_action_forward)) { open = false; actions.compose(ComposeMode.Forward) }
        }
    }
}

/** « Plus »: unread, star, the assistant, labels, junk, unsubscribe, in the iOS order. */
@Composable
private fun RowScope.MoreAction(message: ReaderMessage, enabled: Boolean, assistant: Boolean, actions: ReadActions, onAssistant: () -> Unit) {
    var open by rememberSaveable { mutableStateOf(false) }
    Box(Modifier.weight(1f)) {
        Row { BarAction(ReadIcons.More, stringResource(R.string.read_action_more), enabled) { open = true } }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = PlimailTheme.colors.surfaceRaised) {
            MenuItem(ReadIcons.Unread, stringResource(R.string.read_action_unread)) { open = false; actions.markUnread() }
            MenuItem(ReadIcons.Star, stringResource(if (message.isStarred) R.string.read_action_unflag else R.string.read_action_flag)) {
                open = false; actions.toggleFlag()
            }
            if (assistant) MenuItem(PlimailIcons.Sparkles, stringResource(R.string.read_action_assistant)) { open = false; onAssistant() }
            MenuItem(ReadIcons.Labels, stringResource(R.string.read_action_labels)) { open = false; actions.openLabels() }
            if (message.inJunk) {
                MenuItem(ReadIcons.NotJunk, stringResource(R.string.read_action_not_spam)) { open = false; actions.markHam() }
            } else {
                MenuItem(ReadIcons.Junk, stringResource(R.string.read_action_spam)) { open = false; actions.markSpam() }
            }
            if (message.canUnsubscribe) {
                MenuItem(
                    ReadIcons.Unsubscribe,
                    stringResource(if (message.unsubscribed) R.string.read_unsubscribed else R.string.read_action_unsubscribe),
                    enabled = !message.unsubscribed,
                ) { open = false; actions.askUnsubscribe() }
            }
        }
    }
}

@Composable
private fun MenuItem(icon: ImageVector, label: String, enabled: Boolean = true, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    DropdownMenuItem(
        text = { Text(label, style = TextStyle(fontSize = FontSize.input), color = colors.ink) },
        leadingIcon = { Icon(icon, contentDescription = null, tint = colors.ink, modifier = Modifier.size(22.dp)) },
        onClick = onClick,
        enabled = enabled,
        modifier = Modifier.heightIn(min = 48.dp).alpha(if (enabled) 1f else 0.5f),
    )
}

/** An icon alone, 22 dp in a 48 dp row; the title is its accessibility label. */
@Composable
private fun RowScope.BarAction(icon: ImageVector, label: String, enabled: Boolean, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Box(
        modifier = Modifier.weight(1f).heightIn(min = 48.dp).clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = null, tint = if (enabled) colors.ink else colors.ink3, modifier = Modifier.size(24.dp))
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MoveSheetView(sheet: MoveSheet, actions: ReadActions) {
    val colors = PlimailTheme.colors
    ModalBottomSheet(onDismissRequest = actions::closeMove, containerColor = colors.surfaceRaised) {
        Column(modifier = Modifier.navigationBarsPadding().padding(bottom = Space.s8)) {
            Text(
                stringResource(R.string.read_move_title),
                modifier = Modifier.padding(horizontal = Space.s8, vertical = Space.s4).semantics { heading() },
                style = TextStyle(fontSize = FontSize.navTitle, fontWeight = FontWeight.SemiBold), color = colors.ink,
            )
            val folders = sheet.folders
            when {
                sheet.failed -> SheetNote(stringResource(R.string.read_move_failed))
                folders == null -> Box(Modifier.fillMaxWidth().height(96.dp), contentAlignment = Alignment.Center) { Loading(Modifier) }
                folders.isEmpty() && sheet.others.isEmpty() -> SheetNote(stringResource(R.string.read_move_empty))
                else -> Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
                    folders.forEach { folder -> SheetItem(ReadIcons.Folder, folder.name) { actions.moveTo(folder.path) } }
                    // A folder of another account: the server copies the mail there, checks the copy, then removes the original.
                    sheet.others.forEach { other ->
                        Text(
                            other.label,
                            modifier = Modifier.fillMaxWidth().padding(horizontal = Space.s8, vertical = Space.s4).semantics { heading() },
                            style = TextStyle(fontSize = FontSize.base, fontWeight = FontWeight.SemiBold),
                            color = colors.ink2,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        other.folders.forEach { folder ->
                            SheetItem(ReadIcons.Folder, folder.name) { actions.moveToAccount(other.accountId, folder.path) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SheetNote(text: String) {
    Text(text, modifier = Modifier.padding(horizontal = Space.s8, vertical = Space.s6), color = PlimailTheme.colors.ink2, style = TextStyle(fontSize = FontSize.base))
}

@Composable
private fun SheetItem(icon: ImageVector, label: String, onClick: () -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp).clickable(role = Role.Button, onClick = onClick).padding(horizontal = Space.s8),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.s7),
    ) {
        Icon(icon, contentDescription = null, tint = PlimailTheme.colors.ink, modifier = Modifier.size(22.dp))
        Text(label, color = PlimailTheme.colors.ink, style = TextStyle(fontSize = FontSize.input))
    }
}
