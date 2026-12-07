package io.selfhostr.plimail.feature.contacts

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.PlimailTextField
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Radius
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space

interface ContactEditActions {
    fun edit(change: (ContactDraft) -> ContactDraft) {}
    fun onTarget(target: ContactSource) {}
    fun addEmail() {}
    fun addPhone() {}
    fun removeEmail(index: Int) {}
    fun removePhone(index: Int) {}
    fun save() {}
    fun cancel() {}
}

@Composable
fun ContactEditRoute(onDone: () -> Unit, viewModel: ContactEditViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    LaunchedEffect(state.saved) { if (state.saved != null) onDone() }
    ContactEditScreen(
        state,
        object : ContactEditActions {
            override fun edit(change: (ContactDraft) -> ContactDraft) = viewModel.edit(change)
            override fun onTarget(target: ContactSource) = viewModel.onTarget(target)
            override fun addEmail() = viewModel.addEmail()
            override fun addPhone() = viewModel.addPhone()
            override fun removeEmail(index: Int) = viewModel.removeEmail(index)
            override fun removePhone(index: Int) = viewModel.removePhone(index)
            override fun save() = viewModel.save()
            override fun cancel() = onDone()
        },
    )
}

/** "Nouveau contact" or "Modifier le contact": a form in the style of the sign-in fields. */
@Composable
fun ContactEditScreen(state: ContactEditUiState, actions: ContactEditActions) {
    val colors = PlimailTheme.colors
    Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(modifier = Modifier.fillMaxSize().statusBarsPadding().imePadding()) {
            Row(
                modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(horizontal = Space.s4),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TextButton(onClick = actions::cancel, modifier = Modifier.heightIn(min = Size.touch)) {
                    Text(stringResource(R.string.contacts_cancel), color = colors.ink2, style = TextStyle(fontSize = FontSize.input))
                }
                Text(
                    stringResource(if (state.isNew) R.string.contacts_new else R.string.contacts_edit_title),
                    modifier = Modifier.weight(1f).semantics { heading() },
                    style = TextStyle(fontSize = FontSize.navTitle, fontWeight = FontWeight.SemiBold, textAlign = androidx.compose.ui.text.style.TextAlign.Center),
                    color = colors.ink,
                )
                Box(contentAlignment = Alignment.Center) {
                    TextButton(onClick = actions::save, enabled = !state.saving && !state.loading, modifier = Modifier.heightIn(min = Size.touch)) {
                        if (state.saving) {
                            CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                        } else {
                            Text(stringResource(R.string.contacts_save), color = colors.info, style = TextStyle(fontSize = FontSize.input, fontWeight = FontWeight.SemiBold))
                        }
                    }
                }
            }
            if (state.loading) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(modifier = Modifier.size(28.dp), strokeWidth = 2.dp)
                }
                return@Column
            }
            Form(state, actions)
        }
    }
}

