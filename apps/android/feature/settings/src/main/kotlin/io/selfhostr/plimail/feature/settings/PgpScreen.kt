package io.selfhostr.plimail.feature.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Space

interface PgpActions {
    fun back() {}
    fun retry() {}
    fun ask(confirm: PgpConfirm) {}
    fun dismiss() {}
    fun removeOwn(id: String) {}
    fun removeFromKeyring(fingerprint: String) {}
    fun link(id: String, accountId: String?) {}
    fun setVerified(fingerprint: String, verified: Boolean) {}
}

@Composable
fun PgpRoute(onBack: () -> Unit, viewModel: PgpViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    PgpScreen(
        state,
        object : PgpActions {
            override fun back() = onBack()
            override fun retry() = viewModel.load()
            override fun ask(confirm: PgpConfirm) = viewModel.ask(confirm)
            override fun dismiss() = viewModel.dismiss()
            override fun removeOwn(id: String) = viewModel.removeOwn(id)
            override fun removeFromKeyring(fingerprint: String) = viewModel.removeFromKeyring(fingerprint)
            override fun link(id: String, accountId: String?) = viewModel.link(id, accountId)
            override fun setVerified(fingerprint: String, verified: Boolean) = viewModel.setVerified(fingerprint, verified)
        },
    )
}

