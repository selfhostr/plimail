package io.selfhostr.plimail.feature.settings

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.MainTab
import io.selfhostr.plimail.core.designsystem.MainTabBar
import io.selfhostr.plimail.core.designsystem.PlimailIcons
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Space
import java.util.Locale

/** The rows of Réglages that open a screen. */
/** [ScanQr]: the QR scan of the sign-in module, to approve a browser that shows a sign-in code (flow B). */
enum class SettingsEntry { Accounts, Signatures, Rules, Labels, AutoReply, Notifications, Appearance, Lock, Devices, ScanQr, About, Pgp }

interface SettingsActions {
    fun open(entry: SettingsEntry) {}
    fun signOut() {}
}

@Composable
fun SettingsRoute(onOpen: (SettingsEntry) -> Unit, onTab: (MainTab) -> Unit = {}, viewModel: SettingsViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    // Back from a sub-screen: the counts may have changed.
    LifecycleResumeEffect(Unit) {
        viewModel.refresh()
        onPauseOrDispose {}
    }
    SettingsScreen(
        state,
        object : SettingsActions {
            override fun open(entry: SettingsEntry) = onOpen(entry)
            override fun signOut() = viewModel.signOut()
        },
        onTab,
    )
}

@Composable
fun SettingsScreen(state: SettingsUiState, actions: SettingsActions, onTab: (MainTab) -> Unit = {}) {
    val colors = PlimailTheme.colors
    var confirm by rememberSaveable { mutableStateOf(false) }
    Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(Modifier.fillMaxSize()) {
            Column(
                modifier = Modifier.weight(1f).fillMaxWidth().statusBarsPadding().verticalScroll(rememberScrollState())
                    .padding(start = Space.s8, end = Space.s8, top = Space.s6, bottom = Space.s8),
                verticalArrangement = Arrangement.spacedBy(22.dp),
            ) {
                Text(
                    stringResource(R.string.settings_title),
                    modifier = Modifier.semantics { heading() },
                    style = TextStyle(fontSize = 30.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                )
                UserCard(state)
                SettingsGroup {
                    SettingsRow(
                        stringResource(R.string.settings_accounts),
                        icon = SettingsIcons.Accounts,
                        value = state.accountCount?.toString(),
                        chevron = true,
                        onClick = { actions.open(SettingsEntry.Accounts) },
                    )
                    GroupDivider()
                    SettingsRow(stringResource(R.string.settings_signatures), icon = SettingsIcons.Signatures, chevron = true, onClick = { actions.open(SettingsEntry.Signatures) })
                    GroupDivider()
                    SettingsRow(stringResource(R.string.settings_rules), icon = SettingsIcons.Rules, chevron = true, onClick = { actions.open(SettingsEntry.Rules) })
                    GroupDivider()
                    SettingsRow(stringResource(R.string.settings_labels), icon = SettingsIcons.Labels, chevron = true, onClick = { actions.open(SettingsEntry.Labels) })
                    GroupDivider()
                    SettingsRow(stringResource(R.string.settings_autoreply), icon = SettingsIcons.AutoReply, chevron = true, onClick = { actions.open(SettingsEntry.AutoReply) })
                    GroupDivider()
                    SettingsRow(stringResource(R.string.settings_pgp), icon = SettingsIcons.Key, chevron = true, onClick = { actions.open(SettingsEntry.Pgp) })
                    GroupDivider()
                    SettingsRow(
                        stringResource(R.string.settings_notifications),
                        icon = SettingsIcons.Notifications,
                        value = notificationsValue(state),
                        chevron = true,
                        onClick = { actions.open(SettingsEntry.Notifications) },
                    )
                    GroupDivider()
                    SettingsRow(
                        stringResource(R.string.settings_appearance),
                        icon = SettingsIcons.Appearance,
                        value = themeLabel(state.theme),
                        chevron = true,
                        onClick = { actions.open(SettingsEntry.Appearance) },
                    )
                }
                SettingsGroup {
                    SettingsRow(
                        stringResource(R.string.settings_lock),
                        icon = SettingsIcons.Lock,
                        value = lockValue(state.lock),
                        chevron = true,
                        onClick = { actions.open(SettingsEntry.Lock) },
                    )
                    GroupDivider()
                    SettingsRow(
                        stringResource(R.string.settings_devices),
                        icon = SettingsIcons.Devices,
                        value = state.deviceCount?.toString(),
                        chevron = true,
                        onClick = { actions.open(SettingsEntry.Devices) },
                    )
                    GroupDivider()
                    SettingsRow(
                        stringResource(R.string.settings_scan_qr),
                        icon = PlimailIcons.ScanQr,
                        supporting = stringResource(R.string.settings_scan_qr_note),
                        chevron = true,
                        onClick = { actions.open(SettingsEntry.ScanQr) },
                    )
                    GroupDivider()
                    SettingsRow(stringResource(R.string.settings_about), icon = SettingsIcons.About, chevron = true, onClick = { actions.open(SettingsEntry.About) })
                }
                Surface(
                    onClick = { confirm = true },
                    enabled = !state.signingOut,
                    shape = RoundedCornerShape(16.dp),
                    color = colors.surfaceRaised,
                    border = BorderStroke(1.dp, colors.line),
                    modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp),
                ) {
                    Box(contentAlignment = Alignment.Center, modifier = Modifier.heightIn(min = 50.dp)) {
                        if (state.signingOut) {
                            CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp, color = colors.warningInk)
                        } else {
                            Text(stringResource(R.string.settings_sign_out), style = TextStyle(fontSize = FontSize.input, fontWeight = FontWeight.Medium), color = colors.warningInk)
                        }
                    }
                }
            }
            MainTabBar(selected = MainTab.Settings, onSelect = onTab)
        }
    }
    if (confirm) {
        AlertDialog(
            onDismissRequest = { confirm = false },
            title = { Text(stringResource(R.string.settings_sign_out_title)) },
            text = { Text(stringResource(R.string.settings_sign_out_body)) },
            confirmButton = {
                TextButton(onClick = { confirm = false; actions.signOut() }) {
                    Text(stringResource(R.string.settings_sign_out), color = colors.warningInk)
                }
            },
            dismissButton = { TextButton(onClick = { confirm = false }) { Text(stringResource(R.string.settings_cancel)) } },
        )
    }
}

