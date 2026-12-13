package io.selfhostr.plimail.feature.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.PlimailTheme

interface AccountsActions {
    fun back() {}
    fun retry() {}
    fun setNotifications(id: String, on: Boolean) {}
    /** [id] null: a new account. */
    fun open(id: String?) {}
}

internal fun AccountsViewModel.actions(onBack: () -> Unit, onOpen: (String?) -> Unit = {}) = object : AccountsActions {
    override fun back() = onBack()
    override fun open(id: String?) = onOpen(id)
    override fun retry() = load()
    override fun setNotifications(id: String, on: Boolean) = this@actions.setNotifications(id, on)
}

@Composable
fun AccountsRoute(onBack: () -> Unit, onOpen: (String?) -> Unit = {}, viewModel: AccountsViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    // Back from the form: an account added, edited or removed.
    LifecycleResumeEffect(Unit) {
        viewModel.load()
        onPauseOrDispose {}
    }
    AccountsScreen(state, viewModel.actions(onBack, onOpen))
}

/** Comptes mail: each account with its colour and address (a sync error in red), and the form to add or edit one. */
@Composable
fun AccountsScreen(state: AccountsUiState, actions: AccountsActions) {
    val colors = PlimailTheme.colors
    SettingsSubScreen(stringResource(R.string.settings_accounts), onBack = actions::back) {
        if (state.accounts.isEmpty()) {
            LoadingOrError(state.loading, state.error, actions::retry)
            if (!state.loading && state.error == null) FootNote(stringResource(R.string.settings_accounts_empty))
        }
        if (state.accounts.isNotEmpty() || (!state.loading && state.error == null)) {
            SettingsGroup {
                state.accounts.forEach { a ->
                    SettingsRow(
                        a.name,
                        chevron = true,
                        onClick = { actions.open(a.id) },
                        supporting = a.syncError ?: if (!a.enabled) stringResource(R.string.settings_account_disabled) else a.email,
                        supportingColor = if (a.syncError != null) colors.warningInk else null,
                        trailing = { AccountDot(a.color, error = a.syncError != null) },
                    )
                    GroupDivider()
                }
                SettingsRow(stringResource(R.string.settings_account_add), icon = SettingsIcons.Add, onClick = { actions.open(null) })
            }
        }
        FootNote(stringResource(R.string.settings_accounts_web))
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
