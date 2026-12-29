package io.selfhostr.plimail.feature.chat

import io.selfhostr.plimail.core.designsystem.AvatarRow
import io.selfhostr.plimail.core.ui.decimalMark
import io.selfhostr.plimail.core.ui.oneDecimal
import io.selfhostr.plimail.core.ui.byteUnits
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import io.selfhostr.plimail.core.designsystem.OnAccent
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.core.ui.share.ShareFailure
import io.selfhostr.plimail.core.ui.share.SharedFile
import io.selfhostr.plimail.core.ui.share.SkipReason
import kotlinx.serialization.Serializable

/** « Partager »: [id] is an item of the ShareStore. */
@Serializable
data class ShareDestination(val id: String)

/**
 * The share screen. [onMail]: write a mail with the item; [onSent]: it is on its way, with the conversation to show
 * (null for a person whose first conversation is still to be made).
 */
fun NavGraphBuilder.shareGraph(navController: NavController, onMail: (String) -> Unit, onSent: (ChatThreadDestination?) -> Unit) {
    composable<ShareDestination> {
        ShareRoute(onClose = { navController.popBackStack<ShareDestination>(inclusive = true) }, onMail = onMail, onSent = onSent)
    }
}

internal interface ShareActions {
    fun close() {}
    fun onText(value: String) {}
    fun onQuery(value: String) {}
    fun select(target: ShareTarget) {}
    fun removeFile(file: SharedFile) {}
    fun mail() {}
    fun send() {}
    fun retry() {}
}

@Composable
internal fun ShareRoute(onClose: () -> Unit, onMail: (String) -> Unit, onSent: (ChatThreadDestination?) -> Unit, viewModel: ShareViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val end by viewModel.end.collectAsStateWithLifecycle()
    LaunchedEffect(end) {
        when (val e = end) {
            null -> Unit
            ShareEnd.Closed -> onClose()
            is ShareEnd.Mail -> onMail(e.id)
            is ShareEnd.Chat -> onSent(
                e.target.conversationId?.let { ChatThreadDestination(it, e.target.name, if (e.target.isTeam) KIND_TEAM else KIND_DIRECT, e.target.posts) },
            )
        }
    }
    BackHandler { viewModel.close() }
    CompositionLocalProvider(LocalChatMedia provides viewModel.media) {
        ShareScreen(
            state,
            object : ShareActions {
                override fun close() = viewModel.close()
                override fun onText(value: String) = viewModel.onText(value)
                override fun onQuery(value: String) = viewModel.onQuery(value)
                override fun select(target: ShareTarget) = viewModel.select(target)
                override fun removeFile(file: SharedFile) = viewModel.removeFile(file)
                override fun mail() = viewModel.mail()
                override fun send() = viewModel.send()
                override fun retry() = viewModel.retry()
            },
        )
    }
}

@Composable
internal fun ShareScreen(state: ShareUiState, actions: ShareActions) {
    val colors = PlimailTheme.colors
    Surface(Modifier.fillMaxSize(), color = colors.canvas) {
        Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding()) {
            Row(Modifier.fillMaxWidth().padding(start = 4.dp, end = 16.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(Symbols.Close, stringResource(R.string.chat_close), "closeShare", actions::close)
                Text(
                    stringResource(R.string.share_title),
                    style = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    modifier = Modifier.padding(start = Space.s6).semantics { heading() },
                )
            }
            LazyColumn(Modifier.weight(1f).fillMaxWidth()) {
                items(state.files, key = { "f:" + it.key }) { file -> FileRow(file, file in state.tooLarge) { actions.removeFile(file) } }
                items(state.skipped) { skipped -> Line(stringResource(skipped.reason.message, skipped.name), warning = true) }
                item(key = "mail") { MailRow(actions::mail) }
                if (!state.noOrg) {
                    item(key = "search") {
                        Box(Modifier.padding(vertical = 8.dp)) { SearchField(state.query, stringResource(R.string.share_search), "shareSearch", actions::onQuery) }
                    }
                }
                when {
                    state.noOrg -> Unit
                    state.loading && state.targets.isEmpty() -> item(key = "loading") {
                        Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
                            CircularProgressIndicator(Modifier.size(28.dp), strokeWidth = 2.dp, color = colors.ink2)
                        }
                    }
                    state.error != null && state.targets.isEmpty() -> item(key = "error") {
                        Column {
                            Line(stringResource(state.error.message), warning = true)
                            TextAction(stringResource(R.string.chat_retry), "shareReload", actions::retry)
                        }
                    }
                    state.shown.isEmpty() -> item(key = "none") { Line(stringResource(R.string.chat_new_no_match)) }
                    else -> items(state.shown, key = { it.key }) { target -> TargetRow(target, target.key == state.selected) { actions.select(target) } }
                }
            }
            if (state.error != null && state.targets.isNotEmpty()) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.weight(1f)) {
                        // Chosen from what the phone knows: the send waits for the network by itself.
                        Line(stringResource(if (state.error == ChatError.Network) R.string.share_offline else state.error.message), warning = true)
                    }
                    TextAction(stringResource(R.string.chat_retry), "shareReload", actions::retry)
                }
            }
            state.problem?.let { Line(problemText(it, state), warning = true) }
            MessageBar(state, actions)
        }
    }
}

