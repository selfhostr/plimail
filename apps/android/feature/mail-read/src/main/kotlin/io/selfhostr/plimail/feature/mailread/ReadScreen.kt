package io.selfhostr.plimail.feature.mailread

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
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
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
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
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.LabelChips
import io.selfhostr.plimail.core.designsystem.LabelPickerSheet
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.PlimailIcons
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.LocalAssistantAvailable
import io.selfhostr.plimail.core.designsystem.PrimaryButton
import io.selfhostr.plimail.feature.assistant.MailAssistantSheet
import io.selfhostr.plimail.core.designsystem.Radius
import io.selfhostr.plimail.core.designsystem.Space

/** What the reader can do; the ViewModel in the app, no-ops in screenshot tests. */
interface ReadActions {
    fun back() {}
    fun retry() {}
    fun toggleExpanded(id: String) {}
    fun toggleDetails(id: String) {}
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

/** The reader of docs/design/mobile/Read.dc.html: top bar, subject, the thread, the action bar. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ReadScreen(state: ReadUiState, actions: ReadActions, renderBody: BodyRenderer = PlainBodyRenderer) {
    val colors = PlimailTheme.colors
    val snackbar = remember { SnackbarHostState() }
    var moreOpen by rememberSaveable { mutableStateOf(false) }
    var assistantOpen by rememberSaveable { mutableStateOf(false) }
    val noticeText = state.notice?.let { stringResource(it.text()) }
    LaunchedEffect(state.notice) {
        if (noticeText != null) {
            snackbar.showSnackbar(noticeText)
            actions.dismissNotice()
        }
    }
    val message = state.message
    Scaffold(
        containerColor = colors.canvas,
        snackbarHost = { SnackbarHost(snackbar) },
        topBar = { TopBar(actions, showMore = message != null, onMore = { moreOpen = true }) },
        bottomBar = { if (message != null) ActionBar(enabled = !state.busy, actions, onMore = { moreOpen = true }) },
    ) { padding ->
        Box(modifier = Modifier.fillMaxSize().padding(padding)) {
            when {
                state.loading -> Loading(Modifier.align(Alignment.Center))
                state.error != null || message == null -> ErrorPane(state.error ?: ReadError.Unknown, actions::retry)
                else -> Column(
                    modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(start = Space.s8, end = Space.s8, top = Space.s2, bottom = Space.s8),
                    verticalArrangement = Arrangement.spacedBy(Space.s7),
                ) {
                    Text(
                        message.subject?.takeIf { it.isNotBlank() } ?: stringResource(R.string.read_no_subject),
                        modifier = Modifier.semantics { heading() },
                        style = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.SemiBold, lineHeight = 27.5.sp),
                        color = colors.ink,
                    )
                    LabelChips(state.messageLabels)
                    state.thread.forEachIndexed { index, item ->
                        if (index > 0) HorizontalDivider(color = colors.line)
                        if (item.id in state.expanded) {
                            MessageBlock(item, state, actions, renderBody, focused = item.id == state.messageId)
                        } else {
                            FoldedMessage(item, onClick = { actions.toggleExpanded(item.id) })
                        }
                    }
                }
            }
        }
    }

    if (moreOpen && message != null) {
        MoreSheet(message, onDismiss = { moreOpen = false }, onAssistant = { moreOpen = false; assistantOpen = true }, actions = actions)
    }
    if (assistantOpen && message != null) {
        MailAssistantSheet(
            messageId = message.id,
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
    ReadNotice.NoApp -> R.string.read_notice_no_app
    ReadNotice.Offline -> R.string.read_notice_offline
    ReadNotice.Unsubscribed -> R.string.read_notice_unsubscribed
    ReadNotice.UnsubscribePage -> R.string.read_notice_unsubscribe_page
    ReadNotice.UnsubscribeMail -> R.string.read_notice_unsubscribe_mail
    ReadNotice.UnsubscribeNone -> R.string.read_notice_unsubscribe_none
    ReadNotice.LabelsFailed -> R.string.read_notice_labels_failed
}

private fun ReadError.text() = when (this) {
    ReadError.NotFound -> R.string.read_error_not_found
    ReadError.Network -> R.string.read_error_network
    ReadError.ServerBusy -> R.string.read_error_busy
    ReadError.Unknown -> R.string.read_error_unknown
}

@Composable
private fun TopBar(actions: ReadActions, showMore: Boolean, onMore: () -> Unit) {
    val colors = PlimailTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth().statusBarsPadding().padding(start = 6.dp, end = 6.dp, top = Space.s2, bottom = Space.s2),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            modifier = Modifier.heightIn(min = Size.touch).clip(RoundedCornerShape(Radius.control))
                .clickable(role = Role.Button, onClick = actions::back).padding(horizontal = Space.s4),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Space.s1),
        ) {
            Icon(PlimailIcons.Back, contentDescription = null, tint = colors.info, modifier = Modifier.size(22.dp))
            Text(stringResource(R.string.read_back), color = colors.info, style = TextStyle(fontSize = FontSize.input))
        }
        Spacer(Modifier.weight(1f))
        if (showMore) {
            IconButton(onClick = onMore, modifier = Modifier.size(Size.touch)) {
                Icon(ReadIcons.More, contentDescription = stringResource(R.string.read_more), tint = colors.ink, modifier = Modifier.size(20.dp))
            }
        }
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

@Composable
private fun Avatar(message: ReaderMessage, size: Int) {
    val initial = message.senderLabel.trim().firstOrNull { it.isLetterOrDigit() }?.uppercaseChar()?.toString() ?: "?"
    Box(
        modifier = Modifier.size(size.dp).clip(CircleShape).background(PlimailTheme.colors.selected),
        contentAlignment = Alignment.Center,
    ) {
        Text(initial, color = PlimailTheme.colors.ink, style = TextStyle(fontSize = (size * 0.4).sp, fontWeight = FontWeight.SemiBold))
    }
}

@Composable
private fun whenText(message: ReaderMessage): String {
    val date = message.date ?: return ""
    val w = whenOf(date, LocalReadClock.current)
    return when (w.day) {
        Day.Today -> stringResource(R.string.read_today, w.time)
        Day.Yesterday -> stringResource(R.string.read_yesterday, w.time)
        Day.Other -> stringResource(R.string.read_on_day, w.date, w.time)
    }
}

@Composable
private fun recipientsText(message: ReaderMessage): String {
    val all = message.to + message.cc
    return when {
        message.toMe -> stringResource(R.string.read_to_me)
        all.isEmpty() -> stringResource(R.string.read_to_nobody)
        all.size == 1 -> stringResource(R.string.read_to_one, all[0].label)
        else -> stringResource(R.string.read_to_many, all[0].label, all.size - 1)
    }
}

/** A message of the thread, open: who, when, the images banner, the body, the attachments. */
@Composable
private fun MessageBlock(message: ReaderMessage, state: ReadUiState, actions: ReadActions, renderBody: BodyRenderer, focused: Boolean) {
    val colors = PlimailTheme.colors
    val detailsOpen = message.id in state.detailsOpen
    Column(verticalArrangement = Arrangement.spacedBy(Space.s7)) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(Space.s6),
            verticalAlignment = Alignment.CenterVertically,
            modifier = if (focused) Modifier else Modifier.clickable(role = Role.Button) { actions.toggleExpanded(message.id) },
        ) {
            Avatar(message, 40)
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(Space.s1)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s3)) {
                    Text(
                        message.senderLabel.ifEmpty { stringResource(R.string.read_unknown_sender) },
                        modifier = Modifier.weight(1f, fill = false),
                        style = TextStyle(fontSize = FontSize.lg, fontWeight = FontWeight.SemiBold),
                        color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    )
                    if (message.isDraft) Text(stringResource(R.string.read_draft), color = colors.warningInk, style = TextStyle(fontSize = FontSize.sm))
                    if (message.isStarred) {
                        Icon(ReadIcons.Flag, contentDescription = stringResource(R.string.read_flagged), tint = colors.advisory, modifier = Modifier.size(16.dp))
                    }
                }
                // The address is always shown (README: "expéditeur avec son adresse toujours visible").
                if (!message.fromEmail.isNullOrBlank()) {
                    Text(message.fromEmail, color = colors.ink2, style = TextStyle(fontSize = FontSize.md), maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                Row(
                    modifier = Modifier.clip(RoundedCornerShape(Radius.chip)).clickable(role = Role.Button) { actions.toggleDetails(message.id) }
                        .minimumInteractiveComponentSize(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Space.s1),
                ) {
                    val meta = listOf(recipientsText(message), whenText(message)).filter { it.isNotEmpty() }
                    Text(
                        if (meta.size == 2) stringResource(R.string.read_meta, meta[0], meta[1]) else meta.firstOrNull().orEmpty(),
                        color = colors.ink2, style = TextStyle(fontSize = FontSize.md), maxLines = 1, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    Icon(
                        if (detailsOpen) ReadIcons.ChevronUp else ReadIcons.ChevronDown,
                        contentDescription = stringResource(if (detailsOpen) R.string.read_hide_details else R.string.read_show_details),
                        tint = colors.ink2, modifier = Modifier.size(16.dp),
                    )
                }
            }
        }
        if (detailsOpen) Details(message)
        when (val body = state.bodies[message.id]) {
            null, BodyState.Loading -> Box(Modifier.fillMaxWidth().height(80.dp), contentAlignment = Alignment.Center) { Loading(Modifier) }
            is BodyState.Failed -> Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
                Text(stringResource(body.error.takeIf { it == ReadError.Network || it == ReadError.ServerBusy }?.text() ?: R.string.read_body_failed), color = colors.inkSoft, style = TextStyle(fontSize = FontSize.base))
                TextButton(onClick = { actions.retryBody(message.id) }) { Text(stringResource(R.string.read_retry), color = colors.info) }
            }
            is BodyState.Ready -> {
                if (body.body.imagesHidden) ImagesBanner(blockedBySettings = body.body.remoteImagesRequested, onShow = { actions.showImages(message.id) })
                if (body.body.html.isNullOrBlank() && body.body.text.isNullOrBlank()) {
                    Text(stringResource(R.string.read_empty_body), color = colors.ink2, style = TextStyle(fontSize = FontSize.base))
                } else {
                    renderBody(message.id, body.body)
                }
                body.body.attachments.forEach { attachment ->
                    val key = AttachmentKey(message.id, attachment.part)
                    AttachmentRow(
                        attachment, state.downloads[key], state.thumbnails[key],
                        onLongClick = { actions.shareAttachment(message.id, attachment) },
                    ) { actions.openAttachment(message.id, attachment) }
                }
            }
        }
    }
}

