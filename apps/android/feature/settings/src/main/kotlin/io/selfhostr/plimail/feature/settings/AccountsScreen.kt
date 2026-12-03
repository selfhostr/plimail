package io.selfhostr.plimail.feature.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.PlimailTheme

interface AccountsActions {
    fun back() {}
    fun retry() {}
    fun setNotifications(id: String, on: Boolean) {}
}

private fun AccountsViewModel.actions(onBack: () -> Unit) = object : AccountsActions {
    override fun back() = onBack()
    override fun retry() = load()
    override fun setNotifications(id: String, on: Boolean) = this@actions.setNotifications(id, on)
}

@Composable
fun AccountsRoute(onBack: () -> Unit, viewModel: AccountsViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    AccountsScreen(state, viewModel.actions(onBack))
}

@Composable
fun NotificationsRoute(onBack: () -> Unit, viewModel: AccountsViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    NotificationsScreen(state, viewModel.actions(onBack))
}

/** Comptes mail: each account with its colour and address; a sync error in red. Adding one is on the web. */
@Composable
fun AccountsScreen(state: AccountsUiState, actions: AccountsActions) {
    val colors = PlimailTheme.colors
    SettingsSubScreen(stringResource(R.string.settings_accounts), onBack = actions::back) {
        if (state.accounts.isEmpty()) {
            LoadingOrError(state.loading, state.error, actions::retry)
            if (!state.loading && state.error == null) FootNote(stringResource(R.string.settings_accounts_empty))
        } else {
            SettingsGroup {
                state.accounts.forEachIndexed { i, a ->
                    if (i > 0) GroupDivider()
                    SettingsRow(
                        a.name,
                        supporting = a.syncError ?: if (!a.enabled) stringResource(R.string.settings_account_disabled) else a.email,
                        supportingColor = if (a.syncError != null) colors.warningInk else null,
                        trailing = { AccountDot(a.color, error = a.syncError != null) },
                    )
                }
            }
        }
        FootNote(stringResource(R.string.settings_accounts_web))
    }
}

/** Notifications: one switch per account (`notificationsMuted` of the server, shared with the web). */
@Composable
fun NotificationsScreen(state: AccountsUiState, actions: AccountsActions) {
    SettingsSubScreen(stringResource(R.string.settings_notifications), onBack = actions::back) {
        ErrorLine(state.error.takeIf { state.accounts.isNotEmpty() })
        if (state.accounts.isEmpty()) {
            LoadingOrError(state.loading, state.error, actions::retry)
        } else {
            SettingsGroup {
                state.accounts.forEachIndexed { i, a ->
                    if (i > 0) GroupDivider()
                    val on = !a.notificationsMuted
                    SettingsRow(
                        a.name,
                        supporting = a.email,
                        role = Role.Switch,
                        onClick = { actions.setNotifications(a.id, !on) },
                        trailing = {
                            Switch(
                                checked = on,
                                onCheckedChange = null,
                                enabled = a.id !in state.saving,
                                colors = SwitchDefaults.colors(checkedTrackColor = PlimailTheme.colors.signal),
                            )
                        },
                    )
                }
            }
        }
        FootNote(stringResource(R.string.settings_notifications_note))
    }
}

/** The account's colour; red when its sync fails. */
@Composable
private fun AccountDot(hex: String, error: Boolean) {
    val color = if (error) PlimailTheme.colors.warning else parseHex(hex) ?: PlimailTheme.colors.ink3
    Box(Modifier.size(10.dp).clip(CircleShape).background(color))
}

internal fun parseHex(hex: String): Color? {
    val h = hex.removePrefix("#")
    if (h.length != 6 || !h.all { it.isDigit() || it.lowercaseChar() in 'a'..'f' }) return null
    return Color(0xFF000000 or h.toLong(16))
}