@Composable
private fun problemText(problem: ShareProblem, state: ShareUiState): String = when (problem) {
    ShareProblem.TextTooLong -> stringResource(R.string.chat_too_long)
    ShareProblem.TooManyFiles -> stringResource(R.string.chat_error_too_many)
    ShareProblem.FileTooLarge -> stringResource(R.string.share_too_large, state.tooLarge.first().name, shareSize(state.maxBytes))
}

/** `96 Ko`, `1,4 Mo`. */
internal fun shareSize(bytes: Long): String = when {
    bytes < 1024 -> "$bytes ${byteUnits().bytes}"
    bytes < 1024 * 1024 -> "${Math.round(bytes / 1024.0)} ${byteUnits().kilo}"
    else -> "${oneDecimal(bytes / (1024.0 * 1024.0)).removeSuffix("${decimalMark()}0")} ${byteUnits().mega}"
}

@get:androidx.annotation.StringRes
private val SkipReason.message: Int
    get() = when (this) {
        SkipReason.TooLarge -> R.string.share_skipped_large
        SkipReason.TooMany -> R.string.share_skipped_many
        SkipReason.Unreadable -> R.string.share_skipped_unreadable
        SkipReason.Empty -> R.string.share_skipped_empty
        SkipReason.Refused -> R.string.share_skipped_refused
        SkipReason.NoSpace -> R.string.share_skipped_space
        SkipReason.StoreFull -> R.string.share_skipped_full
        SkipReason.Timeout -> R.string.share_skipped_timeout
    }

@Composable
private fun IconButton(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, tag: String, onClick: () -> Unit) {
    Box(
        Modifier.size(Size.touch).clickable(role = Role.Button, onClick = onClick).semantics { contentDescription = label }.testTag(tag),
        contentAlignment = Alignment.Center,
    ) { Icon(icon, contentDescription = null, tint = PlimailTheme.colors.ink, modifier = Modifier.size(24.dp)) }
}

@Composable
private fun Line(text: String, warning: Boolean = false) {
    val colors = PlimailTheme.colors
    Text(
        text,
        style = TextStyle(fontSize = 14.sp),
        color = if (warning) colors.warningInk else colors.ink2,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 6.dp),
    )
}

@Composable
private fun TextAction(text: String, tag: String, onClick: () -> Unit) {
    Box(
        Modifier.heightIn(min = Size.touch).clip(RoundedCornerShape(8.dp)).clickable(role = Role.Button, onClick = onClick).padding(horizontal = 12.dp).testTag(tag),
        contentAlignment = Alignment.Center,
    ) { Text(text, style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.Medium), color = PlimailTheme.colors.info) }
}

