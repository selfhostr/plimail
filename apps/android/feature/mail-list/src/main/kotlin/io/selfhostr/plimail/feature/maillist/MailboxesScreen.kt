package io.selfhostr.plimail.feature.maillist

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.feature.maillist.data.FolderKind
import io.selfhostr.plimail.feature.maillist.data.Mailbox
import io.selfhostr.plimail.feature.maillist.data.VisibleFolder
import io.selfhostr.plimail.feature.maillist.data.visibleFolders

@Composable
fun MailboxesRoute(onDone: () -> Unit, onScheduled: () -> Unit, onNewsletters: () -> Unit = {}, viewModel: MailboxesViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val actions = object : MailboxesActions {
        override fun done() = onDone()
        override fun showUnified() {
            viewModel.showUnified()
            onDone()
        }
        override fun showScheduled() = onScheduled()
        override fun showPromotions() {
            viewModel.showPromotions()
            onDone()
        }
        override fun showNewsletters() = onNewsletters()
        override fun showFolder(accountId: String, path: String) {
            viewModel.showFolder(accountId, path)
            onDone()
        }
        override fun showLabel(id: String, name: String) {
            viewModel.showLabel(id, name)
            onDone()
        }
        override fun toggleHidden(accountId: String) = viewModel.toggleHidden(accountId)
        override fun toggleAccount(accountId: String) = viewModel.toggleAccount(accountId)
        override fun toggleFolder(accountId: String, path: String) = viewModel.toggleFolder(accountId, path)
        override fun retry() = viewModel.refresh()
        override fun askMarkAllRead(accountId: String, folder: FolderItem) = viewModel.askMarkAllRead(accountId, folder)
        override fun confirmMarkAllRead() = viewModel.confirmMarkAllRead()
        override fun dismissMarkAllRead() = viewModel.dismissMarkAllRead()
        override fun newFolder(accountId: String, parent: FolderItem?) = viewModel.newFolder(accountId, parent)
        override fun askRename(accountId: String, folder: FolderItem) = viewModel.askRename(accountId, folder)
        override fun askMove(accountId: String, folder: FolderItem) = viewModel.askMove(accountId, folder)
        override fun askDelete(accountId: String, folder: FolderItem) = viewModel.askDelete(accountId, folder)
        override fun submitName(name: String) = viewModel.submitName(name)
        override fun clearNameError() = viewModel.clearNameError()
        override fun moveTo(parentPath: String?) = viewModel.moveTo(parentPath)
        override fun confirmDelete() = viewModel.confirmDelete()
        override fun dismissManage() = viewModel.dismissManage()
        override fun undoNotice() = viewModel.undoNotice()
    }
    MailboxesScreen(state, actions)
}

/**
 * Boîtes (iOS `MailboxesSheet`, full screen): the cross and the title, « Toutes les boîtes », « Programmés », then one
 * row per account (colour dot, address, unread of its inbox) that opens in place on its folders as a tree
 * ([FolderTreeRow]), the folders left out of the sync under « Dossiers masqués », a red dot only when the account's
 * sync failed, and the labels.
 * The « + » of an open account makes a folder at its top; a long press on a folder offers « Tout marquer comme lu… »,
 * « Nouveau sous-dossier » and, for the user's own folders only, « Renommer », « Déplacer vers… » and
 * « Supprimer le dossier… ».
 */
