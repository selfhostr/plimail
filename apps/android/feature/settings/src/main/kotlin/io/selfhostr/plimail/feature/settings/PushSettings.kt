package io.selfhostr.plimail.feature.settings

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.size
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.push.FcmUnavailableException
import io.selfhostr.plimail.core.push.PushChoice
import io.selfhostr.plimail.core.push.PushNotConfiguredException
import io.selfhostr.plimail.core.push.PushRegistrar
import io.selfhostr.plimail.core.push.ServerPush
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.io.IOException
import javax.inject.Inject

// ---- Notifications: push on this phone, then the accounts ------------------------------------------------------

/** Whether this phone can get pushes at all. */
enum class PushAvailability {
    Loading,

    /** A build without a Firebase project (`plimail.fcm.*`). */
    NoAppConfig,

    /** The server has no relay (`push.config` answers `relayUrl: null`). */
    NoServerRelay,
    Ready,

    /** `push.config` could not be read. */
    Failed,
}

enum class PushError(@StringRes val message: Int) {
    Network(R.string.settings_error_network),
    TooManyDevices(R.string.settings_push_error_too_many),
    NoPlayServices(R.string.settings_push_error_play_services),
    PermissionDenied(R.string.settings_push_error_permission),
    Failed(R.string.settings_push_error_failed),
}

data class PushUiState(
    val availability: PushAvailability = PushAvailability.Loading,
    val enabled: Boolean = false,
    val previews: Boolean = false,
    /** A registration or unregistration under way: the switches wait. */
    val busy: Boolean = false,
    val error: PushError? = null,
)

/** "Sur ce téléphone" and "Afficher l'expéditeur et l'objet" (`PushRegistrar`). */
@HiltViewModel
class PushSettingsViewModel @Inject constructor(private val push: PushRegistrar) : ViewModel() {
    private val _state = MutableStateFlow(PushUiState())
    val state: StateFlow<PushUiState> = _state.asStateFlow()

    init {
        load()
    }

    fun load() {
        if (!push.available) {
            _state.value = PushUiState(availability = PushAvailability.NoAppConfig)
            return
        }
        _state.update { it.copy(availability = PushAvailability.Loading, error = null) }
        viewModelScope.launch {
            val choice = guard { push.choice() }.getOrDefault(PushChoice(enabled = false, previews = false))
            _state.update { it.copy(enabled = choice.enabled, previews = choice.previews) }
            guard { push.serverPush() }
                .onSuccess { server ->
                    val availability = if (server == ServerPush.Ready) PushAvailability.Ready else PushAvailability.NoServerRelay
                    _state.update { it.copy(availability = availability) }
                }
                .onFailure { e -> _state.update { it.copy(availability = PushAvailability.Failed, error = e.pushError) } }
        }
    }

    /** Registers this phone (the caller has the notification permission) or unregisters it. */
    fun setEnabled(on: Boolean) = change({ it.copy(enabled = on) }, { it.copy(enabled = !on) }) {
        if (on) push.enable(_state.value.previews) else push.disable()
    }

    fun setPreviews(on: Boolean) = change({ it.copy(previews = on) }, { it.copy(previews = !on) }) { push.setPreviews(on) }

    /** Android refused the notification permission: push stays off. */
    fun permissionDenied() = _state.update { it.copy(enabled = false, error = PushError.PermissionDenied) }

    /** The switch moves at once and goes back if the change fails. */
    private fun change(apply: (PushUiState) -> PushUiState, undo: (PushUiState) -> PushUiState, block: suspend () -> Unit) {
        if (_state.value.busy) return
        _state.update { apply(it).copy(busy = true, error = null) }
        viewModelScope.launch {
            guard { block() }
                .onSuccess { _state.update { it.copy(busy = false) } }
                .onFailure { e ->
                    _state.update {
                        if (e is PushNotConfiguredException) {
                            it.copy(busy = false, enabled = false, availability = PushAvailability.NoServerRelay)
                        } else {
                            undo(it).copy(busy = false, error = e.pushError)
                        }
                    }
                }
        }
    }

    private suspend fun <T> guard(block: suspend () -> T): Result<T> = try {
        Result.success(block())
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Result.failure(e)
    }

    private val Throwable.pushError: PushError
        get() = when {
            this is IOException -> PushError.Network
            this is ApiException && status == 409 -> PushError.TooManyDevices
            this is FcmUnavailableException -> PushError.NoPlayServices
            else -> PushError.Failed
        }
}

interface PushActions {
    fun setEnabled(on: Boolean) {}
    fun setPreviews(on: Boolean) {}
    fun retry() {}
    fun openSystemSettings() {}
}

@Composable
fun NotificationsRoute(
    onBack: () -> Unit,
    viewModel: AccountsViewModel = hiltViewModel(),
    pushViewModel: PushSettingsViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val push by pushViewModel.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    // Notifications of the app turned off in Android, or the permission taken back: checked on each return.
    var blocked by remember { mutableStateOf(false) }
    LifecycleResumeEffect(Unit) {
        blocked = !NotificationManagerCompat.from(context).areNotificationsEnabled()
        onPauseOrDispose {}
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) pushViewModel.setEnabled(true) else pushViewModel.permissionDenied()
        blocked = !NotificationManagerCompat.from(context).areNotificationsEnabled()
    }
    val pushActions = object : PushActions {
        override fun setEnabled(on: Boolean) {
            val ask = on && Build.VERSION.SDK_INT >= 33 &&
                ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
            if (ask) permission.launch(Manifest.permission.POST_NOTIFICATIONS) else pushViewModel.setEnabled(on)
        }

        override fun setPreviews(on: Boolean) = pushViewModel.setPreviews(on)
        override fun retry() = pushViewModel.load()
        override fun openSystemSettings() {
            val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
            runCatching { context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
        }
    }
    NotificationsScreen(state, viewModel.actions(onBack), push, pushActions, blocked)
}

