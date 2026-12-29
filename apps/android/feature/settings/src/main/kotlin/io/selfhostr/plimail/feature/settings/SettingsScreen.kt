package io.selfhostr.plimail.feature.settings

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Symbols

/**
 * The rows of Réglages that open something. [ScanQr]: the QR scan of the sign-in module, to approve a browser
 * that shows a sign-in code (flow B).
 */
enum class SettingsEntry { Signatures, Rules, Labels, AutoReply, Agenda, Notifications, Appearance, Lock, Recovery, ScanQr, Devices, Pgp, Promotions, PhoneBooks }

interface SettingsActions {
    fun back() {}
    fun open(entry: SettingsEntry) {}
    fun openAccount(id: String) {}
    fun addAccount() {}
    fun signOut(anyway: Boolean = false) {}
    fun stay() {}
    fun groupConversations(on: Boolean) {}
    fun phoneContacts(on: Boolean) {}
    fun openPhoneSettings() {}
}

@Composable
fun SettingsRoute(
    onBack: () -> Unit,
    onOpen: (SettingsEntry) -> Unit,
    onOpenAccount: (String) -> Unit,
    onAddAccount: () -> Unit,
    viewModel: SettingsViewModel = hiltViewModel(),
    promotions: PromotionsSettingsViewModel = hiltViewModel(),
    phoneContacts: PhoneContactsViewModel = hiltViewModel(),
) {
    val phone by phoneContacts.state.collectAsStateWithLifecycle()
    val phoneSwitch = rememberPhoneContactsSwitch(phoneContacts)
    val context = LocalContext.current
    val promo by promotions.state.collectAsStateWithLifecycle()
    val state by viewModel.state.collectAsStateWithLifecycle()
    // Back from a sub-screen: the accounts and the devices may have changed.
    LifecycleResumeEffect(Unit) {
        viewModel.refresh()
        promotions.refresh()
        phoneContacts.refresh()
        onPauseOrDispose {}
    }
    SettingsScreen(
        state,
        object : SettingsActions {
            override fun back() = onBack()
            override fun open(entry: SettingsEntry) = onOpen(entry)
            override fun openAccount(id: String) = onOpenAccount(id)
            override fun addAccount() = onAddAccount()
            override fun signOut(anyway: Boolean) = viewModel.signOut(anyway)
            override fun stay() = viewModel.stay()
            override fun groupConversations(on: Boolean) = viewModel.setGroupConversations(on)
            override fun phoneContacts(on: Boolean) = phoneSwitch(on)
            override fun openPhoneSettings() = openAppSettings(context)
        },
        // An older server has no such setting: no row.
        promotions = promo.accounts.isNotEmpty(),
        phone = phone,
    )
}

/**
 * Réglages (iOS SettingsView): Comptes, Courrier and Appareil, each a small heading over a card of rows, then
 * « Se déconnecter » and the server line. Opened from the Boîtes page, so a back arrow and no tab bar. Each account
 * row opens its form; adding one is [SettingsUiState.canAddAccount].
 */
