package io.selfhostr.plimail.feature.contacts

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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.MainTab
import io.selfhostr.plimail.core.designsystem.MainTabBar
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Radius
import io.selfhostr.plimail.core.designsystem.Space

interface ContactsListActions {
    fun onQuery(value: String) {}
    fun onFilter(filter: ContactFilter) {}
    fun open(contact: ContactSummary) {}
    fun create() {}
    fun retry() {}
}

@Composable
fun ContactsListRoute(
    onOpen: (ContactSummary) -> Unit,
    onCreate: (ContactSource) -> Unit,
    onTab: (MainTab) -> Unit = {},
    viewModel: ContactsListViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    ContactsListScreen(
        state,
        object : ContactsListActions {
            override fun onQuery(value: String) = viewModel.onQuery(value)
            override fun onFilter(filter: ContactFilter) = viewModel.onFilter(filter)
            override fun open(contact: ContactSummary) = onOpen(contact)
            override fun create() {
                // A new contact goes where the user looks, unless that book is read-only.
                val f = viewModel.state.value.filter
                onCreate(if (f is ContactFilter.InBook && !f.book.readOnly) f.source else ContactSource.Local)
            }
            override fun retry() = viewModel.retry()
        },
        onTab,
    )
}

/** docs/design/mobile/Contacts.dc.html: title and "+", search, filter chips, then the list by letter. */
@Composable
fun ContactsListScreen(state: ContactsListUiState, actions: ContactsListActions, onTab: (MainTab) -> Unit = {}) {
    val colors = PlimailTheme.colors
    Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(modifier = Modifier.fillMaxSize().statusBarsPadding()) {
            Column(
                modifier = Modifier.padding(start = Space.s8, end = Space.s8, top = Space.s6, bottom = Space.s4),
                verticalArrangement = Arrangement.spacedBy(Space.s6),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        stringResource(R.string.contacts_title),
                        modifier = Modifier.weight(1f).semantics { heading() },
                        style = TextStyle(fontSize = 30.sp, fontWeight = FontWeight.SemiBold),
                        color = colors.ink,
                    )
                    IconButton(onClick = actions::create, modifier = Modifier.size(Size.touch)) {
                        Icon(ContactsIcons.Add, contentDescription = stringResource(R.string.contacts_new), modifier = Modifier.size(22.dp), tint = colors.ink)
                    }
                }
                SearchField(state, actions)
                FilterChips(state, actions)
            }
            Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                when {
                    state.error != null && state.groups.isEmpty() -> Message(stringResource(state.error.message), retry = actions::retry)
                    state.loading && state.groups.isEmpty() -> CircularProgressIndicator(modifier = Modifier.align(Alignment.Center).size(28.dp), strokeWidth = 2.dp)
                    state.empty -> Message(
                        stringResource(if (state.query.isBlank()) R.string.contacts_empty else R.string.contacts_no_match),
                    )
                    else -> ContactList(state, actions)
                }
            }
            MainTabBar(selected = MainTab.Contacts, onSelect = onTab)
        }
    }
}

@Composable
private fun SearchField(state: ContactsListUiState, actions: ContactsListActions) {
    val colors = PlimailTheme.colors
    val label = stringResource(R.string.contacts_search)
    Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = Size.touch).clip(RoundedCornerShape(Radius.field)).background(colors.surface2).padding(horizontal = Space.s6),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.s4),
    ) {
        Icon(ContactsIcons.Search, contentDescription = null, modifier = Modifier.size(16.dp), tint = colors.ink2)
        Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
            if (state.query.isEmpty()) {
                Text(
                    if (state.total > 0) pluralStringResource(R.plurals.contacts_search_count, state.total, state.total) else label,
                    style = TextStyle(fontSize = FontSize.lg),
                    color = colors.ink2,
                    maxLines = 1,
                )
            }
            BasicTextField(
                value = state.query,
                onValueChange = actions::onQuery,
                singleLine = true,
                textStyle = TextStyle(fontSize = FontSize.lg, color = colors.ink),
                cursorBrush = SolidColor(colors.ink),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                modifier = Modifier.fillMaxWidth().heightIn(min = Size.touch).semantics { contentDescription = label },
            )
        }
        if (state.query.isNotEmpty()) {
            IconButton(onClick = { actions.onQuery("") }, modifier = Modifier.size(Size.touch)) {
                Icon(ContactsIcons.Remove, contentDescription = stringResource(R.string.contacts_search_clear), modifier = Modifier.size(16.dp), tint = colors.ink2)
            }
        }
    }
}