@Composable
private fun Details(message: ReaderMessage) {
    val colors = PlimailTheme.colors
    Column(
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(Radius.card)).background(colors.surface2).padding(Space.s6),
        verticalArrangement = Arrangement.spacedBy(Space.s3),
    ) {
        val from = listOfNotNull(message.fromName?.takeIf { it.isNotBlank() }, message.fromEmail?.let { "<$it>" }).joinToString(" ")
        DetailLine(stringResource(R.string.read_header_from), from)
        if (message.to.isNotEmpty()) DetailLine(stringResource(R.string.read_header_to), message.to.joinToString(", ") { it.full() })
        if (message.cc.isNotEmpty()) DetailLine(stringResource(R.string.read_header_cc), message.cc.joinToString(", ") { it.full() })
        if (message.replyTo.isNotEmpty()) DetailLine(stringResource(R.string.read_header_reply_to), message.replyTo.joinToString(", ") { it.full() })
        message.date?.let { DetailLine(stringResource(R.string.read_header_date), fullDate(it, LocalReadClock.current)) }
    }
}

private fun Address.full() = if (name.isBlank()) email else "$name <$email>"

@Composable
private fun DetailLine(label: String, value: String) {
    Row(horizontalArrangement = Arrangement.spacedBy(Space.s4)) {
        Text(label, modifier = Modifier.width(76.dp), color = PlimailTheme.colors.ink2, style = TextStyle(fontSize = FontSize.md))
        Text(value, modifier = Modifier.weight(1f), color = PlimailTheme.colors.inkSoft, style = TextStyle(fontSize = FontSize.md))
    }
}

