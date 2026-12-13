package io.selfhostr.plimail.feature.maillist

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.LabelOption
import io.selfhostr.plimail.core.designsystem.PlimailIcons
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.SecondaryButton
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.feature.maillist.data.Mailbox

@Composable
fun MailboxesRoute(onDone: () -> Unit, viewModel: MailboxesViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val actions = object : MailboxesActions {
        override fun done() = onDone()
        override fun showUnified() {
            viewModel.showUnified()
            onDone()
        }
        override fun showFolder(accountId: String, path: String) {
            viewModel.showFolder(accountId, path)
            onDone()
        }
        override fun showLabel(id: String, name: String) {
            viewModel.showLabel(id, name)
            onDone()
        }
        override fun toggleHidden(accountId: String) = viewModel.toggleHidden(accountId)
        override fun retry() = viewModel.refresh()
    }
    MailboxesScreen(state, actions)
}

private val CardShape = RoundedCornerShape(14.dp)

/** Boîtes et dossiers (docs/design/mobile/Mailboxes.dc.html): every account, its folders and unread counts. */
@Composable
fun MailboxesScreen(state: MailboxesUiState, actions: MailboxesActions) {
    val colors = PlimailTheme.colors
    Column(Modifier.fillMaxSize().background(colors.canvas).statusBarsPadding()) {
        Row(
            Modifier.fillMaxWidth().padding(start = Space.s8, end = Space.s4, top = Space.s8, bottom = Space.s6),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                stringResource(R.string.mailboxes_title),
                style = TextStyle(fontSize = 30.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                modifier = Modifier.weight(1f).semantics { heading() },
            )
            TextButton(onClick = actions::done, modifier = Modifier.heightIn(min = Size.touch)) {
                Text(stringResource(R.string.mailboxes_done), style = TextStyle(fontSize = FontSize.lg), color = colors.info)
            }
        }
        LazyColumn(
            Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = Space.s8, end = Space.s8, bottom = Space.s12),
            verticalArrangement = Arrangement.spacedBy(Space.s10),
        ) {
            item(key = "unified") {
                Card {
                    CardRow(
                        label = stringResource(R.string.mail_unified),
                        count = state.unreadTotal ?: 0,
                        selected = state.current == Mailbox.Unified,
                        height = 52,
                        icon = { Icon(PlimailIcons.Inbox, contentDescription = null, tint = colors.ink, modifier = Modifier.size(20.dp)) },
                        last = true,
                        onClick = actions::showUnified,
                    )
                }
            }
            when {
                state.loading -> item(key = "loading") { Progress() }
                state.failed -> item(key = "failed") {
                    Column(verticalArrangement = Arrangement.spacedBy(Space.s6)) {
                        Text(stringResource(R.string.mailboxes_failed), style = TextStyle(fontSize = FontSize.base), color = colors.ink2)
                        SecondaryButton(stringResource(R.string.mailboxes_retry), onClick = actions::retry)
                    }
                }
                else -> items(state.sections, key = { it.chip.id }) { section -> AccountBlock(section, state.current, actions) }
            }
            if (state.labels.isNotEmpty()) item(key = "labels") { LabelsBlock(state.labels, state.current, actions) }
        }
        Spacer(Modifier.navigationBarsPadding())
    }
}