@Composable
private fun FileRow(file: SharedFile, tooLarge: Boolean, onRemove: () -> Unit) {
    val colors = PlimailTheme.colors
    Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Icon(if (file.type.startsWith("image/")) Symbols.Image else Symbols.Draft, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(22.dp))
        Column(Modifier.weight(1f)) {
            Text(file.name, style = TextStyle(fontSize = 15.sp), color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(shareSize(file.size), style = TextStyle(fontSize = 13.sp), color = if (tooLarge) colors.warningInk else colors.ink2)
        }
        IconButton(Symbols.Close, stringResource(R.string.share_remove, file.name), "removeShared-${file.key}", onRemove)
    }
}

@Composable
private fun MailRow(onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).heightIn(min = 60.dp).padding(horizontal = AvatarRow.start).testTag("shareMail"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(AvatarRow.gap),
    ) {
        Box(Modifier.size(AvatarRow.avatar), contentAlignment = Alignment.Center) { Icon(Symbols.Mail, contentDescription = null, tint = colors.ink, modifier = Modifier.size(24.dp)) }
        Text(stringResource(R.string.share_mail), style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium), color = colors.ink, modifier = Modifier.weight(1f))
        Icon(Symbols.ChevronRight, contentDescription = null, tint = colors.ink3, modifier = Modifier.size(20.dp))
    }
}