@Composable
private fun ImagesBanner(blockedBySettings: Boolean, onShow: () -> Unit) {
    val colors = PlimailTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(Radius.card)).background(colors.surface2)
            .padding(start = Space.s6, end = Space.s6, top = Space.s5, bottom = Space.s5),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.s5),
    ) {
        Icon(ReadIcons.Image, contentDescription = null, tint = colors.inkSoft, modifier = Modifier.size(18.dp))
        Text(
            stringResource(if (blockedBySettings) R.string.read_images_blocked else R.string.read_images_hidden),
            modifier = Modifier.weight(1f), color = colors.inkSoft, style = TextStyle(fontSize = FontSize.md),
        )
        if (!blockedBySettings) {
            Box(
                modifier = Modifier.heightIn(min = Size.touch).clickable(role = Role.Button, onClick = onShow),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    stringResource(R.string.read_images_show),
                    modifier = Modifier.clip(RoundedCornerShape(Radius.item)).background(colors.lineStrong).padding(horizontal = Space.s5, vertical = 7.dp),
                    color = colors.ink, style = TextStyle(fontSize = FontSize.md, fontWeight = FontWeight.Medium),
                )
            }
        }
    }
}

@Composable
private fun AttachmentRow(attachment: Attachment, download: DownloadState?, thumbnail: androidx.compose.ui.graphics.ImageBitmap?, onLongClick: () -> Unit, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    val description = stringResource(
        when (download) {
            is DownloadState.Done -> R.string.read_attachment_open
            is DownloadState.Running -> R.string.read_attachment_downloading
            else -> R.string.read_attachment_download
        },
        attachment.filename,
    )
    Row(
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(Radius.card)).border(BorderStroke(1.dp, colors.line), RoundedCornerShape(Radius.card))
            .combinedClickable(
                role = Role.Button, onClickLabel = description, onClick = onClick,
                onLongClickLabel = stringResource(R.string.read_attachment_share), onLongClick = onLongClick,
            ).padding(Space.s6),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.s6),
    ) {
        Box(
            modifier = Modifier.size(40.dp).clip(RoundedCornerShape(Radius.item))
                .background(if (attachment.badge == "PDF") colors.warning.copy(alpha = 0.12f) else colors.surface2),
            contentAlignment = Alignment.Center,
        ) {
            if (thumbnail != null) {
                Image(thumbnail, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
            } else {
                Text(
                    attachment.badge,
                    color = if (attachment.badge == "PDF") colors.warningInk else colors.ink2,
                    style = TextStyle(fontSize = FontSize.xs, fontWeight = FontWeight.SemiBold),
                )
            }
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(Space.s1)) {
            Text(attachment.filename, color = colors.ink, style = TextStyle(fontSize = FontSize.base), maxLines = 1, overflow = TextOverflow.Ellipsis)
            val (value, unit) = sizeParts(attachment.size)
            val size = stringResource(
                when (unit) {
                    SizeUnit.Bytes -> R.string.read_size_bytes
                    SizeUnit.Kilo -> R.string.read_size_kilo
                    SizeUnit.Mega -> R.string.read_size_mega
                },
                value,
            )
            Text(
                if (download == DownloadState.Failed) stringResource(R.string.read_attachment_retry) else if (attachment.size > 0) size else "",
                color = if (download == DownloadState.Failed) colors.warningInk else colors.ink2,
                style = TextStyle(fontSize = FontSize.sm),
            )
        }
        when (download) {
            is DownloadState.Running -> if (download.progress != null) {
                CircularProgressIndicator(progress = { download.progress }, modifier = Modifier.size(22.dp), strokeWidth = 2.dp, color = colors.ink2, trackColor = colors.line)
            } else {
                CircularProgressIndicator(modifier = Modifier.size(22.dp), strokeWidth = 2.dp, color = colors.ink2)
            }
            is DownloadState.Done -> Unit
            else -> Icon(ReadIcons.Download, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(20.dp))
        }
    }
}

