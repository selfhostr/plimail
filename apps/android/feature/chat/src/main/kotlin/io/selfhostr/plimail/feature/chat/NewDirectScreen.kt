package io.selfhostr.plimail.feature.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.Symbols

internal interface NewDirectActions {
    fun close() {}
    fun onQuery(value: String) {}
    fun open(member: ChatMember) {}
    fun retry() {}
}

@Composable
internal fun NewDirectRoute(onClose: () -> Unit, onOpened: (ChatConversation) -> Unit, viewModel: NewDirectViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    LaunchedEffect(state.opened) {
        val conversation = state.opened ?: return@LaunchedEffect
        viewModel.openedHandled()
        onOpened(conversation)
    }
    NewDirectScreen(
        state,
        object : NewDirectActions {
            override fun close() = onClose()
            override fun onQuery(value: String) = viewModel.onQuery(value)
            override fun open(member: ChatMember) = viewModel.open(member)
            override fun retry() = viewModel.retry()
        },
    )
}

/** « Nouveau message » (iOS `NewDirectView`): the people of the organisation, a field to narrow them, a tap opens the conversation. */
@Composable
internal fun NewDirectScreen(state: NewDirectUiState, actions: NewDirectActions) {
    val colors = PlimailTheme.colors
    Surface(Modifier.fillMaxSize(), color = colors.canvas) {
        Column(Modifier.fillMaxSize().statusBarsPadding().imePadding()) {
            Row(Modifier.fillMaxWidth().padding(start = 4.dp, end = 16.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                val close = stringResource(R.string.chat_close)
                Box(
                    Modifier.size(Size.touch).clickable(role = Role.Button, onClick = actions::close).semantics { contentDescription = close }
                        .testTag("closeNewChat"),
                    contentAlignment = Alignment.Center,
                ) { Icon(Symbols.Close, contentDescription = null, tint = colors.ink, modifier = Modifier.size(24.dp)) }
                Text(
                    stringResource(R.string.chat_new_title),
                    style = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    modifier = Modifier.padding(start = Space.s6).semantics { heading() },
                )
            }
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp).height(48.dp).clip(RoundedCornerShape(24.dp)).background(colors.surface2),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.size(48.dp), contentAlignment = Alignment.Center) {
                    Icon(Symbols.Search, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(22.dp))
                }
                val prompt = stringResource(R.string.chat_new_search)
                Box(Modifier.weight(1f).padding(end = 16.dp), contentAlignment = Alignment.CenterStart) {
                    if (state.query.isEmpty()) Text(prompt, style = TextStyle(fontSize = 16.sp), color = colors.ink2, maxLines = 1)
                    BasicTextField(
                        value = state.query,
                        onValueChange = actions::onQuery,
                        singleLine = true,
                        textStyle = TextStyle(fontSize = 16.sp, color = colors.ink),
                        cursorBrush = SolidColor(colors.ink),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search, autoCorrectEnabled = false),
                        modifier = Modifier.fillMaxWidth().testTag("newChatSearch").semantics { contentDescription = prompt },
                    )
                }
            }
            Box(Modifier.weight(1f).fillMaxWidth().padding(top = 8.dp)) {
                when {
                    state.error != null && state.people.isEmpty() ->
                        ChatEmpty(stringResource(state.error.message), Symbols.Warning, retry = actions::retry)
                    state.loading -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(Modifier.size(28.dp), strokeWidth = 2.dp, color = colors.ink2)
                    }
                    state.people.isEmpty() -> ChatEmpty(stringResource(R.string.chat_new_none), Symbols.Group)
                    state.shown.isEmpty() -> ChatEmpty(stringResource(R.string.chat_new_no_match), Symbols.Search)
                    else -> LazyColumn(Modifier.fillMaxSize()) {
                        val shown = state.shown
                        items(shown, key = { it.id }) { member -> PersonRow(member, state.opening == member.id, last = member == shown.last()) { actions.open(member) } }
                    }
                }
                state.error?.takeIf { state.people.isNotEmpty() }?.let { ChatNotice(stringResource(it.message), Modifier.align(Alignment.BottomCenter)) }
            }
        }
    }
}

@Composable
private fun PersonRow(member: ChatMember, opening: Boolean, last: Boolean, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).padding(start = 16.dp, end = 20.dp).testTag("person-${member.id}"),
        horizontalArrangement = Arrangement.spacedBy(Space.s6),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ChatAvatar(initialOf(member.label), size = 40)
        Box(Modifier.weight(1f).heightIn(min = 60.dp), contentAlignment = Alignment.CenterStart) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s6)) {
                Column(Modifier.weight(1f)) {
                    Text(member.label, style = TextStyle(fontSize = 15.sp), color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (member.label != member.username) {
                        Text(member.username, style = TextStyle(fontSize = 13.sp), color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                if (opening) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = colors.ink2)
            }
            if (!last) RowDivider(Modifier.align(Alignment.BottomCenter))
        }
    }
}