@Composable
private fun UserCard(state: SettingsUiState) {
    val colors = PlimailTheme.colors
    Surface(
        shape = RoundedCornerShape(16.dp),
        color = colors.surfaceRaised,
        border = BorderStroke(1.dp, colors.line),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier.padding(Space.s7),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Space.s7),
        ) {
            Box(Modifier.size(48.dp).clip(CircleShape).background(colors.lineStrong), contentAlignment = Alignment.Center) {
                Text(
                    state.username.firstOrNull()?.uppercase(Locale.FRENCH) ?: "?",
                    style = TextStyle(fontSize = 18.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                )
            }
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(Space.s1)) {
                Text(state.username, style = TextStyle(fontSize = FontSize.input, fontWeight = FontWeight.SemiBold), color = colors.ink)
                val count = state.accountCount
                Text(
                    if (count == null) state.server else "${state.server} · ${pluralStringResource(R.plurals.settings_account_count, count, count)}",
                    style = TextStyle(fontSize = FontSize.md),
                    color = colors.ink2,
                )
            }
        }
    }
}

@Composable
private fun notificationsValue(state: SettingsUiState): String? {
    val total = state.accountCount ?: return null
    val on = state.notifiedCount ?: return null
    return when {
        total == 0 -> null
        on == total -> stringResource(R.string.settings_notifications_on)
        on == 0 -> stringResource(R.string.settings_notifications_off)
        else -> stringResource(R.string.settings_notifications_some, on, total)
    }
}

/** "30 min" as in the mockup, "Désactivé" without a PIN or a delay. */
@Composable
internal fun lockValue(lock: io.selfhostr.plimail.core.auth.LockSettings): String =
    if (lock.enabled) stringResource(R.string.settings_lock_minutes, lock.autoLockMinutes) else stringResource(R.string.settings_lock_off)

@Composable
internal fun themeLabel(mode: ThemeMode): String = stringResource(
    when (mode) {
        ThemeMode.System -> R.string.settings_theme_system
        ThemeMode.Light -> R.string.settings_theme_light
        ThemeMode.Dark -> R.string.settings_theme_dark
    },
)