/** Another message of the thread, folded to one line: who, when, the start of it. */
@Composable
private fun FoldedMessage(message: ReaderMessage, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Button, onClick = onClick),
        horizontalArrangement = Arrangement.spacedBy(Space.s6),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Avatar(message, 32)
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(Space.s1)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s4)) {
                Text(
                    message.senderLabel.ifEmpty { stringResource(R.string.read_unknown_sender) },
                    modifier = Modifier.weight(1f),
                    style = TextStyle(fontSize = FontSize.base, fontWeight = if (message.isRead) FontWeight.Medium else FontWeight.SemiBold),
                    color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
                Text(whenText(message), color = colors.ink2, style = TextStyle(fontSize = FontSize.sm), maxLines = 1)
            }
            Text(
                if (message.isDraft) stringResource(R.string.read_draft) else message.snippet.orEmpty(),
                color = if (message.isDraft) colors.warningInk else colors.ink2,
                style = TextStyle(fontSize = FontSize.md), maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun ActionBar(enabled: Boolean, actions: ReadActions, onMore: () -> Unit) {
    val colors = PlimailTheme.colors
    Column(modifier = Modifier.fillMaxWidth().background(colors.surface)) {
        HorizontalDivider(color = colors.line)
        Row(modifier = Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = Space.s6, vertical = Space.s3)) {
            BarAction(ReadIcons.Archive, stringResource(R.string.read_action_archive), enabled, actions::archive)
            BarAction(ReadIcons.Delete, stringResource(R.string.read_action_delete), enabled, actions::delete)
            BarAction(ReadIcons.Move, stringResource(R.string.read_action_move), enabled, actions::openMove)
            ReplyAction(actions)
            BarAction(ReadIcons.MoreBar, stringResource(R.string.read_action_more), true, onMore)
        }
    }
}

/** One « Répondre » (retour 92): a touch opens Répondre, Répondre à tous, Transférer, as Apple Mail. */
@Composable
private fun RowScope.ReplyAction(actions: ReadActions) {
    var open by rememberSaveable { mutableStateOf(false) }
    Box(Modifier.weight(1f)) {
        Row { BarAction(ReadIcons.Reply, stringResource(R.string.read_action_reply), true) { open = true } }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = PlimailTheme.colors.surfaceRaised) {
            ReplyItem(ReadIcons.Reply, stringResource(R.string.read_action_reply)) { open = false; actions.compose(ComposeMode.Reply) }
            ReplyItem(ReadIcons.ReplyAll, stringResource(R.string.read_action_reply_all)) { open = false; actions.compose(ComposeMode.ReplyAll) }
            ReplyItem(ReadIcons.Forward, stringResource(R.string.read_action_forward)) { open = false; actions.compose(ComposeMode.Forward) }
        }
    }
}

