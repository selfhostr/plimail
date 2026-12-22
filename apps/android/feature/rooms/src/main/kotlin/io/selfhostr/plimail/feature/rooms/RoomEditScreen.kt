package io.selfhostr.plimail.feature.rooms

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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.EditorHeader
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.PlimailTextField
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.SecondaryButton
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.Symbols

internal interface RoomEditActions {
    fun close() {}
    fun onName(value: String) {}
    fun onAccess(value: RoomAccess) {}
    fun onLimit(value: String) {}
    fun onQuery(value: String) {}
    fun toggle(member: RoomMember) {}
    fun save() {}
    fun delete() {}
    fun retry() {}
}

@Composable
internal fun RoomEditRoute(onClose: () -> Unit, viewModel: RoomEditViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    LaunchedEffect(state.done) { if (state.done) onClose() }
    RoomEditScreen(
        state,
        object : RoomEditActions {
            override fun close() = onClose()
            override fun onName(value: String) = viewModel.onName(value)
            override fun onAccess(value: RoomAccess) = viewModel.onAccess(value)
            override fun onLimit(value: String) = viewModel.onLimit(value)
            override fun onQuery(value: String) = viewModel.onQuery(value)
            override fun toggle(member: RoomMember) = viewModel.toggle(member)
            override fun save() = viewModel.save()
            override fun delete() = viewModel.delete()
            override fun retry() = viewModel.load()
        },
    )
}

/** « Nouveau salon vocal » or « Modifier le salon »: name, access, members, limit; a deletion for a room being edited. */
@Composable
internal fun RoomEditScreen(state: RoomEditUiState, actions: RoomEditActions) {
    val colors = PlimailTheme.colors
    var confirmDelete by remember { mutableStateOf(false) }
    Surface(Modifier.fillMaxSize(), color = colors.canvas) {
        Column(Modifier.fillMaxSize().statusBarsPadding().imePadding()) {
            EditorHeader(
                onClose = actions::close,
                confirmIcon = Symbols.Check,
                confirmLabel = stringResource(R.string.rooms_save),
                canConfirm = state.canSave,
                busy = state.saving,
                onConfirm = actions::save,
                title = stringResource(if (state.editing) R.string.rooms_edit else R.string.rooms_new),
                closeLabel = stringResource(R.string.rooms_close),
            )
            if (state.loading) {
                Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(Modifier.size(28.dp), strokeWidth = 2.dp, color = colors.ink2)
                }
            } else {
                Form(state, actions, Modifier.weight(1f)) { confirmDelete = true }
            }
        }
    }
    if (confirmDelete) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text(stringResource(R.string.rooms_delete)) },
            text = { Text(stringResource(R.string.rooms_delete_confirm, state.cleanName)) },
            confirmButton = {
                TextButton(onClick = { confirmDelete = false; actions.delete() }) { Text(stringResource(R.string.rooms_delete), color = colors.warning) }
            },
            dismissButton = { TextButton(onClick = { confirmDelete = false }) { Text(stringResource(R.string.rooms_cancel)) } },
        )
    }
}