@Composable
fun MailboxesScreen(state: MailboxesUiState, actions: MailboxesActions) {
    val colors = PlimailTheme.colors
    state.markingRead?.let { MarkAllDialog(folderLabel(it.kind), actions::confirmMarkAllRead, actions::dismissMarkAllRead) }
    FolderManageHost(state.manage, actions)
    Column(Modifier.fillMaxSize().background(colors.canvas).statusBarsPadding()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            val close = stringResource(R.string.mailboxes_close)
            Box(
                Modifier.size(44.dp).clickable(role = Role.Button, onClick = actions::done).semantics { contentDescription = close },
                contentAlignment = Alignment.Center,
            ) {
                Icon(Symbols.Close, contentDescription = null, tint = colors.ink, modifier = Modifier.size(22.dp))
            }
            Text(
                stringResource(R.string.mailboxes_title),
                style = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                modifier = Modifier.padding(start = 4.dp).semantics { heading() },
            )
        }
        // The rows of the open mailbox, flattened when its tree or what is open changes.
        val visible = state.sections.map { section ->
            remember(section.tree, section.hiddenTree, section.openFolders, section.open, section.showHidden) {
                if (!section.open) return@remember emptyList<VisibleFolder<FolderItem>>() to emptyList()
                visibleFolders(section.tree, section.openFolders) to
                    if (section.showHidden) visibleFolders(section.hiddenTree, section.openFolders) else emptyList()
            }
        }
        val steps = visible.map { (rows, hidden) ->
            val step = rememberIndentStep(maxOf(rows.maxOfOrNull { it.depth } ?: 0, hidden.maxOfOrNull { it.depth } ?: 0))
            AccountRows(rows, hidden, step)
        }
        LazyColumn(Modifier.weight(1f).fillMaxWidth(), contentPadding = PaddingValues(top = 8.dp, bottom = 16.dp)) {
            item(key = "unified") {
                MenuRow(
                    title = stringResource(R.string.mail_unified),
                    icon = Symbols.Inbox,
                    count = state.unreadTotal,
                    selected = state.current == Mailbox.Unified,
                    onClick = actions::showUnified,
                )
            }
            state.promotions?.let { unread ->
                item(key = "promotions") {
                    MenuRow(
                        title = stringResource(R.string.promo_title),
                        icon = Symbols.Sell,
                        count = unread,
                        selected = state.current == Mailbox.Promotions,
                        onClick = actions::showPromotions,
                    )
                }
            }
            if (state.newsletters) {
                item(key = "newsletters") {
                    MenuRow(
                        title = stringResource(R.string.news_title),
                        icon = Symbols.Unsubscribe,
                        count = null,
                        selected = false,
                        onClick = actions::showNewsletters,
                    )
                }
            }
            item(key = "scheduled") {
                MenuRow(
                    title = stringResource(R.string.mailboxes_scheduled),
                    icon = Symbols.Schedule,
                    count = state.scheduled,
                    selected = false,
                    onClick = actions::showScheduled,
                )
            }
            when {
                state.loading -> item(key = "loading") { Progress() }
                state.failed -> item(key = "failed") {
                    EmptyState(stringResource(R.string.mailboxes_failed), Symbols.Warning, Modifier.fillMaxWidth(), retry = actions::retry)
                }
                else -> state.sections.forEachIndexed { i, section ->
                    account(section, state.current, steps[i], actions)
                }
            }
            if (state.labels.isNotEmpty()) {
                item(key = "labels") {
                    Text(
                        stringResource(R.string.mailboxes_labels),
                        style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.Medium),
                        color = colors.ink2,
                        modifier = Modifier.padding(start = 20.dp, end = 20.dp, top = 20.dp, bottom = 4.dp).semantics { heading() },
                    )
                }
                items(state.labels, key = { "label-${it.id}" }) { label ->
                    MenuRow(
                        title = label.name,
                        icon = Symbols.Sell,
                        count = null,
                        selected = (state.current as? Mailbox.Label)?.id == label.id,
                        onClick = { actions.showLabel(label.id, label.name) },
                    )
                }
            }
        }
        // The notice of a folder action is pinned under the list, behind a line. Réglages is on the Profil screen.
        Column(Modifier.fillMaxWidth().navigationBarsPadding()) {
            state.notice?.let { notice ->
                RowDivider()
                val failed = notice is MailboxesNotice.MarkReadFailed || notice is MailboxesNotice.FolderFailed
                Row(
                    Modifier.fillMaxWidth().background(colors.surface).padding(start = 16.dp, end = 8.dp).heightIn(min = 44.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        noticeText(notice),
                        style = TextStyle(fontSize = 14.sp),
                        color = if (failed) colors.warningInk else colors.ink,
                        modifier = Modifier.weight(1f).padding(vertical = 12.dp),
                    )
                    if (notice is MailboxesNotice.FolderMoved) {
                        Box(
                            Modifier.heightIn(min = 48.dp).clickable(role = Role.Button, onClick = actions::undoNotice).padding(horizontal = 8.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(stringResource(R.string.mail_cancel), style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium), color = colors.info)
                        }
                    }
                }
            }
        }
    }
}

/** The folder rows of one account as drawn: its tree, then its hidden folders when asked, and the indentation. */
private class AccountRows(val rows: List<VisibleFolder<FolderItem>>, val hidden: List<VisibleFolder<FolderItem>>, val step: Dp)