@Composable
private fun ReplyItem(icon: ImageVector, label: String, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    DropdownMenuItem(
        text = { Text(label, style = TextStyle(fontSize = FontSize.input), color = colors.ink) },
        leadingIcon = { Icon(icon, contentDescription = null, tint = colors.ink, modifier = Modifier.size(22.dp)) },
        onClick = onClick,
        modifier = Modifier.heightIn(min = 48.dp),
    )
}

@Composable
private fun RowScope.BarAction(icon: ImageVector, label: String, enabled: Boolean, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Column(
        modifier = Modifier.weight(1f).heightIn(min = 50.dp).clip(RoundedCornerShape(Radius.block))
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(3.dp, Alignment.CenterVertically),
    ) {
        Icon(icon, contentDescription = null, tint = if (enabled) colors.ink else colors.ink3, modifier = Modifier.size(22.dp))
        Text(label, color = colors.ink2, style = TextStyle(fontSize = FontSize.xs), maxLines = 1)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MoreSheet(message: ReaderMessage, onDismiss: () -> Unit, onAssistant: () -> Unit, actions: ReadActions) {
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = PlimailTheme.colors.surfaceRaised) {
        Column(modifier = Modifier.navigationBarsPadding().padding(bottom = Space.s8)) {
            SheetItem(ReadIcons.Flag, stringResource(if (message.isStarred) R.string.read_action_unflag else R.string.read_action_flag)) { onDismiss(); actions.toggleFlag() }
            SheetItem(ReadIcons.Unread, stringResource(R.string.read_action_unread)) { onDismiss(); actions.markUnread() }
            SheetItem(Symbols.Notes, stringResource(R.string.read_action_labels)) { onDismiss(); actions.openLabels() }
            if (message.inJunk) {
                SheetItem(Symbols.Inbox, stringResource(R.string.read_action_not_spam)) { onDismiss(); actions.markHam() }
            } else {
                SheetItem(ReadIcons.Junk, stringResource(R.string.read_action_spam)) { onDismiss(); actions.markSpam() }
            }
            if (message.canUnsubscribe) {
                SheetItem(Symbols.Close, stringResource(if (message.unsubscribed) R.string.read_unsubscribed else R.string.read_action_unsubscribe), enabled = !message.unsubscribed) {
                    onDismiss(); actions.askUnsubscribe()
                }
            }
            if (LocalAssistantAvailable.current) SheetItem(ReadIcons.Assistant, stringResource(R.string.read_action_assistant), onClick = onAssistant)
        }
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
private fun SheetItem(icon: ImageVector, label: String, enabled: Boolean = true, onClick: () -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp).clickable(enabled = enabled, role = Role.Button, onClick = onClick).padding(horizontal = Space.s8).alpha(if (enabled) 1f else 0.5f),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.s7),
    ) {
        Icon(icon, contentDescription = null, tint = PlimailTheme.colors.ink, modifier = Modifier.size(22.dp))
        Text(label, color = PlimailTheme.colors.ink, style = TextStyle(fontSize = FontSize.input))
    }
}

