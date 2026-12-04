package io.selfhostr.plimail.feature.contacts

import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.PlimailIcons
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.RoundIconButton
import io.selfhostr.plimail.core.designsystem.Space

interface ContactDetailActions {
    fun back() {}
    fun edit() {}
    fun askDelete() {}
    fun cancelDelete() {}
    fun delete() {}
    fun mail(address: String) {}
    fun call(number: String) {}
    fun retry() {}
}

@Composable
fun ContactDetailRoute(onBack: () -> Unit, onEdit: (ContactCard) -> Unit, viewModel: ContactDetailViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val noApp = stringResource(R.string.contacts_no_app)
    LaunchedEffect(state.deleted) { if (state.deleted) onBack() }
    ContactDetailScreen(
        state,
        object : ContactDetailActions {
            override fun back() = onBack()
            override fun edit() { state.card?.let(onEdit) }
            override fun askDelete() = viewModel.askDelete()
            override fun cancelDelete() = viewModel.cancelDelete()
            override fun delete() = viewModel.delete()
            override fun mail(address: String) {
                if (!ContactIntents.mail(context, address)) Toast.makeText(context, noApp, Toast.LENGTH_SHORT).show()
            }
            override fun call(number: String) {
                if (!ContactIntents.call(context, number)) Toast.makeText(context, noApp, Toast.LENGTH_SHORT).show()
            }
            override fun retry() = viewModel.retry()
        },
    )
}

/** A contact: initial, name, "Écrire" and "Appeler", then its addresses, numbers and notes. */
@Composable
fun ContactDetailScreen(state: ContactDetailUiState, actions: ContactDetailActions) {
    val colors = PlimailTheme.colors
    val card = state.card
    Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(modifier = Modifier.fillMaxSize().statusBarsPadding()) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = Space.s8, vertical = Space.s4),
                horizontalArrangement = Arrangement.spacedBy(Space.s4),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RoundIconButton(PlimailIcons.Back, stringResource(R.string.contacts_back), onClick = actions::back)
                Spacer(Modifier.weight(1f))
                if (card != null && !card.readOnly) {
                    RoundIconButton(ContactsIcons.Edit, stringResource(R.string.contacts_edit), onClick = actions::edit)
                    RoundIconButton(ContactsIcons.Delete, stringResource(R.string.contacts_delete), onClick = actions::askDelete)
                }
            }
            when {
                card == null && state.loading -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(modifier = Modifier.size(28.dp), strokeWidth = 2.dp)
                }
                card == null -> Column(
                    Modifier.fillMaxSize().padding(Space.s12),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(Space.s4, Alignment.CenterVertically),
                ) {
                    FootNote(stringResource((state.error ?: ContactError.Load).message), center = true)
                    TextButton(onClick = actions::retry) { Text(stringResource(R.string.contacts_retry)) }
                }
                else -> Details(card, state, actions)
            }
        }
    }
    if (state.confirmDelete && card != null) {
        AlertDialog(
            onDismissRequest = actions::cancelDelete,
            title = { Text(stringResource(R.string.contacts_delete_title)) },
            text = {
                Text(
                    stringResource(
                        if (card.source is ContactSource.Book) R.string.contacts_delete_body_book else R.string.contacts_delete_body,
                        card.name,
                    ),
                )
            },
            confirmButton = {
                TextButton(onClick = actions::delete) { Text(stringResource(R.string.contacts_delete), color = colors.warningInk) }
            },
            dismissButton = { TextButton(onClick = actions::cancelDelete) { Text(stringResource(R.string.contacts_cancel)) } },
        )
    }
}

