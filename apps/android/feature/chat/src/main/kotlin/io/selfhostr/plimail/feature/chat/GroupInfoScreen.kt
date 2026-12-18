package io.selfhostr.plimail.feature.chat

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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.Symbols
import java.time.Instant

internal interface GroupInfoActions {
    fun back() {}
    fun onName(value: String) {}
    fun rename() {}
    fun onQuery(value: String) {}
    fun add(member: ChatMember) {}
    fun remove(member: ChatMember) {}
    fun delete() {}
    fun retry() {}
    fun dismissError() {}
}

/** [onRenamed]: the group has a new name, which the thread under this page shows on return; [onDeleted]: leave both. */
@Composable
internal fun GroupInfoRoute(
    onBack: () -> Unit,
    onRenamed: (String) -> Unit,
    onDeleted: () -> Unit,
    viewModel: GroupInfoViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val initial = remember { state.savedName }
    LaunchedEffect(state.savedName) { if (state.savedName != initial) onRenamed(state.savedName) }
    LaunchedEffect(state.deleted) { if (state.deleted) onDeleted() }
    CompositionLocalProvider(LocalChatMedia provides viewModel.media) {
        GroupInfoScreen(
            state,
            object : GroupInfoActions {
                override fun back() = onBack()
                override fun onName(value: String) = viewModel.onName(value)
                override fun rename() = viewModel.rename()
                override fun onQuery(value: String) = viewModel.onQuery(value)
                override fun add(member: ChatMember) = viewModel.add(member)
                override fun remove(member: ChatMember) = viewModel.remove(member)
                override fun delete() = viewModel.delete()
                override fun retry() = viewModel.retry()
                override fun dismissError() = viewModel.dismissError()
            },
        )
    }
}

/**
 * A group's page: its name (a field for its creator or an organisation admin), its members (each with a remove button for
 * them), the people of the organisation who are not in it (a tap adds), and « Supprimer le groupe ».
 */
@Composable
internal fun GroupInfoScreen(state: GroupInfoUiState, actions: GroupInfoActions) {
    val colors = PlimailTheme.colors
    var confirming by remember { mutableStateOf(false) }
    val now = remember(state.members) { Instant.now() }
    Surface(Modifier.fillMaxSize(), color = colors.canvas) {
        Column(Modifier.fillMaxSize().statusBarsPadding().imePadding().testTag("groupInfo")) {
            Row(Modifier.padding(start = 4.dp, end = 16.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                val back = stringResource(R.string.chat_back)
                Box(
                    Modifier.size(Size.touch).clickable(role = Role.Button, onClick = actions::back).semantics { contentDescription = back }.testTag("groupBack"),
                    contentAlignment = Alignment.Center,
                ) { Icon(Symbols.ArrowBack, contentDescription = null, tint = colors.ink, modifier = Modifier.size(24.dp)) }
                Text(
                    stringResource(R.string.chat_group_info),
                    style = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    modifier = Modifier.padding(start = Space.s2).semantics { heading() },
                )
            }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                when {
                    state.loading -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(Modifier.size(28.dp), strokeWidth = 2.dp, color = colors.ink2)
                    }
                    state.error != null && state.members.isEmpty() -> ChatEmpty(stringResource(state.error.message), Symbols.Warning, retry = actions::retry)
                    else -> LazyColumn(Modifier.fillMaxSize()) {
                        item(key = "name") { NameRow(state, actions) }
                        item(key = "members-title") { SectionLabel(stringResource(R.string.chat_group_members_count, state.members.size)) }
                        items(state.members, key = { "m-${it.id}" }) { member ->
                            MemberRow(member, now, action = if (state.canManage && member.id != state.myId) Symbols.Close else null, actionLabel = stringResource(R.string.chat_group_remove, member.label), tag = "member-${member.id}", enabled = !state.busy) {
                                actions.remove(member)
                            }
                        }
                        if (state.canManage && state.others.isNotEmpty()) {
                            item(key = "add-title") {
                                Column {
                                    SectionLabel(stringResource(R.string.chat_group_add_title))
                                    SearchField(state.query, stringResource(R.string.chat_new_search), "groupInfoSearch", actions::onQuery)
                                }
                            }
                            items(state.shownOthers, key = { "o-${it.id}" }) { member ->
                                MemberRow(member, now, action = Symbols.Add, actionLabel = stringResource(R.string.chat_group_pick, member.label), tag = "other-${member.id}", enabled = !state.busy) {
                                    actions.add(member)
                                }
                            }
                        }
                        if (state.canManage) {
                            item(key = "delete") {
                                Row(
                                    Modifier.fillMaxWidth().padding(top = Space.s8).heightIn(min = 56.dp).clickable(role = Role.Button) { confirming = true }
                                        .padding(horizontal = 20.dp).testTag("groupDelete"),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(Space.s6),
                                ) {
                                    Icon(Symbols.Delete, contentDescription = null, tint = colors.warningInk, modifier = Modifier.size(22.dp))
                                    Text(stringResource(R.string.chat_group_delete), style = TextStyle(fontSize = 16.sp), color = colors.warningInk)
                                }
                            }
                        } else if (!state.loading) {
                            item(key = "readonly") {
                                Text(
                                    stringResource(R.string.chat_group_readonly),
                                    style = TextStyle(fontSize = 13.sp),
                                    color = colors.ink2,
                                    modifier = Modifier.padding(horizontal = 20.dp, vertical = Space.s8).testTag("groupReadonly"),
                                )
                            }
                        }
                    }
                }
                state.error?.takeIf { state.members.isNotEmpty() }?.let { ChatNotice(stringResource(it.message), Modifier.align(Alignment.BottomCenter)) }
            }
        }
    }
    if (confirming) {
        AlertDialog(
            onDismissRequest = { confirming = false },
            title = { Text(stringResource(R.string.chat_group_delete_title)) },
            text = { Text(stringResource(R.string.chat_group_delete_body, state.savedName)) },
            confirmButton = {
                TextButton(onClick = { confirming = false; actions.delete() }, modifier = Modifier.testTag("groupDeleteConfirm")) {
                    Text(stringResource(R.string.chat_group_delete), color = colors.warningInk)
                }
            },
            dismissButton = { TextButton(onClick = { confirming = false }) { Text(stringResource(R.string.chat_cancel)) } },
        )
    }
}