@Composable
fun SettingsScreen(state: SettingsUiState, actions: SettingsActions, promotions: Boolean = false, phone: PhoneContactsUiState = PhoneContactsUiState()) {
    val colors = PlimailTheme.colors
    var confirm by rememberSaveable { mutableStateOf(false) }
    Surface(modifier = Modifier.fillMaxSize(), color = colors.canvas) {
        Column(Modifier.fillMaxSize().statusBarsPadding()) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                BackButton(actions::back)
                Text(
                    stringResource(R.string.settings_title),
                    modifier = Modifier.padding(start = 4.dp).semantics { heading() },
                    style = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                )
            }
            Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(top = 8.dp)) {
                RowGroup(stringResource(R.string.settings_group_accounts)) {
                    state.accounts.orEmpty().forEach { account ->
                        SettingsLinkRow(
                            Symbols.Mail,
                            account.email,
                            modifier = Modifier.testTag("account-${account.id}"),
                            onClick = { actions.openAccount(account.id) },
                        )
                    }
                    if (state.canAddAccount) {
                        SettingsLinkRow(
                            SettingsIcons.Add,
                            stringResource(R.string.settings_account_add),
                            modifier = Modifier.testTag("addAccountRow"),
                            onClick = actions::addAccount,
                        )
                    }
                }
                RowGroup(stringResource(R.string.settings_group_mail)) {
                    SettingsLinkRow(Symbols.Signature, stringResource(R.string.settings_signatures)) { actions.open(SettingsEntry.Signatures) }
                    SettingsLinkRow(Symbols.FilterList, stringResource(R.string.settings_rules)) { actions.open(SettingsEntry.Rules) }
                    SettingsLinkRow(Symbols.Sell, stringResource(R.string.settings_labels)) { actions.open(SettingsEntry.Labels) }
                    if (promotions) {
                        SettingsLinkRow(Symbols.Campaign, stringResource(R.string.settings_promotions), Modifier.testTag("promotionsRow")) {
                            actions.open(SettingsEntry.Promotions)
                        }
                    }
                    SettingsLinkRow(Symbols.Bedtime, stringResource(R.string.settings_autoreply)) { actions.open(SettingsEntry.AutoReply) }
                    SettingsSwitchRow(
                        Symbols.Layers,
                        stringResource(R.string.settings_group_conversations),
                        checked = state.groupConversations,
                        modifier = Modifier.testTag("groupConversationsRow"),
                        onChange = actions::groupConversations,
                    )
                }
                RowGroup(stringResource(R.string.settings_group_contacts)) { PhoneContactsRows(phone, actions) }
                RowGroup(stringResource(R.string.settings_group_agenda)) {
                    SettingsLinkRow(Symbols.CalendarMonth, stringResource(R.string.settings_default_reminder), Modifier.testTag("agendaRow")) {
                        actions.open(SettingsEntry.Agenda)
                    }
                }
                RowGroup(stringResource(R.string.settings_group_device)) {
                    SettingsLinkRow(Symbols.Notifications, stringResource(R.string.settings_notifications)) { actions.open(SettingsEntry.Notifications) }
                    SettingsLinkRow(Symbols.DarkMode, stringResource(R.string.settings_appearance), value = themeLabel(state.theme)) {
                        actions.open(SettingsEntry.Appearance)
                    }
                    SettingsLinkRow(Symbols.Lock, stringResource(R.string.settings_lock)) { actions.open(SettingsEntry.Lock) }
                    SettingsLinkRow(Symbols.Mail, stringResource(R.string.settings_recovery), Modifier.testTag("recoveryRow")) { actions.open(SettingsEntry.Recovery) }
                    SettingsLinkRow(Symbols.QrCodeScanner, stringResource(R.string.settings_scan_qr)) { actions.open(SettingsEntry.ScanQr) }
                    SettingsLinkRow(Symbols.Smartphone, stringResource(R.string.settings_devices), value = state.deviceCount?.toString()) {
                        actions.open(SettingsEntry.Devices)
                    }
                    SettingsLinkRow(Symbols.Key, stringResource(R.string.settings_pgp)) { actions.open(SettingsEntry.Pgp) }
                }
                Surface(
                    onClick = { confirm = true },
                    enabled = !state.signingOut,
                    shape = RoundedCornerShape(14.dp),
                    color = colors.surfaceRaised,
                    border = BorderStroke(1.dp, colors.line),
                    modifier = Modifier.padding(horizontal = 16.dp).fillMaxWidth().heightIn(min = 48.dp).testTag("signOutButton"),
                ) {
                    Box(contentAlignment = Alignment.Center, modifier = Modifier.heightIn(min = 48.dp)) {
                        if (state.signingOut) {
                            CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp, color = colors.warningInk)
                        } else {
                            Text(
                                stringResource(R.string.settings_sign_out),
                                style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium),
                                color = colors.warningInk,
                            )
                        }
                    }
                }
                Text(
                    serverLine(state),
                    modifier = Modifier.fillMaxWidth().padding(top = 14.dp, bottom = 24.dp),
                    style = TextStyle(fontSize = 13.sp),
                    color = colors.ink2,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.navigationBarsPadding())
            }
        }
    }
    if (state.movesAtStake.isNotEmpty()) MovesDialog(state.movesAtStake, actions)
    if (confirm) {
        AlertDialog(
            onDismissRequest = { confirm = false },
            title = { Text(stringResource(R.string.settings_sign_out_title)) },
            text = if (state.waitingShares > 0) {
                { Text(pluralStringResource(io.selfhostr.plimail.core.ui.R.plurals.shares_erased, state.waitingShares, state.waitingShares)) }
            } else {
                null
            },
            confirmButton = {
                TextButton(onClick = { confirm = false; actions.signOut() }) {
                    Text(stringResource(R.string.settings_sign_out), color = colors.warningInk)
                }
            },
            dismissButton = { TextButton(onClick = { confirm = false }) { Text(stringResource(R.string.settings_cancel)) } },
        )
    }
}

/** What a sign-out now would lose: tried again, lost, or the sign-out given up. */
@Composable
private fun MovesDialog(titles: List<String>, actions: SettingsActions) {
    AlertDialog(
        onDismissRequest = actions::stay,
        title = { Text(stringResource(R.string.settings_sign_out_title)) },
        text = {
            val title = titles.singleOrNull()?.ifBlank { null }
            Text(
                if (title != null) {
                    stringResource(io.selfhostr.plimail.core.ui.R.string.move_at_stake, title)
                } else {
                    pluralStringResource(io.selfhostr.plimail.core.ui.R.plurals.moves_at_stake, titles.size, titles.size)
                },
            )
        },
        confirmButton = {
            TextButton(onClick = { actions.signOut() }) { Text(stringResource(io.selfhostr.plimail.core.ui.R.string.move_try_again)) }
        },
        dismissButton = {
            TextButton(onClick = { actions.signOut(anyway = true) }) {
                Text(stringResource(io.selfhostr.plimail.core.ui.R.string.move_sign_out_anyway), color = PlimailTheme.colors.warningInk)
            }
            TextButton(onClick = actions::stay) { Text(stringResource(R.string.settings_cancel)) }
        },
    )
}