@Composable
private fun FilterChips(state: ContactsListUiState, actions: ContactsListActions) {
    val fixed = listOf(
        ContactFilter.All to stringResource(R.string.contacts_filter_all),
        ContactFilter.Saved to stringResource(R.string.contacts_filter_saved),
        ContactFilter.Collected to stringResource(R.string.contacts_filter_collected),
    )
    val chips = fixed + state.books.map { ContactFilter.InBook(it) to it.name }
    LazyRow(horizontalArrangement = Arrangement.spacedBy(Space.s4)) {
        items(chips, key = { (f, _) -> if (f is ContactFilter.InBook) "book:${f.book.id}" else f.toString() }) { (filter, label) ->
            Chip(label, selected = filter == state.filter || (filter is ContactFilter.InBook && (state.filter as? ContactFilter.InBook)?.book?.id == filter.book.id)) {
                actions.onFilter(filter)
            }
        }
    }
}

@Composable
private fun Chip(label: String, selected: Boolean, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    // 30 high as drawn, in a 44 touch target.
    Box(
        modifier = Modifier.heightIn(min = Size.touch).clickable(role = Role.Tab, onClick = onClick).semantics { this.selected = selected },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier.height(30.dp).clip(RoundedCornerShape(15.dp))
                .background(if (selected) colors.ink else colors.surface2)
                .padding(horizontal = Space.s6),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                label,
                style = TextStyle(fontSize = FontSize.md, fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal),
                color = if (selected) colors.canvas else colors.ink,
                maxLines = 1,
            )
        }
    }
}

@Composable
private fun ContactList(state: ContactsListUiState, actions: ContactsListActions) {
    val colors = PlimailTheme.colors
    LazyColumn(modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = Space.s12)) {
        state.groups.forEach { (letter, people) ->
            item(key = "h:$letter") {
                Text(
                    letter,
                    modifier = Modifier.padding(start = Space.s8, end = Space.s8, top = Space.s5, bottom = Space.s2).semantics { heading() },
                    style = TextStyle(fontSize = FontSize.md, fontWeight = FontWeight.SemiBold),
                    color = colors.ink2,
                )
            }
            items(people, key = { "${it.source.key}:${it.id}" }) { ContactRow(it) { actions.open(it) } }
        }
        if (state.truncated) {
            item(key = "truncated") {
                FootNote(
                    stringResource(R.string.contacts_truncated),
                    modifier = Modifier.padding(horizontal = Space.s8, vertical = Space.s6),
                )
            }
        }
    }
}

@Composable
private fun ContactRow(contact: ContactSummary, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth().clickable(onClick = onClick).padding(start = Space.s8, end = Space.s8, top = Space.s5),
        horizontalArrangement = Arrangement.spacedBy(Space.s6),
    ) {
        Avatar(contact.initial, size = 40)
        Column(modifier = Modifier.weight(1f)) {
            Column(modifier = Modifier.padding(bottom = Space.s5), verticalArrangement = Arrangement.spacedBy(Space.s1)) {
                Text(contact.name, style = TextStyle(fontSize = FontSize.lg), color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                val second = contact.email ?: contact.organization
                if (second != null && second != contact.name) {
                    Text(second, style = TextStyle(fontSize = FontSize.md), color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            HorizontalDivider(color = colors.line, thickness = 1.dp)
        }
    }
}

/** The round initial of a contact (`selected` background, as in the mockup). */
@Composable
internal fun Avatar(initial: String, size: Int, fontSize: Int = 15) {
    Box(
        modifier = Modifier.size(size.dp).clip(CircleShape).background(PlimailTheme.colors.selected),
        contentAlignment = Alignment.Center,
    ) {
        Text(initial, style = TextStyle(fontSize = fontSize.sp, fontWeight = FontWeight.SemiBold), color = PlimailTheme.colors.ink)
    }
}

@Composable
private fun Message(text: String, retry: (() -> Unit)? = null) {
    Column(
        modifier = Modifier.fillMaxSize().padding(Space.s12),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(Space.s4, Alignment.CenterVertically),
    ) {
        FootNote(text, center = true)
        if (retry != null) TextButton(onClick = retry) { Text(stringResource(R.string.contacts_retry)) }
    }
}