@Composable
private fun SectionLabel(text: String) {
    Text(
        text,
        style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.Medium),
        color = PlimailTheme.colors.ink2,
        modifier = Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, top = 18.dp, bottom = 6.dp).semantics { heading() },
    )
}

/** The name: a field with a check when the user manages the group, plain text for the others. */
@Composable
private fun NameRow(state: GroupInfoUiState, actions: GroupInfoActions) {
    val colors = PlimailTheme.colors
    if (!state.canManage) {
        Text(
            state.savedName.ifEmpty { state.name },
            style = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.SemiBold),
            color = colors.ink,
            modifier = Modifier.padding(horizontal = 20.dp, vertical = Space.s4).testTag("groupNameText"),
        )
        return
    }
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        val hint = stringResource(R.string.chat_group_name)
        Box(
            Modifier.weight(1f).heightIn(min = 48.dp).clip(RoundedCornerShape(24.dp)).background(colors.surface2).padding(horizontal = 18.dp),
            contentAlignment = Alignment.CenterStart,
        ) {
            if (state.name.isEmpty()) Text(hint, style = TextStyle(fontSize = 16.sp), color = colors.ink2, maxLines = 1)
            BasicTextField(
                value = state.name,
                onValueChange = actions::onName,
                singleLine = true,
                textStyle = TextStyle(fontSize = 16.sp, color = colors.ink),
                cursorBrush = SolidColor(colors.ink),
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { actions.rename() }),
                modifier = Modifier.fillMaxWidth().testTag("groupInfoName").semantics { contentDescription = hint },
            )
        }
        val save = stringResource(R.string.chat_group_rename)
        Box(
            Modifier.size(Size.touch).clickable(enabled = state.canRename, role = Role.Button, onClick = actions::rename).semantics { contentDescription = save }
                .testTag("groupRename"),
            contentAlignment = Alignment.Center,
        ) {
            if (state.busy) {
                CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = colors.ink2)
            } else {
                Icon(Symbols.Check, contentDescription = null, tint = if (state.canRename) colors.info else colors.ink3, modifier = Modifier.size(24.dp))
            }
        }
    }
}

@Composable
private fun MemberRow(
    member: ChatMember,
    now: Instant,
    action: androidx.compose.ui.graphics.vector.ImageVector?,
    actionLabel: String,
    tag: String,
    enabled: Boolean,
    onAction: () -> Unit,
) {
    val colors = PlimailTheme.colors
    Row(
        Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp).testTag(tag),
        horizontalArrangement = Arrangement.spacedBy(Space.s6),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ChatAvatar(initialOf(member.label), size = 40, photoPath = member.photoUrl, status = member.presence)
        Column(Modifier.weight(1f).heightIn(min = 60.dp).padding(vertical = Space.s2), verticalArrangement = Arrangement.Center) {
            Text(member.label, style = TextStyle(fontSize = 15.sp), color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
            (member.subtitle(now) ?: member.username.takeIf { it != member.label })?.let {
                Text(it, style = TextStyle(fontSize = 13.sp), color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        if (action != null) {
            Box(
                Modifier.size(Size.touch).clickable(enabled = enabled, role = Role.Button, onClick = onAction).semantics { contentDescription = actionLabel }
                    .testTag("$tag-action"),
                contentAlignment = Alignment.Center,
            ) { Icon(action, contentDescription = null, tint = if (enabled) colors.ink2 else colors.ink3, modifier = Modifier.size(22.dp)) }
        }
    }
}