@Composable
private fun AccountBlock(section: AccountSection, current: Mailbox, actions: MailboxesActions) {
    val colors = PlimailTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(Space.s3)) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = Space.s2),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Space.s5),
        ) {
            AccountBadge(section.chip, size = 24.dp, fontSize = 10.sp)
            Text(
                section.email,
                style = TextStyle(fontSize = FontSize.md, fontWeight = FontWeight.Medium),
                color = colors.ink2,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).semantics { heading() },
            )
            if (section.error) {
                val label = stringResource(R.string.mailboxes_error)
                Box(Modifier.size(8.dp).clip(CircleShape).background(colors.warning).semantics { contentDescription = label })
            }
        }
        Card {
            if (section.loading) {
                Progress()
                return@Card
            }
            val accountId = section.chip.id
            val hasHidden = section.hidden.isNotEmpty()
            section.folders.forEachIndexed { i, f ->
                FolderRow(f, accountId, current, last = i == section.folders.lastIndex && !hasHidden, actions)
            }
            if (hasHidden) {
                Box(
                    Modifier.fillMaxWidth().height(Size.touch).clickable(role = Role.Button) { actions.toggleHidden(accountId) }
                        .padding(horizontal = Space.s7),
                    contentAlignment = Alignment.CenterStart,
                ) {
                    Text(stringResource(R.string.mailboxes_hidden, section.hidden.size), style = TextStyle(fontSize = FontSize.base), color = colors.ink2)
                }
                if (section.showHidden) {
                    section.hidden.forEachIndexed { i, f ->
                        HorizontalDivider(color = colors.line)
                        FolderRow(f, accountId, current, last = i == section.hidden.lastIndex, actions)
                    }
                }
            }
        }
    }
}

/** « Étiquettes »: each one opens the messages that hold it, in every account. */
@Composable
private fun LabelsBlock(labels: List<LabelOption>, current: Mailbox, actions: MailboxesActions) {
    val colors = PlimailTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(Space.s3)) {
        Text(
            stringResource(R.string.mailboxes_labels),
            style = TextStyle(fontSize = FontSize.md, fontWeight = FontWeight.Medium),
            color = colors.ink2,
            modifier = Modifier.padding(horizontal = Space.s2).semantics { heading() },
        )
        Card {
            labels.forEachIndexed { i, label ->
                CardRow(
                    label = label.name,
                    count = 0,
                    selected = (current as? Mailbox.Label)?.id == label.id,
                    height = 48,
                    last = i == labels.lastIndex,
                    onClick = { actions.showLabel(label.id, label.name) },
                    icon = { Box(Modifier.size(10.dp).clip(CircleShape).background(label.color?.let(::Color) ?: colors.ink3)) },
                )
            }
        }
    }
}

@Composable
private fun FolderRow(folder: FolderItem, accountId: String, current: Mailbox, last: Boolean, actions: MailboxesActions) {
    CardRow(
        label = folderLabel(folder.kind),
        count = folder.unread,
        selected = current == Mailbox.Folder(accountId, folder.path),
        height = 48,
        indent = folder.depth,
        enabled = folder.selectable,
        last = last,
        onClick = { actions.showFolder(accountId, folder.path) },
    )
}

@Composable
private fun Card(content: @Composable () -> Unit) {
    val colors = PlimailTheme.colors
    Column(Modifier.fillMaxWidth().clip(CardShape).background(colors.surfaceRaised).border(1.dp, colors.line, CardShape)) {
        content()
    }
}

@Composable
private fun CardRow(
    label: String,
    count: Int,
    selected: Boolean,
    height: Int,
    last: Boolean,
    onClick: () -> Unit,
    indent: Int = 0,
    enabled: Boolean = true,
    icon: (@Composable () -> Unit)? = null,
) {
    val colors = PlimailTheme.colors
    Row(
        Modifier.fillMaxWidth().height(height.dp)
            .background(if (selected) colors.selected else colors.surfaceRaised)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { this.selected = selected }
            .padding(start = Space.s7 + (Space.s8 * indent), end = Space.s7),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.s6),
    ) {
        icon?.invoke()
        Text(
            label,
            style = TextStyle(fontSize = FontSize.input),
            color = if (enabled) colors.ink else colors.ink2,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        if (count > 0) Text(count.toString(), style = TextStyle(fontSize = FontSize.base), color = colors.ink2)
    }
    if (!last) HorizontalDivider(color = colors.line)
}

@Composable
private fun Progress() {
    Box(Modifier.fillMaxWidth().padding(Space.s8), contentAlignment = Alignment.Center) {
        CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp, color = PlimailTheme.colors.ink2)
    }
}
