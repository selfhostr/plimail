package io.selfhostr.plimail.feature.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import io.selfhostr.plimail.core.designsystem.PlimailIcons
import io.selfhostr.plimail.core.designsystem.Symbols
import kotlinx.coroutines.launch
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
    fun openImport() {}
    fun closeImport() {}
    fun importText(text: String) {}
    fun submitImport() {}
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
            override fun openImport() = viewModel.openImport()
            override fun closeImport() = viewModel.closeImport()
            override fun importText(text: String) = viewModel.onImportText(text)
            override fun submitImport() = viewModel.submitImport()
        },
    )
}

/**
 * iOS PGPKeysView: « Vos clés » (each with its addresses, fingerprint and what protects it), then « Trousseau »: the
 * correspondents' keys, each with a menu (verify, remove), and « Importer une clé publique ». Android also links
 * one of your keys to an account or removes it, from its row.
 */
@Composable
fun PgpScreen(state: PgpUiState, actions: PgpActions) {
    val colors = PlimailTheme.colors
    // The key whose dialog is open.
    var ownMenu by rememberSaveable { mutableStateOf<String?>(null) }
    SettingsSubScreen(stringResource(R.string.settings_pgp), onBack = actions::back) {
        if (state.own.isEmpty() && state.keyring.isEmpty() && (state.loading || state.error != null)) {
            LoadingOrError(state.loading, state.error, actions::retry)
            return@SettingsSubScreen
        }
        PageLabel(stringResource(R.string.settings_pgp_own))
        if (state.own.isEmpty()) {
            Footnote(stringResource(R.string.settings_pgp_own_empty))
        } else {
            IosCard {
                state.own.forEachIndexed { i, k ->
                    OwnKeyRow(k, line = i < state.own.lastIndex) { ownMenu = k.id }
                }
            }
        }
        PageLabel(stringResource(R.string.settings_pgp_keyring), Modifier.padding(top = 8.dp))
        IosCard {
            state.keyring.forEach { k -> RingKeyRow(k, enabled = !state.busy, actions) }
            SettingsLinkRow(
                SettingsIcons.Add,
                stringResource(R.string.settings_pgp_import_row),
                modifier = Modifier.testTag("pgpImportRow"),
                onClick = actions::openImport,
            )
        }
        Footnote(stringResource(R.string.settings_pgp_note))
        ErrorLine(state.error)
    }
    state.importing?.let { imp ->
        Dialog(onDismissRequest = actions::closeImport, properties = DialogProperties(usePlatformDefaultWidth = false)) {
            PgpImportScreen(imp, actions)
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
            confirmButton = { TextButton(onClick = { actions.removeFromKeyring(c.fingerprint) }) { Text(stringResource(R.string.settings_pgp_remove_ring), color = colors.warningInk) } },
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

/** A fingerprint in groups of four, monospaced in 12, ink2, as iOS `FingerprintText`. */
@Composable
private fun Fingerprint(fingerprint: String) {
    val grouped = groupFingerprint(fingerprint)
    val label = stringResource(R.string.settings_pgp_fingerprint_cd, grouped)
    Text(
        grouped,
        modifier = Modifier.semantics { contentDescription = label },
        style = TextStyle(fontFamily = FontFamily.Monospace, fontSize = 12.sp, lineHeight = 16.sp),
        color = PlimailTheme.colors.ink2,
    )
}

/** One of your keys: its addresses, its fingerprint, what protects it, and the account it is linked to. */
@Composable
private fun OwnKeyRow(key: OwnKeyItem, line: Boolean, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    val tags = buildList {
        key.accountName?.let { add(stringResource(R.string.settings_pgp_account, it)) }
        if (key.auto) add(stringResource(R.string.settings_pgp_auto))
        if (key.stale) add(stringResource(R.string.settings_pgp_stale))
    }
    Column(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).testTag("pgpOwnKey")) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
                key.emails.joinToString(", ").ifEmpty { stringResource(R.string.settings_pgp_key) },
                style = TextStyle(fontSize = 16.sp),
                color = colors.ink,
            )
            Fingerprint(key.fingerprint)
            Text(
                stringResource(if (key.protection == "login") R.string.settings_pgp_protection_login else R.string.settings_pgp_protection_passphrase),
                style = TextStyle(fontSize = 12.sp),
                color = colors.ink2,
            )
            if (tags.isNotEmpty()) {
                Text(tags.joinToString(" · "), style = TextStyle(fontSize = 12.sp), color = if (key.stale) colors.warningInk else colors.ink2)
            }
        }
        if (line) RowLine()
    }
}