/**
 * Notifications: this phone's push first ("Sur ce téléphone", previews), then one switch per account
 * (`notificationsMuted` of the server, shared with the web). [blocked]: Android does not let the app notify.
 */
@Composable
fun NotificationsScreen(
    state: AccountsUiState,
    actions: AccountsActions,
    push: PushUiState = PushUiState(),
    pushActions: PushActions = object : PushActions {},
    blocked: Boolean = false,
) {
    SettingsSubScreen(stringResource(R.string.settings_notifications), onBack = actions::back) {
        SettingsGroup { PushRows(push, pushActions) }
        val warning = when {
            push.error == PushError.PermissionDenied -> push.error
            push.enabled && blocked -> PushError.PermissionDenied
            else -> null
        }
        if (warning != null) {
            SystemBlocked(pushActions::openSystemSettings)
        } else if (push.error != null && push.availability != PushAvailability.Failed) {
            Text(stringResource(push.error.message), style = TextStyle(fontSize = FontSize.md), color = PlimailTheme.colors.warningInk)
        }
        if (push.availability == PushAvailability.Ready) FootNote(stringResource(R.string.settings_push_note))

        Section(stringResource(R.string.settings_push_accounts)) {
            if (state.accounts.isEmpty()) {
                LoadingOrError(state.loading, state.error, actions::retry)
            } else {
                state.accounts.forEachIndexed { i, a ->
                    if (i > 0) GroupDivider()
                    val on = !a.notificationsMuted
                    SettingsRow(
                        a.name,
                        supporting = a.email,
                        role = Role.Switch,
                        onClick = { actions.setNotifications(a.id, !on) },
                        trailing = { PlimailSwitch(on, enabled = a.id !in state.saving) },
                    )
                }
            }
        }
        ErrorLine(state.error.takeIf { state.accounts.isNotEmpty() })
        FootNote(stringResource(R.string.settings_notifications_note))
    }
}

@Composable
private fun PushRows(push: PushUiState, actions: PushActions) {
    val phone = stringResource(R.string.settings_push_phone)
    when (push.availability) {
        PushAvailability.Ready -> {
            SettingsRow(
                phone,
                supporting = stringResource(R.string.settings_push_phone_supporting),
                role = Role.Switch,
                onClick = if (push.busy) null else ({ actions.setEnabled(!push.enabled) }),
                trailing = { PlimailSwitch(push.enabled, enabled = !push.busy) },
            )
            GroupDivider()
            val canPreview = push.enabled && !push.busy
            SettingsRow(
                stringResource(R.string.settings_push_previews),
                supporting = stringResource(R.string.settings_push_previews_supporting),
                labelColor = if (push.enabled) null else PlimailTheme.colors.ink3,
                role = Role.Switch,
                onClick = if (canPreview) ({ actions.setPreviews(!push.previews) }) else null,
                trailing = { PlimailSwitch(push.previews, enabled = canPreview) },
            )
        }
        PushAvailability.Loading -> SettingsRow(
            phone,
            trailing = { CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp) },
        )
        PushAvailability.NoAppConfig -> SettingsRow(
            phone,
            supporting = stringResource(R.string.settings_push_no_app_config),
            labelColor = PlimailTheme.colors.ink3,
            trailing = { PlimailSwitch(false, enabled = false) },
        )
        PushAvailability.NoServerRelay -> SettingsRow(
            phone,
            supporting = stringResource(R.string.settings_push_no_relay),
            labelColor = PlimailTheme.colors.ink3,
            trailing = { PlimailSwitch(false, enabled = false) },
        )
        PushAvailability.Failed -> SettingsRow(
            phone,
            supporting = stringResource((push.error ?: PushError.Failed).message),
            supportingColor = PlimailTheme.colors.warningInk,
            trailing = { TextButton(onClick = actions::retry) { Text(stringResource(R.string.settings_retry)) } },
        )
    }
}

/** Android does not let Plimail notify: say so, and the way to its settings. */
@Composable
private fun SystemBlocked(openSettings: () -> Unit) {
    SettingsGroup {
        SettingsRow(
            stringResource(R.string.settings_push_blocked),
            supporting = stringResource(R.string.settings_push_blocked_supporting),
            labelColor = PlimailTheme.colors.warningInk,
            chevron = true,
            onClick = openSettings,
        )
    }
}

@Composable
private fun PlimailSwitch(checked: Boolean, enabled: Boolean) {
    // The row takes the click (role Switch): the switch only shows the state.
    Switch(
        checked = checked,
        onCheckedChange = null,
        enabled = enabled,
        colors = SwitchDefaults.colors(checkedTrackColor = PlimailTheme.colors.signal),
    )
}
