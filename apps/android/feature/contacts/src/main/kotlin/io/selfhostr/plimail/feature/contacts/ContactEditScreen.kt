package io.selfhostr.plimail.feature.contacts

import androidx.activity.compose.BackHandler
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
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.core.network.Removed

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
    LaunchedEffect(state.saved, state.over) { if (state.saved != null || state.over) onDone() }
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

/**
 * « Nouveau contact » or « Modifier le contact » as on iOS (ContactFormSheet): the cross and the check on either
 * side of the title, the fields grouped in cards on the theme's raised surface.
 */
@Composable
fun ContactEditScreen(state: ContactEditUiState, actions: ContactEditActions) {
    val colors = PlimailTheme.colors
    BackHandler(onBack = actions::cancel)
    Surface(modifier = Modifier.fillMaxSize(), color = colors.canvas) {
        Column(modifier = Modifier.fillMaxSize().statusBarsPadding().imePadding()) {
            SheetBar(
                title = stringResource(if (state.isNew) R.string.contacts_new else R.string.contacts_edit_title),
                closeLabel = stringResource(R.string.contacts_cancel),
                confirmLabel = stringResource(if (state.isNew) R.string.contacts_add else R.string.contacts_save),
                canConfirm = state.canSave,
                busy = state.saving,
                onClose = actions::cancel,
                onConfirm = actions::save,
            )
            if (state.loading) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(modifier = Modifier.size(28.dp), strokeWidth = 2.dp, color = colors.ink2)
                }
                return@Column
            }
            Form(state, actions)
        }
    }
}

/** Why the save failed, then what became of the contact when it is no longer where it was. */
@Composable
internal fun saveErrorText(state: ContactEditUiState): String? {
    val removed = when (state.removed) {
        Removed.NotMade -> stringResource(R.string.contacts_error_removed)
        Removed.Unsure -> stringResource(R.string.contacts_error_removed_unsure)
        null -> null
    }
    // It says there was no answer by itself, and what to do then.
    val reason = state.error?.takeUnless { removed != null && it == ContactError.NoAnswer }?.let { stringResource(it.message) }
    return listOfNotNull(reason, removed).joinToString(" ").ifEmpty { null }
}

@Composable
private fun Form(state: ContactEditUiState, actions: ContactEditActions) {
    val colors = PlimailTheme.colors
    val d = state.draft
    Column(
        modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = Space.s8, vertical = Space.s4),
        verticalArrangement = Arrangement.spacedBy(Space.s10),
    ) {
        saveErrorText(state)?.let {
            ContactsCard {
                Text(
                    it,
                    modifier = Modifier.padding(horizontal = Space.s7, vertical = Space.s6),
                    style = TextStyle(fontSize = 14.sp),
                    color = colors.warningInk,
                )
            }
        }

        if (state.isNew && state.books.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(Space.s2)) {
                Text(
                    stringResource(R.string.contacts_save_in),
                    modifier = Modifier.padding(horizontal = Space.s2),
                    style = TextStyle(fontSize = 13.sp),
                    color = colors.ink2,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(Space.s4), modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
                    FilterChip(stringResource(R.string.contacts_target_plimail), state.target == ContactSource.Local, Role.RadioButton) {
                        actions.onTarget(ContactSource.Local)
                    }
                    state.books.forEach { b ->
                        val source = ContactSource.Book(b.id)
                        FilterChip(b.name, state.target == source, Role.RadioButton) { actions.onTarget(source) }
                    }
                }
            }
        }

        val words = KeyboardOptions(capitalization = KeyboardCapitalization.Words)
        ContactsCard {
            FormField(d.firstName, { v -> actions.edit { it.copy(firstName = v) } }, stringResource(R.string.contacts_field_first_name), words)
            RowDivider()
            FormField(d.lastName, { v -> actions.edit { it.copy(lastName = v) } }, stringResource(R.string.contacts_field_last_name), words)
            RowDivider()
            FormField(d.organization, { v -> actions.edit { it.copy(organization = v) } }, stringResource(R.string.contacts_field_organization), words)
        }

        ContactsCard {
            d.emails.forEachIndexed { i, value ->
                FormField(
                    value,
                    { v -> actions.edit { dr -> dr.copy(emails = dr.emails.mapIndexed { j, old -> if (j == i) v else old }) } },
                    stringResource(R.string.contacts_field_email_address),
                    KeyboardOptions(keyboardType = KeyboardType.Email),
                    onRemove = if (d.emails.size > 1 || value.isNotEmpty()) ({ actions.removeEmail(i) }) else null,
                )
                RowDivider()
            }
            AddRow(stringResource(R.string.contacts_add_email), actions::addEmail)
        }

        ContactsCard {
            d.phones.forEachIndexed { i, value ->
                FormField(
                    value,
                    { v -> actions.edit { dr -> dr.copy(phones = dr.phones.mapIndexed { j, old -> if (j == i) v else old }) } },
                    stringResource(R.string.contacts_field_phone),
                    KeyboardOptions(keyboardType = KeyboardType.Phone),
                    onRemove = if (d.phones.size > 1 || value.isNotEmpty()) ({ actions.removePhone(i) }) else null,
                )
                RowDivider()
            }
            AddRow(stringResource(R.string.contacts_add_phone), actions::addPhone)
        }

        ContactsCard {
            FormField(d.note, { v -> actions.edit { it.copy(note = v) } }, stringResource(R.string.contacts_field_note), KeyboardOptions.Default, minLines = 3)
        }
        if (!state.isNew && state.target is ContactSource.Book) FootNote(stringResource(R.string.contacts_edit_book_note))
        Spacer(Modifier.navigationBarsPadding().height(Space.s12))
    }
}

/** A field of a card (iOS Form): its name as the placeholder, a cross to take the value out when [onRemove]. */
@Composable
private fun FormField(
    value: String,
    onValue: (String) -> Unit,
    label: String,
    keyboardOptions: KeyboardOptions,
    onRemove: (() -> Unit)? = null,
    minLines: Int = 1,
) {
    val colors = PlimailTheme.colors
    Row(modifier = Modifier.fillMaxWidth().heightIn(min = Size.field), verticalAlignment = Alignment.CenterVertically) {
        Box(modifier = Modifier.weight(1f).padding(horizontal = Space.s7, vertical = Space.s6), contentAlignment = Alignment.TopStart) {
            if (value.isEmpty()) Text(label, style = TextStyle(fontSize = 16.sp), color = colors.ink2, maxLines = 1)
            BasicTextField(
                value = value,
                onValueChange = onValue,
                singleLine = minLines == 1,
                minLines = minLines,
                textStyle = TextStyle(fontSize = 16.sp, color = colors.ink),
                cursorBrush = SolidColor(colors.ink),
                keyboardOptions = keyboardOptions,
                modifier = Modifier.fillMaxWidth().semantics { contentDescription = label },
            )
        }
        if (onRemove != null) {
            val remove = stringResource(R.string.contacts_remove_value, value.ifEmpty { label })
            Box(
                modifier = Modifier.size(Size.touch).clickable(role = Role.Button, onClick = onRemove).semantics { contentDescription = remove },
                contentAlignment = Alignment.Center,
            ) { Icon(Symbols.Close, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(18.dp)) }
        }
    }
}

@Composable
private fun AddRow(label: String, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = Size.field).clickable(role = Role.Button, onClick = onClick).padding(horizontal = Space.s7),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.s4),
    ) {
        Icon(Symbols.Add, contentDescription = null, modifier = Modifier.size(18.dp), tint = colors.info)
        Text(label, style = TextStyle(fontSize = 16.sp), color = colors.info)
    }
}