@Composable
private fun Form(state: ContactEditUiState, actions: ContactEditActions) {
    val colors = PlimailTheme.colors
    val d = state.draft
    Column(
        modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = Space.s12, vertical = Space.s6),
        verticalArrangement = Arrangement.spacedBy(Space.s8),
    ) {
        state.error?.let { Text(stringResource(it.message), style = TextStyle(fontSize = FontSize.md), color = colors.warningInk) }

        if (state.isNew && state.books.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
                Text(stringResource(R.string.contacts_save_in), style = TextStyle(fontSize = FontSize.md), color = colors.ink2)
                Row(horizontalArrangement = Arrangement.spacedBy(Space.s4), modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
                    TargetChip(stringResource(R.string.contacts_target_plimail), state.target == ContactSource.Local) { actions.onTarget(ContactSource.Local) }
                    state.books.forEach { b ->
                        val source = ContactSource.Book(b.id)
                        TargetChip(b.name, state.target == source) { actions.onTarget(source) }
                    }
                }
            }
        }

        val words = KeyboardOptions(capitalization = KeyboardCapitalization.Words)
        PlimailTextField(d.firstName, { v -> actions.edit { it.copy(firstName = v) } }, stringResource(R.string.contacts_field_first_name), keyboardOptions = words)
        PlimailTextField(d.lastName, { v -> actions.edit { it.copy(lastName = v) } }, stringResource(R.string.contacts_field_last_name), keyboardOptions = words)
        PlimailTextField(d.organization, { v -> actions.edit { it.copy(organization = v) } }, stringResource(R.string.contacts_field_organization), keyboardOptions = words)

        d.emails.forEachIndexed { i, value ->
            Removable(value, d.emails.size > 1 || value.isNotEmpty(), { actions.removeEmail(i) }) {
                PlimailTextField(
                    value,
                    { v -> actions.edit { dr -> dr.copy(emails = dr.emails.mapIndexed { j, old -> if (j == i) v else old }) } },
                    stringResource(R.string.contacts_field_email),
                    placeholder = "nom@exemple.ch",
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
                    modifier = Modifier.weight(1f),
                )
            }
        }
        AddLink(stringResource(R.string.contacts_add_email), actions::addEmail)

        d.phones.forEachIndexed { i, value ->
            Removable(value, d.phones.size > 1 || value.isNotEmpty(), { actions.removePhone(i) }) {
                PlimailTextField(
                    value,
                    { v -> actions.edit { dr -> dr.copy(phones = dr.phones.mapIndexed { j, old -> if (j == i) v else old }) } },
                    stringResource(R.string.contacts_field_phone),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
                    modifier = Modifier.weight(1f),
                )
            }
        }
        AddLink(stringResource(R.string.contacts_add_phone), actions::addPhone)

        Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
            Text(stringResource(R.string.contacts_field_note), style = TextStyle(fontSize = FontSize.md), color = colors.ink2)
            OutlinedTextField(
                value = d.note,
                onValueChange = { v -> actions.edit { it.copy(note = v) } },
                minLines = 3,
                textStyle = TextStyle(fontSize = FontSize.input, color = colors.ink),
                shape = RoundedCornerShape(Radius.field),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedContainerColor = colors.surface2,
                    unfocusedContainerColor = colors.surface2,
                    unfocusedBorderColor = colors.lineStrong,
                    focusedBorderColor = colors.ink2,
                ),
                modifier = Modifier.fillMaxWidth().heightIn(min = Size.field),
            )
        }
        if (!state.isNew && state.target is ContactSource.Book) FootNote(stringResource(R.string.contacts_edit_book_note))
        Spacer(Modifier.navigationBarsPadding().height(Space.s12))
    }
}

@Composable
private fun Removable(value: String, removable: Boolean, onRemove: () -> Unit, field: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit) {
    Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(Space.s2)) {
        field()
        if (removable) {
            IconButton(onClick = onRemove, modifier = Modifier.size(Size.field)) {
                Icon(ContactsIcons.Remove, contentDescription = stringResource(R.string.contacts_remove_value, value), modifier = Modifier.size(18.dp), tint = PlimailTheme.colors.ink2)
            }
        }
    }
}

@Composable
private fun AddLink(label: String, onClick: () -> Unit) {
    Row(
        modifier = Modifier.heightIn(min = Size.touch).clickable(role = Role.Button, onClick = onClick),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.s4),
    ) {
        Icon(ContactsIcons.Add, contentDescription = null, modifier = Modifier.size(18.dp), tint = PlimailTheme.colors.info)
        Text(label, style = TextStyle(fontSize = FontSize.lg), color = PlimailTheme.colors.info)
    }
}

@Composable
private fun TargetChip(label: String, selected: Boolean, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Box(
        modifier = Modifier.heightIn(min = Size.touch).clickable(role = Role.RadioButton, onClick = onClick).semantics { this.selected = selected },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier.height(30.dp).clip(RoundedCornerShape(15.dp)).background(if (selected) colors.ink else colors.surface2).padding(horizontal = Space.s6),
            contentAlignment = Alignment.Center,
        ) {
            Text(label, style = TextStyle(fontSize = FontSize.md, fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal), color = if (selected) colors.canvas else colors.ink, maxLines = 1)
        }
    }
}