@Composable
private fun Details(card: ContactCard, state: ContactDetailUiState, actions: ContactDetailActions) {
    val colors = PlimailTheme.colors
    Column(
        modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = Space.s8),
        verticalArrangement = Arrangement.spacedBy(Space.s10),
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(top = Space.s4),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(Space.s3),
        ) {
            Avatar(card.initial, size = 88, fontSize = 34)
            Spacer(Modifier.size(Space.s2))
            Text(
                card.name,
                modifier = Modifier.semantics { heading() },
                style = TextStyle(fontSize = 24.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                textAlign = TextAlign.Center,
            )
            if (card.organization.isNotBlank() && card.organization != card.name) {
                Text(card.organization, style = TextStyle(fontSize = FontSize.lg), color = colors.ink2, textAlign = TextAlign.Center)
            }
            if (card.collected) FootNote(stringResource(R.string.contacts_collected_note), center = true)
        }

        val email = card.emails.firstOrNull()?.value
        val phone = card.phones.firstOrNull()?.value
        if (email != null || phone != null) {
            Row(horizontalArrangement = Arrangement.spacedBy(Space.s6), modifier = Modifier.fillMaxWidth()) {
                if (email != null) QuickAction(ContactsIcons.Mail, stringResource(R.string.contacts_write), Modifier.weight(1f)) { actions.mail(email) }
                if (phone != null) QuickAction(ContactsIcons.Phone, stringResource(R.string.contacts_call), Modifier.weight(1f)) { actions.call(phone) }
            }
        }

        state.error?.let { Text(stringResource(it.message), style = TextStyle(fontSize = FontSize.md), color = colors.warningInk) }
        if (state.deleting) FootNote(stringResource(R.string.contacts_deleting))

        val rows = buildList {
            card.emails.forEach { e -> add(Field(typeLabel(e.type, R.string.contacts_field_email), e.value) { actions.mail(e.value) }) }
            card.phones.forEach { p -> add(Field(typeLabel(p.type, R.string.contacts_field_phone), p.value) { actions.call(p.value) }) }
        }
        if (rows.isNotEmpty()) Group(rows)

        val more = buildList {
            card.addresses.forEach { add(Field(stringResource(R.string.contacts_field_address), it)) }
            card.birthday?.let { add(Field(stringResource(R.string.contacts_field_birthday), formatBirthday(it))) }
            if (card.note.isNotBlank()) add(Field(stringResource(R.string.contacts_field_note), card.note))
        }
        if (more.isNotEmpty()) Group(more)

        FootNote(
            when {
                card.bookName != null && card.readOnly -> stringResource(R.string.contacts_in_book_read_only, card.bookName)
                card.bookName != null -> stringResource(R.string.contacts_in_book, card.bookName)
                else -> stringResource(R.string.contacts_in_plimail)
            },
        )
        Spacer(Modifier.navigationBarsPadding().padding(bottom = Space.s12))
    }
}

private data class Field(val label: String, val value: String, val onClick: (() -> Unit)? = null)

@Composable
private fun Group(fields: List<Field>) {
    val colors = PlimailTheme.colors
    Surface(
        shape = RoundedCornerShape(16.dp),
        color = colors.surfaceRaised,
        border = BorderStroke(1.dp, colors.line),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column {
            fields.forEachIndexed { i, f ->
                if (i > 0) HorizontalDivider(color = colors.line, thickness = 1.dp)
                Column(
                    modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp)
                        .then(if (f.onClick != null) Modifier.clickable(role = Role.Button, onClick = f.onClick) else Modifier)
                        .padding(horizontal = Space.s7, vertical = Space.s5),
                    verticalArrangement = Arrangement.spacedBy(Space.s1, Alignment.CenterVertically),
                ) {
                    Text(f.label, style = TextStyle(fontSize = FontSize.md), color = colors.ink2)
                    Text(f.value, style = TextStyle(fontSize = FontSize.input), color = if (f.onClick != null) colors.info else colors.ink)
                }
            }
        }
    }
}

@Composable
private fun QuickAction(icon: ImageVector, label: String, modifier: Modifier, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(16.dp),
        color = colors.surfaceRaised,
        border = BorderStroke(1.dp, colors.line),
        modifier = modifier.heightIn(min = 64.dp),
    ) {
        Column(
            modifier = Modifier.padding(vertical = Space.s5),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(Space.s2, Alignment.CenterVertically),
        ) {
            Icon(icon, contentDescription = null, modifier = Modifier.size(22.dp), tint = colors.ink)
            Text(label, style = TextStyle(fontSize = FontSize.md, fontWeight = FontWeight.Medium), color = colors.ink)
        }
    }
}

/** The CardDAV or web type in French (`work` is "Travail"); the field's name when there is none. */
@Composable
private fun typeLabel(type: String?, field: Int): String {
    val name = stringResource(field)
    val kind = when (type?.lowercase()) {
        "work" -> stringResource(R.string.contacts_type_work)
        "home" -> stringResource(R.string.contacts_type_home)
        "cell", "mobile" -> stringResource(R.string.contacts_type_mobile)
        "fax" -> stringResource(R.string.contacts_type_fax)
        else -> null
    }
    return if (kind != null) "$name · $kind" else name
}

/** `1985-02-03` as 3.2.1985, `--02-03` (no year) as 3.2. */
internal fun formatBirthday(value: String): String {
    val noYear = Regex("""--(\d{2})-(\d{2})""").matchEntire(value)
    if (noYear != null) return "${noYear.groupValues[2].toInt()}.${noYear.groupValues[1].toInt()}."
    val full = Regex("""(\d{4})-(\d{2})-(\d{2})""").matchEntire(value) ?: return value
    val (y, m, d) = full.destructured
    return "${d.toInt()}.${m.toInt()}.$y"
}