/** An account: its row and, when open, its folders, each a lazy item of its own. */
private fun LazyListScope.account(section: AccountSection, current: Mailbox, shown: AccountRows, actions: MailboxesActions) {
    val accountId = section.chip.id
    item(key = "account-$accountId") { AccountRow(section, actions) }
    if (!section.open || section.loading) return
    items(shown.rows, key = { "folder-$accountId-${it.node.path}" }) { FolderRow(it, shown.step, section, current, actions) }
    items(shown.hidden, key = { "hidden-$accountId-${it.node.path}" }) { FolderRow(it, shown.step, section, current, actions) }
    if (section.hidden.isNotEmpty()) {
        item(key = "hidden-toggle-$accountId") {
            Box(
                Modifier.fillMaxWidth().heightIn(min = 44.dp).clickable(role = Role.Button) { actions.toggleHidden(accountId) }
                    .padding(horizontal = 20.dp),
                contentAlignment = Alignment.CenterStart,
            ) {
                Text(
                    if (section.showHidden) stringResource(R.string.mailboxes_hide_hidden) else stringResource(R.string.mailboxes_hidden, section.hidden.size),
                    style = TextStyle(fontSize = 14.sp),
                    color = PlimailTheme.colors.ink2,
                )
            }
        }
    }
}

@Composable
private fun AccountRow(section: AccountSection, actions: MailboxesActions) {
    val colors = PlimailTheme.colors
    val state = expandedState(section.open)
    Column(Modifier.fillMaxWidth().padding(top = 8.dp)) {
        RowDivider()
        Row(
            Modifier.fillMaxWidth().heightIn(min = 52.dp)
                .clickable(role = Role.Button) { actions.toggleAccount(section.chip.id) }
                .semantics {
                    heading()
                    stateDescription = state
                }
                .padding(start = 22.dp, end = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(Modifier.size(12.dp).clip(CircleShape).background(Color(section.chip.color)))
            Text(
                section.email,
                style = TextStyle(fontSize = 16.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            if (section.error) {
                val label = stringResource(R.string.mailboxes_error)
                Box(Modifier.size(8.dp).clip(CircleShape).background(colors.warning).semantics { contentDescription = label })
            }
            if (section.loading) {
                CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = colors.ink2)
            } else if (!section.open && section.inboxUnread > 0) {
                // Open, the inbox row right under says it.
                Text(section.inboxUnread.toString(), style = TextStyle(fontSize = 13.sp), color = colors.ink2)
            }
            Row {
                if (section.open) {
                    val newFolder = stringResource(R.string.folder_new)
                    Box(
                        Modifier.size(44.dp).clickable(role = Role.Button) { actions.newFolder(section.chip.id, null) }
                            .semantics { contentDescription = newFolder },
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(Symbols.Add, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(20.dp))
                    }
                }
                Box(Modifier.width(48.dp).height(44.dp), contentAlignment = Alignment.Center) { Chevron(section.open) }
            }
        }
    }
}

@Composable
private fun FolderRow(row: VisibleFolder<FolderItem>, step: Dp, section: AccountSection, current: Mailbox, actions: MailboxesActions) {
    val accountId = section.chip.id
    val node = row.node
    val folder = node.value
    val expanded = node.path in section.openFolders
    val hasChildren = node.children.isNotEmpty()
    val opens = folder != null && folder.selectable
    var menu by remember { mutableStateOf(false) }
    Box {
        FolderTreeRow(
            name = when {
                folder != null -> menuTitle(folder.kind)
                node.path.equals("INBOX", ignoreCase = true) -> stringResource(R.string.mailboxes_inbox_short)
                else -> node.name
            },
            depth = row.depth,
            step = step,
            hasChildren = hasChildren,
            expanded = expanded,
            icon = folderIcon(folder?.kind ?: FolderKind.Other(node.name)),
            count = if (expanded && hasChildren) node.unread else node.total,
            selected = current == Mailbox.Folder(accountId, node.path),
            dimmed = !opens,
            enabled = folder != null || hasChildren,
            onClick = {
                if (opens) actions.showFolder(accountId, node.path) else if (hasChildren) actions.toggleFolder(accountId, node.path)
            },
            onToggle = { actions.toggleFolder(accountId, node.path) },
            onLongClick = if (folder != null) ({ menu = true }) else null,
        )
        if (folder == null) return@Box
        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }, containerColor = PlimailTheme.colors.surfaceRaised) {
            @Composable
            fun item(label: Int, icon: ImageVector, danger: Boolean = false, action: () -> Unit) {
                val tint = if (danger) PlimailTheme.colors.warningInk else PlimailTheme.colors.ink
                DropdownMenuItem(
                    text = { Text(stringResource(label), style = TextStyle(fontSize = 16.sp), color = tint) },
                    leadingIcon = { Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(22.dp)) },
                    onClick = {
                        menu = false
                        action()
                    },
                )
            }
            if (folder.selectable) item(R.string.mailboxes_mark_all_read, Symbols.Drafts) { actions.askMarkAllRead(accountId, folder) }
            item(R.string.folder_new_sub, Symbols.Add) { actions.newFolder(accountId, folder) }
            // INBOX and the special folders keep their place and their name: only the others can change.
            if (folder.own) {
                item(R.string.folder_rename, Symbols.Edit) { actions.askRename(accountId, folder) }
                item(R.string.folder_move, Symbols.DriveFileMove) { actions.askMove(accountId, folder) }
                item(R.string.folder_delete, Symbols.Delete, danger = true) { actions.askDelete(accountId, folder) }
            }
        }
    }
}