@Composable
private fun Form(state: RoomEditUiState, actions: RoomEditActions, modifier: Modifier, onDelete: () -> Unit) {
    val colors = PlimailTheme.colors
    LazyColumn(modifier.fillMaxWidth().testTag("roomForm"), contentPadding = androidx.compose.foundation.layout.PaddingValues(bottom = 24.dp)) {
        item(key = "name") {
            PlimailTextField(
                value = state.name,
                onValueChange = actions::onName,
                label = stringResource(R.string.rooms_name),
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                error = if (state.showErrors && state.nameInvalid) stringResource(R.string.rooms_name_required) else null,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                fieldModifier = Modifier.testTag("roomName"),
            )
        }
        item(key = "access") {
            Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(stringResource(R.string.rooms_access), style = TextStyle(fontSize = 13.sp), color = colors.ink2)
                AccessOption(RoomAccess.Org, state, actions, R.string.rooms_access_org, R.string.rooms_access_org_hint)
                AccessOption(RoomAccess.Members, state, actions, R.string.rooms_access_members, R.string.rooms_access_members_hint)
                AccessOption(RoomAccess.Hidden, state, actions, R.string.rooms_access_hidden, R.string.rooms_access_hidden_hint)
            }
        }
        if (state.access != RoomAccess.Org) {
            item(key = "members") {
                Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
                    Text(stringResource(R.string.rooms_members), style = TextStyle(fontSize = 13.sp), color = colors.ink2)
                    Box(
                        Modifier.fillMaxWidth().padding(top = 6.dp).heightIn(min = 48.dp).clip(RoundedCornerShape(12.dp)).background(colors.surface2).padding(horizontal = 14.dp),
                        contentAlignment = Alignment.CenterStart,
                    ) {
                        val hint = stringResource(R.string.rooms_members_search)
                        if (state.query.isEmpty()) Text(hint, style = TextStyle(fontSize = 15.sp), color = colors.ink3, maxLines = 1)
                        androidx.compose.foundation.text.BasicTextField(
                            value = state.query,
                            onValueChange = actions::onQuery,
                            singleLine = true,
                            textStyle = TextStyle(fontSize = 15.sp, color = colors.ink),
                            cursorBrush = androidx.compose.ui.graphics.SolidColor(colors.ink),
                            modifier = Modifier.fillMaxWidth().testTag("roomMemberSearch").semantics { contentDescription = hint },
                        )
                    }
                }
            }
            if (state.shown.isEmpty()) {
                item(key = "members:none") {
                    Text(stringResource(R.string.rooms_members_none), style = TextStyle(fontSize = 14.sp), color = colors.ink2, modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp))
                }
            }
            items(state.shown, key = { "m:" + it.id }) { member -> MemberRow(member, member.id in state.picked) { actions.toggle(member) } }
        }
        item(key = "limit") {
            Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
                PlimailTextField(
                    value = state.limitText,
                    onValueChange = actions::onLimit,
                    label = stringResource(R.string.rooms_limit),
                    error = if (state.limitInvalid) stringResource(R.string.rooms_limit_invalid) else null,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Done),
                    fieldModifier = Modifier.testTag("roomLimit"),
                )
                FootNote(stringResource(R.string.rooms_limit_help), Modifier.padding(top = 6.dp))
            }
        }
        state.error?.let { error ->
            item(key = "error") {
                Text(
                    stringResource(error.message),
                    style = TextStyle(fontSize = 14.sp),
                    color = colors.warningInk,
                    modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp).testTag("roomError"),
                )
            }
        }
        if (state.editing && state.canManage) {
            item(key = "delete") {
                SecondaryButton(
                    stringResource(R.string.rooms_delete),
                    onClick = onDelete,
                    enabled = !state.saving,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp).testTag("roomDelete"),
                )
            }
        }
    }
}

@Composable
private fun AccessOption(value: RoomAccess, state: RoomEditUiState, actions: RoomEditActions, title: Int, hint: Int) {
    val colors = PlimailTheme.colors
    val chosen = state.access == value
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(if (chosen) colors.selected else colors.surface)
            .clickable(role = Role.RadioButton) { actions.onAccess(value) }.padding(horizontal = 14.dp, vertical = 10.dp)
            .semantics { selected = chosen }.testTag("access-${value.wire}"),
        horizontalArrangement = Arrangement.spacedBy(Space.s6),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            Modifier.size(22.dp).clip(CircleShape).then(if (chosen) Modifier.background(colors.info) else Modifier.border(1.5.dp, colors.lineStrong, CircleShape)),
            contentAlignment = Alignment.Center,
        ) { if (chosen) Icon(Symbols.Check, contentDescription = null, tint = colors.onPrimary, modifier = Modifier.size(14.dp)) }
        Column(Modifier.weight(1f)) {
            Text(stringResource(title), style = TextStyle(fontSize = 16.sp, fontWeight = FontWeight.Medium), color = colors.ink)
            Text(stringResource(hint), style = TextStyle(fontSize = 13.sp), color = colors.ink2)
        }
    }
}

@Composable
private fun MemberRow(member: RoomMember, picked: Boolean, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    val label = stringResource(R.string.rooms_member_pick, member.label)
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Checkbox, onClick = onClick).padding(horizontal = 16.dp).heightIn(min = 56.dp)
            .semantics { selected = picked; contentDescription = label }.testTag("pick-${member.id}"),
        horizontalArrangement = Arrangement.spacedBy(Space.s6),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RoomAvatar(member.label, size = 36.dp)
        Column(Modifier.weight(1f)) {
            Text(member.label, style = TextStyle(fontSize = 15.sp), color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
            member.username.takeIf { it.isNotBlank() && it != member.label }?.let {
                Text(it, style = TextStyle(fontSize = 13.sp), color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        Box(
            Modifier.size(24.dp).clip(CircleShape).then(if (picked) Modifier.background(colors.info) else Modifier.border(1.5.dp, colors.lineStrong, CircleShape)),
            contentAlignment = Alignment.Center,
        ) { if (picked) Icon(Symbols.Check, contentDescription = null, tint = colors.onPrimary, modifier = Modifier.size(16.dp)) }
    }
}