@Composable
private fun TargetRow(target: ShareTarget, selected: Boolean, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Row(
        Modifier.fillMaxWidth().selectable(selected = selected, role = Role.RadioButton, onClick = onClick)
            .then(if (selected) Modifier.background(colors.selected) else Modifier).heightIn(min = 60.dp).padding(horizontal = AvatarRow.start).testTag("target-${target.key}"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(AvatarRow.gap),
    ) {
        val channel = target.conversationId?.takeIf { target.isTeam }
        if (channel != null) ChannelDisc(channel, AvatarRow.avatar)
        else ChatAvatar(initialOf(target.name), size = AvatarRow.avatar.value.toInt(), photoPath = target.photo, userId = target.peerId)
        Text(target.name, style = TextStyle(fontSize = 15.sp), color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        if (selected) Icon(Symbols.Check, contentDescription = null, tint = colors.info, modifier = Modifier.size(22.dp))
    }
}

@Composable
private fun MessageBar(state: ShareUiState, actions: ShareActions) {
    val colors = PlimailTheme.colors
    val hint = stringResource(R.string.share_message)
    val shape = RoundedCornerShape(22.dp)
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Box(
            Modifier.fillMaxWidth().heightIn(min = 44.dp).clip(shape).background(colors.surface2).border(1.dp, colors.line, shape).padding(horizontal = 16.dp, vertical = 11.dp),
            contentAlignment = Alignment.CenterStart,
        ) {
            if (state.text.isEmpty()) Text(hint, style = TextStyle(fontSize = 16.sp), color = colors.ink2)
            BasicTextField(
                value = state.text,
                onValueChange = actions::onText,
                textStyle = TextStyle(fontSize = 16.sp, color = colors.ink),
                cursorBrush = SolidColor(colors.ink),
                maxLines = 5,
                modifier = Modifier.fillMaxWidth().testTag("shareText").semantics { contentDescription = hint },
            )
        }
        // The recipient is on the button itself: the list can be scrolled or searched away from the choice.
        val target = state.target
        Row(
            Modifier.fillMaxWidth().heightIn(min = Size.touch).clip(shape).background(if (state.canSend) colors.info else colors.surface2)
                .clickable(enabled = state.canSend, role = Role.Button, onClick = actions::send).padding(horizontal = 16.dp, vertical = 8.dp).testTag("shareSend"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.CenterHorizontally),
        ) {
            val ink = if (state.canSend) OnAccent else colors.ink2
            Text(
                if (target == null) stringResource(R.string.share_choose) else stringResource(R.string.share_send_to, target.name),
                style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
                color = ink,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
            if (target != null) Icon(Symbols.Send, contentDescription = null, tint = ink, modifier = Modifier.size(20.dp))
        }
    }
}

/** Over the sign-in screen: what was shared waits for it. */
@Composable
fun SharePendingBanner() {
    val colors = PlimailTheme.colors
    Text(
        stringResource(R.string.share_sign_in),
        style = TextStyle(fontSize = 14.sp),
        color = colors.ink,
        modifier = Modifier.fillMaxWidth().background(colors.surface2).statusBarsPadding().padding(horizontal = 20.dp, vertical = 10.dp)
            .semantics { liveRegion = LiveRegionMode.Polite }.testTag("sharePending"),
    )
}

/** Whether a share is on its way or failed, for the app to make room for [ShareOutboxHost]. */
@Composable
fun rememberSharesPending(): Boolean {
    val viewModel: ShareOutboxViewModel = hiltViewModel()
    val rows by viewModel.rows.collectAsStateWithLifecycle()
    val lost by viewModel.lost.collectAsStateWithLifecycle()
    return rows.isNotEmpty() || lost
}

/** The bar over every screen while a share goes to a conversation: its progress, or why it did not go. */
@Composable
fun ShareOutboxHost() {
    val viewModel: ShareOutboxViewModel = hiltViewModel()
    val rows by viewModel.rows.collectAsStateWithLifecycle()
    val lost by viewModel.lost.collectAsStateWithLifecycle()
    ShareOutboxBar(rows, viewModel::retry, viewModel::delete, lost, viewModel::lostSeen)
}

@Composable
internal fun ShareOutboxBar(rows: List<OutgoingRow>, onRetry: (String) -> Unit, onDelete: (String) -> Unit, lost: Boolean = false, onLostSeen: () -> Unit = {}) {
    if (rows.isEmpty() && !lost) return
    val colors = PlimailTheme.colors
    Column(Modifier.fillMaxWidth().background(colors.surface2).statusBarsPadding().testTag("shareOutbox")) {
        if (lost) {
            Row(Modifier.fillMaxWidth().padding(end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f)) { Line(stringResource(R.string.share_lost), warning = true) }
                IconButton(Symbols.Close, stringResource(R.string.chat_close), "shareLostSeen", onLostSeen)
            }
        }
        // The failed ones first: they are the ones that need the user.
        val sorted = rows.sortedBy { it.failure == null }
        sorted.take(ROWS_SHOWN).forEach { row -> OutboxRow(row, { onRetry(row.id) }, { onDelete(row.id) }) }
        val more = rows.size - ROWS_SHOWN
        if (more > 0) Line(pluralStringResource(R.plurals.share_more, more, more))
        RowDivider()
    }
}

@Composable
private fun OutboxRow(row: OutgoingRow, onRetry: () -> Unit, onDelete: () -> Unit) {
    val colors = PlimailTheme.colors
    val text = when {
        row.failure != null -> stringResource(row.failure.message, row.name)
        row.waiting && row.progress == null -> stringResource(R.string.share_waiting, row.name)
        else -> stringResource(R.string.share_sending, row.name)
    }
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(
                text,
                style = TextStyle(fontSize = 14.sp),
                color = if (row.failure != null) colors.warningInk else colors.ink,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite },
            )
            if (row.progress == null && (row.waiting || row.failure != null)) TextAction(stringResource(R.string.chat_retry), "shareRetry-${row.id}", onRetry)
            IconButton(Symbols.Close, stringResource(R.string.share_delete, row.name), "shareDelete-${row.id}", onDelete)
        }
        if (row.progress != null) {
            LinearProgressIndicator(progress = { row.progress }, modifier = Modifier.fillMaxWidth(), color = colors.info, trackColor = colors.line)
        }
    }
}

@get:androidx.annotation.StringRes
private val ShareFailure.message: Int
    get() = when (this) {
        ShareFailure.TooLarge -> R.string.share_failed_large
        ShareFailure.StorageFull -> R.string.share_failed_storage
        ShareFailure.FilesFull -> R.string.share_failed_files_full
        ShareFailure.Closed -> R.string.share_failed_closed
        ShareFailure.Gone -> R.string.share_failed_gone
        ShareFailure.Refused -> R.string.share_failed_refused
        ShareFailure.Unknown -> R.string.share_failed_unknown
        ShareFailure.TooSlow -> R.string.share_failed_slow
    }

private const val ROWS_SHOWN = 2