/** A correspondent's key: the address with its seal when verified, the fingerprint, and the menu « ... ». */
@Composable
private fun RingKeyRow(key: KeyringItem, enabled: Boolean, actions: PgpActions) {
    val colors = PlimailTheme.colors
    var open by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().testTag("pgpRingKey-${key.email}")) {
        Row(Modifier.fillMaxWidth().padding(start = 14.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.Top) {
            Column(Modifier.weight(1f).padding(top = 4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(key.email, modifier = Modifier.weight(1f, fill = false), style = TextStyle(fontSize = 16.sp), color = colors.ink, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
                    if (key.verified) {
                        Icon(Symbols.CheckCircleFilled, contentDescription = stringResource(R.string.settings_pgp_verified), modifier = Modifier.size(15.dp), tint = colors.info)
                    }
                }
                Fingerprint(key.fingerprint)
            }
            Box {
                IconButton(
                    onClick = { open = true },
                    enabled = enabled,
                    modifier = Modifier.size(Size.touch).testTag("pgpRingMenu-${key.email}"),
                ) {
                    Icon(Symbols.MoreHoriz, contentDescription = stringResource(R.string.settings_pgp_actions_cd, key.email), tint = colors.ink2)
                }
                DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                    DropdownMenuItem(
                        text = { Text(stringResource(if (key.verified) R.string.settings_pgp_unverify else R.string.settings_pgp_verify)) },
                        onClick = {
                            open = false
                            actions.setVerified(key.fingerprint, !key.verified)
                        },
                    )
                    DropdownMenuItem(
                        text = { Text(stringResource(R.string.settings_pgp_remove_ring), color = colors.warningInk) },
                        leadingIcon = { Icon(PlimailIcons.Trash, contentDescription = null, tint = colors.warningInk) },
                        onClick = {
                            open = false
                            actions.ask(PgpConfirm.RemoveKeyring(key.fingerprint, key.email))
                        },
                    )
                }
            }
        }
        RowLine()
    }
}

/**
 * iOS PGPImportSheet: paste a correspondent's public key, then « Importer ». Android has no OpenPGP to read the key
 * first: a private key is refused on the phone and never sent, the server reads the rest and says what it refuses.
 */
@Composable
internal fun PgpImportScreen(state: PgpImport, actions: PgpActions) {
    val colors = PlimailTheme.colors
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    SettingsSubScreen(stringResource(R.string.settings_pgp_import_title), onBack = actions::closeImport) {
        Text(stringResource(R.string.settings_pgp_import_hint), style = TextStyle(fontSize = 14.sp), color = colors.ink2)
        IosCard {
            FieldRow(
                state.text,
                actions::importText,
                placeholder = "",
                modifier = Modifier.testTag("pgpImportField"),
                minLines = 8,
                monospace = true,
                description = stringResource(R.string.settings_pgp_import_field),
                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, capitalization = KeyboardCapitalization.None),
                line = false,
            )
        }
        TextButton(
            onClick = {
                scope.launch {
                    val pasted = clipboard.getClipEntry()?.clipData?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.text?.toString()
                    if (pasted != null) actions.importText(pasted)
                }
            },
            modifier = Modifier.heightIn(min = Size.touch),
        ) {
            Icon(Symbols.ContentCopy, contentDescription = null, modifier = Modifier.size(18.dp), tint = colors.info)
            Text(
                stringResource(R.string.settings_pgp_import_paste),
                modifier = Modifier.padding(start = 6.dp),
                style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.Medium),
                color = colors.info,
            )
        }
        val message = state.problem?.let { stringResource(it) }
            ?: state.detail
            ?: state.error?.let { stringResource(if (it == SettingsError.Save) R.string.settings_pgp_import_refused else it.message) }
        if (message != null) Text(message, style = TextStyle(fontSize = 13.sp), color = colors.warningInk)
        PageButton(
            stringResource(R.string.settings_pgp_import_submit),
            primary = true,
            enabled = state.ready,
            busy = state.saving,
            modifier = Modifier.testTag("pgpImportSubmit"),
            onClick = actions::submitImport,
        )
    }
}