@Composable
private fun noticeText(notice: MailboxesNotice): String = when (notice) {
    is MailboxesNotice.MarkedRead -> stringResource(R.string.mailboxes_marked_read, folderLabel(notice.kind))
    MailboxesNotice.MarkReadFailed -> stringResource(R.string.mailboxes_mark_read_failed)
    is MailboxesNotice.FolderCreated -> stringResource(R.string.folder_done_created, notice.name)
    is MailboxesNotice.FolderDeleted -> stringResource(R.string.folder_done_deleted, folderLabel(notice.kind))
    is MailboxesNotice.FolderMoved -> stringResource(R.string.folder_done_moved, folderLabel(notice.kind))
    is MailboxesNotice.FolderFailed -> stringResource(
        when (notice.failure) {
            FolderFailure.Create -> R.string.folder_error_create
            FolderFailure.Rename -> R.string.folder_error_rename
            FolderFailure.Delete -> R.string.folder_error_delete
            FolderFailure.Move -> R.string.folder_error_move
            FolderFailure.Protected -> R.string.folder_error_protected
            FolderFailure.IntoItself -> R.string.folder_error_into_itself
            FolderFailure.Exists -> R.string.folder_error_exists
            FolderFailure.NoHierarchy -> R.string.folder_error_no_hierarchy
            FolderFailure.NotFound -> R.string.folder_error_not_found
            FolderFailure.Network -> R.string.mail_error_network
            FolderFailure.Offline -> R.string.mail_error_offline
        },
    )
}

/** The short names of the menu (« Réception », « Spam »); the list's title keeps the long ones. */
@Composable
private fun menuTitle(kind: FolderKind): String = when (kind) {
    FolderKind.Inbox -> stringResource(R.string.mailboxes_inbox_short)
    FolderKind.Archive -> stringResource(R.string.mailboxes_archive_short)
    FolderKind.Junk -> stringResource(R.string.mailboxes_junk_short)
    else -> folderLabel(kind)
}

private fun folderIcon(kind: FolderKind): ImageVector = when (kind) {
    FolderKind.Inbox -> Symbols.Inbox
    FolderKind.Drafts -> Symbols.EditSquare
    FolderKind.Sent -> Symbols.Send
    FolderKind.Archive -> Symbols.Archive
    FolderKind.Junk -> Symbols.Warning
    FolderKind.Trash -> Symbols.Delete
    is FolderKind.Other -> Symbols.Folder
}

/** A row of the menu (iOS `MenuRow`): 44 dp, the glyph, the name, the unread count; the open one on a rounded fill. */
@Composable
private fun MenuRow(
    title: String,
    icon: ImageVector,
    count: Int?,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val colors = PlimailTheme.colors
    Row(
        Modifier.padding(horizontal = 8.dp).fillMaxWidth().heightIn(min = 44.dp).clip(RoundedCornerShape(10.dp))
            .background(if (selected) colors.selected else Color.Transparent)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { this.selected = selected }
            .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(Modifier.width(20.dp), contentAlignment = Alignment.Center) {
            Icon(icon, contentDescription = null, tint = colors.ink, modifier = Modifier.size(21.dp))
        }
        Text(
            title,
            style = TextStyle(fontSize = 15.sp, fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal),
            color = colors.ink,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        if (count != null && count > 0) Text(count.toString(), style = TextStyle(fontSize = 13.sp), color = colors.ink2)
    }
}

@Composable
private fun Progress() {
    Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
        CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp, color = PlimailTheme.colors.ink2)
    }
}