/** "mail.example.org · 4 comptes"; the host alone until the accounts are known. */
@Composable
private fun serverLine(state: SettingsUiState): String {
    val count = state.accounts?.size ?: return state.server
    return "${state.server} · ${pluralStringResource(R.plurals.settings_account_count, count, count)}"
}

/** The iOS `chevron.left` IconButton: the glyph alone in 44 dp. */
@Composable
internal fun BackButton(onClick: () -> Unit) {
    Box(Modifier.size(44.dp).clickable(role = Role.Button, onClick = onClick), contentAlignment = Alignment.Center) {
        Icon(
            Symbols.ChevronLeft,
            contentDescription = stringResource(R.string.settings_back),
            modifier = Modifier.size(26.dp),
            tint = PlimailTheme.colors.ink,
        )
    }
}

/** A small heading (13, medium, ink2) over a card of rows; 24 under it. */
@Composable
private fun RowGroup(title: String, rows: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxWidth().padding(bottom = 24.dp)) {
        Text(
            title,
            modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 8.dp).semantics { heading() },
            style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.Medium),
            color = PlimailTheme.colors.ink2,
        )
        IosCard(Modifier.padding(horizontal = 16.dp)) {
            // Each row draws its line under it; the last one goes under the card's border (iOS `.padding(.bottom, -1)`).
            Column(
                Modifier.layout { measurable, constraints ->
                    val placeable = measurable.measure(constraints)
                    val height = (placeable.height - 1.dp.roundToPx()).coerceAtLeast(0)
                    layout(placeable.width, height) { placeable.place(0, 0) }
                },
                content = rows,
            )
        }
    }
}

/** iOS `Card`: `surfaceRaised` in a 14 rounded box with a `line` border. */
@Composable
internal fun IosCard(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val colors = PlimailTheme.colors
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = colors.surfaceRaised,
        border = BorderStroke(1.dp, colors.line),
        modifier = modifier.fillMaxWidth(),
    ) { Column(content = content) }
}

/** iOS `SettingsRow`: glyph (17, ink2, 20 wide), title (15), value (15, ink2), chevron; 48 high, a line under it. */
@Composable
internal fun SettingsLinkRow(
    icon: ImageVector,
    title: String,
    modifier: Modifier = Modifier,
    value: String? = null,
    onClick: () -> Unit,
) {
    val colors = PlimailTheme.colors
    Column(modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick)) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 47.dp).padding(horizontal = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.width(20.dp), contentAlignment = Alignment.Center) {
                Icon(icon, contentDescription = null, modifier = Modifier.size(20.dp), tint = colors.ink2)
            }
            Text(
                title,
                modifier = Modifier.padding(start = 12.dp).weight(1f),
                style = TextStyle(fontSize = 15.sp),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (value != null) {
                Text(
                    value,
                    modifier = Modifier.padding(start = 8.dp),
                    style = TextStyle(fontSize = 15.sp),
                    color = colors.ink2,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Icon(Symbols.ChevronRight, contentDescription = null, modifier = Modifier.padding(start = 12.dp).size(16.dp), tint = colors.ink2)
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(colors.line))
    }
}

/** [SettingsLinkRow] with a switch instead of the chevron: the whole row switches it, the switch in `info`. */
@Composable
internal fun SettingsSwitchRow(
    icon: ImageVector,
    title: String,
    checked: Boolean,
    modifier: Modifier = Modifier,
    onChange: (Boolean) -> Unit,
) {
    val colors = PlimailTheme.colors
    Column(modifier.fillMaxWidth().toggleable(value = checked, role = Role.Switch, onValueChange = onChange)) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 47.dp).padding(horizontal = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.width(20.dp), contentAlignment = Alignment.Center) {
                Icon(icon, contentDescription = null, modifier = Modifier.size(20.dp), tint = colors.ink2)
            }
            Text(
                title,
                modifier = Modifier.padding(start = 12.dp).weight(1f),
                style = TextStyle(fontSize = 15.sp),
                color = colors.ink,
            )
            Switch(
                checked = checked,
                onCheckedChange = null,
                modifier = Modifier.padding(start = 12.dp),
                colors = SwitchDefaults.colors(checkedTrackColor = colors.info, checkedBorderColor = colors.info),
            )
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(colors.line))
    }
}

@Composable
internal fun themeLabel(mode: ThemeMode): String = stringResource(
    when (mode) {
        ThemeMode.System -> R.string.settings_theme_system
        ThemeMode.Light -> R.string.settings_theme_light
        ThemeMode.Dark -> R.string.settings_theme_dark
    },
)
