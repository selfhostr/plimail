package io.selfhostr.plimail.feature.settings

import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.foundation.layout.size
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.api.models.AuthDevice
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import java.time.OffsetDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale

// ---- Apparence -------------------------------------------------------------------------------------------------

@Composable
fun AppearanceRoute(onBack: () -> Unit, viewModel: AppearanceViewModel = hiltViewModel()) {
    val mode by viewModel.mode.collectAsStateWithLifecycle()
    AppearanceScreen(mode, onBack = onBack, onSelect = viewModel::select)
}

/** Système, Clair or Sombre; applied at once to the whole app. */
@Composable
fun AppearanceScreen(mode: ThemeMode, onBack: () -> Unit, onSelect: (ThemeMode) -> Unit) {
    SettingsSubScreen(stringResource(R.string.settings_appearance), onBack = onBack) {
        SettingsGroup {
            ThemeMode.entries.forEachIndexed { i, m ->
                if (i > 0) GroupDivider()
                SettingsRow(
                    themeLabel(m),
                    role = Role.RadioButton,
                    onClick = { onSelect(m) },
                    trailing = {
                        if (m == mode) {
                            Icon(SettingsIcons.Check, contentDescription = stringResource(R.string.settings_selected), modifier = Modifier.size(20.dp), tint = PlimailTheme.colors.info)
                        }
                    },
                )
            }
        }
        FootNote(stringResource(R.string.settings_appearance_note))
    }
}

// ---- Appareils connectés ---------------------------------------------------------------------------------------

interface DevicesActions {
    fun back() {}
    fun retry() {}
    fun askRevoke(device: AuthDevice) {}
    fun cancelRevoke() {}
    fun revoke() {}
}

@Composable
fun DevicesRoute(onBack: () -> Unit, viewModel: DevicesViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    DevicesScreen(
        state,
        object : DevicesActions {
            override fun back() = onBack()
            override fun retry() = viewModel.load()
            override fun askRevoke(device: AuthDevice) = viewModel.askRevoke(device)
            override fun cancelRevoke() = viewModel.cancelRevoke()
            override fun revoke() = viewModel.revoke()
        },
    )
}

@Composable
fun DevicesScreen(state: DevicesUiState, actions: DevicesActions) {
    val colors = PlimailTheme.colors
    SettingsSubScreen(stringResource(R.string.settings_devices), onBack = actions::back) {
        ErrorLine(state.error.takeIf { state.devices.isNotEmpty() })
        if (state.devices.isEmpty()) {
            LoadingOrError(state.loading, state.error, actions::retry)
        } else {
            SettingsGroup {
                state.devices.forEachIndexed { i, d ->
                    if (i > 0) GroupDivider()
                    val seen = d.lastUsedAt?.let(::formatDate)
                    SettingsRow(
                        d.name,
                        supporting = when {
                            d.current -> stringResource(R.string.settings_device_current)
                            seen != null -> stringResource(R.string.settings_device_seen, seen)
                            else -> d.platform
                        },
                        supportingColor = if (d.current) colors.signal else null,
                        onClick = if (d.current || state.revoking == d.id) null else ({ actions.askRevoke(d) }),
                        trailing = {
                            if (!d.current) Text(stringResource(R.string.settings_device_revoke), color = colors.warningInk)
                        },
                    )
                }
            }
        }
        FootNote(stringResource(R.string.settings_devices_note))
    }
    state.confirm?.let { d ->
        AlertDialog(
            onDismissRequest = actions::cancelRevoke,
            title = { Text(stringResource(R.string.settings_device_revoke_title)) },
            text = { Text(stringResource(R.string.settings_device_revoke_body, d.name)) },
            confirmButton = { TextButton(onClick = actions::revoke) { Text(stringResource(R.string.settings_device_revoke), color = colors.warningInk) } },
            dismissButton = { TextButton(onClick = actions::cancelRevoke) { Text(stringResource(R.string.settings_cancel)) } },
        )
    }
}

/** `2026-12-03T10:00:00.000Z` as "3 déc. 2026"; the raw text if it does not parse. */
internal fun formatDate(iso: String): String = runCatching {
    OffsetDateTime.parse(iso).format(DateTimeFormatter.ofPattern("d MMM yyyy", Locale.FRENCH))
}.getOrDefault(iso)

// ---- À propos --------------------------------------------------------------------------------------------------

@Composable
fun AboutRoute(onBack: () -> Unit, appVersion: String, viewModel: AboutViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    AboutScreen(state.copy(appVersion = appVersion), onBack)
}

@Composable
fun AboutScreen(state: AboutUiState, onBack: () -> Unit) {
    val uri = LocalUriHandler.current
    SettingsSubScreen(stringResource(R.string.settings_about), onBack = onBack) {
        SettingsGroup {
            SettingsRow(stringResource(R.string.settings_about_app), value = state.appVersion)
            GroupDivider()
            SettingsRow(
                stringResource(R.string.settings_about_server),
                supporting = state.server,
                value = state.serverVersion ?: if (state.serverError) stringResource(R.string.settings_about_unknown) else "…",
            )
        }
        SettingsGroup {
            SettingsRow(stringResource(R.string.settings_about_source), supporting = SOURCE_URL, chevron = true, onClick = { uri.openUri(SOURCE_URL) })
            GroupDivider()
            SettingsRow(stringResource(R.string.settings_about_license), value = "MIT")
        }
    }
}

private const val SOURCE_URL = "https://github.com/selfhostr/plimail"
