package io.selfhostr.plimail.feature.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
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
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.AvatarRow
import io.selfhostr.plimail.core.designsystem.EditorHeader
import io.selfhostr.plimail.core.designsystem.OnAccent
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.Symbols

internal interface NewGroupActions {
    fun close() {}
    fun onName(value: String) {}
    fun onQuery(value: String) {}
    fun toggle(member: ChatMember) {}
    fun create() {}
    fun retry() {}
}

@Composable
internal fun NewGroupRoute(onClose: () -> Unit, onCreated: (ChatTeam) -> Unit, viewModel: NewGroupViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    LaunchedEffect(state.created) {
        val team = state.created ?: return@LaunchedEffect
        viewModel.createdHandled()
        onCreated(team)
    }
    CompositionLocalProvider(LocalChatMedia provides viewModel.media) {
        NewGroupScreen(
            state,
            object : NewGroupActions {
                override fun close() = onClose()
                override fun onName(value: String) = viewModel.onName(value)
                override fun onQuery(value: String) = viewModel.onQuery(value)
                override fun toggle(member: ChatMember) = viewModel.toggle(member)
                override fun create() = viewModel.create()
                override fun retry() = viewModel.retry()
            },
        )
    }
}

/**
 * « Nouveau groupe »: a name, then the people of the organisation picked from a list that a search narrows, each pick
 * shown as a chip that a tap removes. « Créer » (the check of the header) opens the group's conversation.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun NewGroupScreen(state: NewGroupUiState, actions: NewGroupActions) {
    val colors = PlimailTheme.colors
    Surface(Modifier.fillMaxSize(), color = colors.canvas) {
        Column(Modifier.fillMaxSize().statusBarsPadding().imePadding()) {
            val create = stringResource(R.string.chat_group_create)
            EditorHeader(
                onClose = actions::close,
                confirmIcon = Symbols.Check,
                confirmLabel = create,
                canConfirm = state.canCreate,
                busy = state.creating,
                onConfirm = actions::create,
                title = stringResource(R.string.chat_group_title),
                closeLabel = stringResource(R.string.chat_close),
            )
            Box(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).height(48.dp).clip(RoundedCornerShape(24.dp)).background(colors.surface2)
                    .padding(horizontal = 18.dp),
                contentAlignment = Alignment.CenterStart,
            ) {
                val hint = stringResource(R.string.chat_group_name)
                if (state.name.isEmpty()) Text(hint, style = TextStyle(fontSize = 16.sp), color = colors.ink2, maxLines = 1)
                BasicTextField(
                    value = state.name,
                    onValueChange = actions::onName,
                    singleLine = true,
                    textStyle = TextStyle(fontSize = 16.sp, color = colors.ink),
                    cursorBrush = SolidColor(colors.ink),
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Next),
                    modifier = Modifier.fillMaxWidth().testTag("groupName").semantics { contentDescription = hint },
                )
            }
            if (state.chips.isNotEmpty()) {
                FlowRow(
                    Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag("groupChips"),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) { state.chips.forEach { Chip(it, actions) } }
            }
            SearchField(state.query, stringResource(R.string.chat_new_search), "groupSearch", actions::onQuery)
            Box(Modifier.weight(1f).fillMaxWidth().padding(top = 8.dp)) {
                when {
                    state.error != null && state.people.isEmpty() ->
                        ChatEmpty(stringResource(state.error.message), Symbols.Warning, retry = actions::retry)
                    state.loading -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(Modifier.size(28.dp), strokeWidth = 2.dp, color = colors.ink2)
                    }
                    state.people.isEmpty() -> ChatEmpty(stringResource(R.string.chat_new_none), Symbols.Person)
                    state.shown.isEmpty() -> ChatEmpty(stringResource(R.string.chat_new_no_match), Symbols.Search)
                    else -> LazyColumn(Modifier.fillMaxSize()) {
                        val shown = state.shown
                        items(shown, key = { it.id }) { member ->
                            PickRow(member, member.id in state.picked, last = member == shown.last(), state.photos[member.id], state.presence[member.id]) {
                                actions.toggle(member)
                            }
                        }
                    }
                }
                state.error?.takeIf { state.people.isNotEmpty() }?.let { ChatNotice(stringResource(it.message), Modifier.align(Alignment.BottomCenter)) }
            }
        }
    }
}

@Composable
private fun Chip(member: ChatMember, actions: NewGroupActions) {
    val colors = PlimailTheme.colors
    val remove = stringResource(R.string.chat_group_remove, member.label)
    Row(
        Modifier.heightIn(min = 36.dp).clip(CircleShape).background(colors.selected).clickable(role = Role.Button, onClickLabel = remove) { actions.toggle(member) }
            .semantics { contentDescription = remove }.padding(start = 12.dp, end = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text(member.label, style = TextStyle(fontSize = 14.sp), color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 200.dp))
        Icon(Symbols.Close, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(16.dp))
    }
}

@Composable
private fun PickRow(member: ChatMember, picked: Boolean, last: Boolean, photo: String?, status: ChatStatus?, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    val label = stringResource(R.string.chat_group_pick, member.label)
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Checkbox, onClick = onClick).padding(start = AvatarRow.start, end = 20.dp)
            .semantics { selected = picked; contentDescription = label }.testTag("pick-${member.id}"),
        horizontalArrangement = Arrangement.spacedBy(AvatarRow.gap),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ChatAvatar(initialOf(member.label), size = AvatarRow.avatar.value.toInt(), photoPath = photo, status = status, userId = member.id)
        Box(Modifier.weight(1f).heightIn(min = 60.dp), contentAlignment = Alignment.CenterStart) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s6)) {
                Column(Modifier.weight(1f)) {
                    Text(member.label, style = TextStyle(fontSize = 15.sp), color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    member.username.takeIf { it != member.label }?.let {
                        Text(it, style = TextStyle(fontSize = 13.sp), color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                Box(
                    Modifier.size(24.dp).clip(CircleShape).then(
                        if (picked) Modifier.background(colors.info) else Modifier.border(1.5.dp, colors.lineStrong, CircleShape),
                    ),
                    contentAlignment = Alignment.Center,
                ) { if (picked) Icon(Symbols.Check, contentDescription = null, tint = OnAccent, modifier = Modifier.size(16.dp)) }
            }
            if (!last) RowDivider(Modifier.align(Alignment.BottomCenter))
        }
    }
}