/** Clés PGP: my keys (link to an account, remove) and the keyring of correspondents (verify, remove). */
@Composable
fun PgpScreen(state: PgpUiState, actions: PgpActions) {
    val colors = PlimailTheme.colors
    // The key or the correspondent whose menu is open.
    var ownMenu by rememberSaveable { mutableStateOf<String?>(null) }
    var ringMenu by rememberSaveable { mutableStateOf<String?>(null) }
    SettingsSubScreen(stringResource(R.string.settings_pgp), onBack = actions::back) {
        ErrorLine(state.error.takeIf { state.own.isNotEmpty() || state.keyring.isNotEmpty() })
        if (state.own.isEmpty() && state.keyring.isEmpty()) {
            LoadingOrError(state.loading, state.error, actions::retry)
            if (!state.loading && state.error == null) FootNote(stringResource(R.string.settings_pgp_empty), center = true)
        }
        if (state.own.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
                Text(stringResource(R.string.settings_pgp_own), style = TextStyle(fontSize = FontSize.md), color = colors.ink2)
                SettingsGroup {
                    state.own.forEachIndexed { i, k ->
                        if (i > 0) GroupDivider()
                        val tags = buildList {
                            k.accountName?.let { add(stringResource(R.string.settings_pgp_account, it)) }
                            if (k.auto) add(stringResource(R.string.settings_pgp_auto))
                            if (k.stale) add(stringResource(R.string.settings_pgp_stale))
                        }
                        SettingsRow(
                            k.emails.firstOrNull() ?: stringResource(R.string.settings_pgp_key),
                            supporting = (listOf(groupFingerprint(k.fingerprint)) + tags.joinToString(" · ").takeIf { it.isNotEmpty() }).filterNotNull().joinToString("\n"),
                            supportingMaxLines = 4,
                            supportingColor = if (k.stale) colors.warningInk else null,
                            chevron = true,
                            onClick = { ownMenu = k.id },
                        )
                    }
                }
            }
        }
        if (state.keyring.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
                Text(stringResource(R.string.settings_pgp_keyring), style = TextStyle(fontSize = FontSize.md), color = colors.ink2)
                SettingsGroup {
                    state.keyring.forEachIndexed { i, k ->
                        if (i > 0) GroupDivider()
                        SettingsRow(
                            k.email,
                            supporting = groupFingerprint(k.fingerprint) + "\n" + stringResource(sourceLabel(k.source)),
                            supportingMaxLines = 4,
                            value = if (k.verified) stringResource(R.string.settings_pgp_verified) else null,
                            chevron = true,
                            onClick = { ringMenu = k.fingerprint + "|" + k.email },
                        )
                    }
                }
                FootNote(stringResource(R.string.settings_pgp_note))
            }
        }
    }

    val own = state.own.firstOrNull { it.id == ownMenu }
    if (own != null) {
        AlertDialog(
            onDismissRequest = { ownMenu = null },
            title = { Text(own.emails.firstOrNull() ?: stringResource(R.string.settings_pgp_key)) },
            text = { Text(groupFingerprint(own.fingerprint), style = TextStyle(fontFamily = FontFamily.Monospace, fontSize = FontSize.md)) },
            confirmButton = {
                Column(horizontalAlignment = Alignment.End) {
                    TextButton(onClick = { ownMenu = null; actions.ask(PgpConfirm.LinkOwn(own.id)) }, enabled = state.accounts.isNotEmpty(), modifier = Modifier.heightIn(min = Size.touch)) {
                        Text(stringResource(R.string.settings_pgp_link))
                    }
                    TextButton(onClick = { ownMenu = null; actions.ask(PgpConfirm.RemoveOwn(own.id)) }, modifier = Modifier.heightIn(min = Size.touch)) {
                        Text(stringResource(R.string.settings_pgp_remove), color = colors.warningInk)
                    }
                }
            },
            dismissButton = { TextButton(onClick = { ownMenu = null }) { Text(stringResource(R.string.settings_cancel)) } },
        )
    }
    val ring = state.keyring.firstOrNull { ringMenu == it.fingerprint + "|" + it.email }
    if (ring != null) {
        AlertDialog(
            onDismissRequest = { ringMenu = null },
            title = { Text(ring.email) },
            text = { Text(groupFingerprint(ring.fingerprint), style = TextStyle(fontFamily = FontFamily.Monospace, fontSize = FontSize.md)) },
            confirmButton = {
                Column(horizontalAlignment = Alignment.End) {
                    TextButton(onClick = { ringMenu = null; actions.setVerified(ring.fingerprint, !ring.verified) }, modifier = Modifier.heightIn(min = Size.touch)) {
                        Text(stringResource(if (ring.verified) R.string.settings_pgp_unverify else R.string.settings_pgp_verify))
                    }
                    TextButton(onClick = { ringMenu = null; actions.ask(PgpConfirm.RemoveKeyring(ring.fingerprint, ring.email)) }, modifier = Modifier.heightIn(min = Size.touch)) {
                        Text(stringResource(R.string.settings_pgp_remove), color = colors.warningInk)
                    }
                }
            },
            dismissButton = { TextButton(onClick = { ringMenu = null }) { Text(stringResource(R.string.settings_cancel)) } },
        )
    }

    when (val c = state.confirm) {
        is PgpConfirm.RemoveOwn -> AlertDialog(
            onDismissRequest = actions::dismiss,
            title = { Text(stringResource(R.string.settings_pgp_remove_own_title)) },
            text = { Text(stringResource(R.string.settings_pgp_remove_own_body)) },
            confirmButton = { TextButton(onClick = { actions.removeOwn(c.id) }) { Text(stringResource(R.string.settings_pgp_remove), color = colors.warningInk) } },
            dismissButton = { TextButton(onClick = actions::dismiss) { Text(stringResource(R.string.settings_cancel)) } },
        )
        is PgpConfirm.RemoveKeyring -> AlertDialog(
            onDismissRequest = actions::dismiss,
            title = { Text(stringResource(R.string.settings_pgp_remove_ring_title, c.email)) },
            text = { Text(stringResource(R.string.settings_pgp_remove_ring_body)) },
            confirmButton = { TextButton(onClick = { actions.removeFromKeyring(c.fingerprint) }) { Text(stringResource(R.string.settings_pgp_remove), color = colors.warningInk) } },
            dismissButton = { TextButton(onClick = actions::dismiss) { Text(stringResource(R.string.settings_cancel)) } },
        )
        is PgpConfirm.LinkOwn -> {
            val current = state.own.firstOrNull { it.id == c.id }?.accountId
            AlertDialog(
                onDismissRequest = actions::dismiss,
                title = { Text(stringResource(R.string.settings_pgp_link)) },
                text = {
                    Column {
                        AccountChoice(stringResource(R.string.settings_pgp_no_account), current == null) { actions.link(c.id, null) }
                        state.accounts.forEach { a -> AccountChoice(a.name, current == a.id) { actions.link(c.id, a.id) } }
                    }
                },
                confirmButton = {},
                dismissButton = { TextButton(onClick = actions::dismiss) { Text(stringResource(R.string.settings_cancel)) } },
            )
        }
        null -> Unit
    }
}

private fun sourceLabel(source: String): Int = when (source) {
    "wkd" -> R.string.settings_pgp_source_wkd
    "autocrypt" -> R.string.settings_pgp_source_autocrypt
    "attachment" -> R.string.settings_pgp_source_attachment
    else -> R.string.settings_pgp_source_manual
}

@Composable
private fun AccountChoice(label: String, selected: Boolean, onClick: () -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).selectable(selected = selected, role = Role.RadioButton, onClick = onClick),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.s4),
    ) {
        RadioButton(selected = selected, onClick = null)
        Text(label, style = TextStyle(fontSize = FontSize.input), color = PlimailTheme.colors.ink)
    }
}
