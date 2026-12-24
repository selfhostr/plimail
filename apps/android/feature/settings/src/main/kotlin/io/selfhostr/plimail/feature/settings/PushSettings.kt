package io.selfhostr.plimail.feature.settings

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.StringRes
import android.app.TimePickerDialog
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.Alignment
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.OnAccent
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
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.NotificationPlaces
import io.selfhostr.plimail.core.push.FcmUnavailableException
import io.selfhostr.plimail.core.push.NotificationPreview
import io.selfhostr.plimail.core.push.PushChoice
import io.selfhostr.plimail.core.push.PushNotConfiguredException
import io.selfhostr.plimail.core.push.PushProblem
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
    /** Aperçu des notifications, chosen on this phone. */
    val preview: NotificationPreview = NotificationPreview.Hidden,
    /** A registration or unregistration under way: the switches wait. */
    val busy: Boolean = false,
    val error: PushError? = null,
    /** This phone gets nothing any more and could not put it right by itself: a sentence and « Réactiver ». */
    val problem: PushProblem? = null,
)

/** "Sur ce téléphone" and « Aperçu des notifications » (`PushRegistrar`). */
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
            readChoice()
            // At most once an hour, whoever asks; what it puts right is never shown.
            guard { push.refresh() }
            readChoice()
            guard { push.serverPush() }
                .onSuccess { server ->
                    val availability = if (server == ServerPush.Ready) PushAvailability.Ready else PushAvailability.NoServerRelay
                    _state.update { it.copy(availability = availability) }
                }
                .onFailure { e -> _state.update { it.copy(availability = PushAvailability.Failed, error = e.pushError) } }
        }
    }

    private suspend fun readChoice() {
        val choice = guard { push.choice() }.getOrDefault(PushChoice(enabled = false, previews = false))
        _state.update { it.copy(enabled = choice.enabled, preview = choice.preview, problem = choice.problem) }
    }

    /** « Réactiver ». */
    fun repair() = change({ it }, { it }) {
        push.repair()
        readChoice()
    }

    /** Registers this phone (the caller has the notification permission) or unregisters it. */
    fun setEnabled(on: Boolean) = change({ it.copy(enabled = on, problem = null) }, { it.copy(enabled = !on) }) {
        if (on) push.enable(_state.value.preview.asksServerForPreviews) else push.disable()
    }

    fun setPreview(preview: NotificationPreview) {
        val before = _state.value.preview
        if (before == preview) return
        change({ it.copy(preview = preview) }, { it.copy(preview = before) }) { push.setPreview(preview) }
    }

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
    fun setPreview(preview: NotificationPreview) {}
    fun retry() {}
    fun repair() {}
    fun openSystemSettings() {}
}

@Composable
fun NotificationsRoute(
    onBack: () -> Unit,
    viewModel: AccountsViewModel = hiltViewModel(),
    pushViewModel: PushSettingsViewModel = hiltViewModel(),
    quietViewModel: QuietHoursViewModel = hiltViewModel(),
    chatDefaultViewModel: ChatDefaultViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val chatDefault by chatDefaultViewModel.state.collectAsStateWithLifecycle()
    val quiet by quietViewModel.state.collectAsStateWithLifecycle()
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

        override fun setPreview(preview: NotificationPreview) = pushViewModel.setPreview(preview)
        override fun retry() = pushViewModel.load()
        override fun repair() = pushViewModel.repair()
        override fun openSystemSettings() {
            val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
            runCatching { context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
        }
    }
    NotificationsScreen(state, viewModel.actions(onBack), push, pushActions, blocked, quiet, quietViewModel, chatDefault, chatDefaultViewModel)
}

/**
 * Notifications (iOS NotificationsView): this phone's push and « Aperçu des notifications », one switch per account
 * (`notificationsMuted`, shared with the web), then « Heures calmes » (`quietHours`, shared with the web too).
 * « Sur ce téléphone » is Android's own: the phone registers for push and asks for the permission only then.
 * [blocked]: Android does not let the app notify.
 */
@Composable
fun NotificationsScreen(
    state: AccountsUiState,
    actions: AccountsActions,
    push: PushUiState = PushUiState(),
    pushActions: PushActions = object : PushActions {},
    blocked: Boolean = false,
    quiet: QuietHoursUiState = QuietHoursUiState(),
    quietActions: QuietHoursActions = object : QuietHoursActions {},
    chatDefault: ChatDefaultUiState = ChatDefaultUiState(),
    chatDefaultActions: ChatDefaultActions = object : ChatDefaultActions {},
) {
    SettingsSubScreen(stringResource(R.string.settings_notifications), onBack = actions::back) {
        IosCard {
            PushRow(push, pushActions)
            val previews = NotificationPreview.entries
            PickerRow(
                stringResource(R.string.settings_push_preview),
                options = previews.map { stringResource(previewLabel(it)) },
                selected = previews.indexOf(push.preview),
                enabled = !push.busy,
                line = false,
            ) { pushActions.setPreview(previews[it]) }
        }
        val warning = when {
            push.error == PushError.PermissionDenied -> push.error
            push.enabled && blocked -> PushError.PermissionDenied
            else -> null
        }
        // Android's own refusal first: nothing the app repairs would show.
        if (push.problem != null && warning == null && push.availability == PushAvailability.Ready) PushLost(push, pushActions::repair)
        if (warning != null) {
            SystemBlocked(pushActions::openSystemSettings)
        } else if (push.error != null && push.availability != PushAvailability.Failed) {
            Text(stringResource(push.error.message), style = TextStyle(fontSize = FontSize.md), color = PlimailTheme.colors.warningInk)
        }
        Footnote(stringResource(previewExplanation(push.preview)) + " " + stringResource(R.string.settings_preview_system))

        if (state.accounts.isEmpty()) {
            LoadingOrError(state.loading, state.error, actions::retry)
        } else {
            if (state.byPlace) {
                // A server that tells the computer from the phone: one switch for each, and the default of the Messagerie.
                PageLabel(stringResource(R.string.settings_push_by_source), Modifier.padding(top = 4.dp))
                IosCard {
                    state.accounts.forEachIndexed { i, a ->
                        AccountPlacesRow(a, enabled = a.id !in state.saving, line = i < state.accounts.lastIndex) { place, on ->
                            actions.setPlace(a.id, place, on)
                        }
                    }
                }
                ErrorLine(state.error)
                Footnote(stringResource(R.string.settings_push_places_note))
                val view = chatPlacesView(chatDefault, state.byPlace)
                if (view.show) {
                    PageLabel(stringResource(R.string.settings_push_chat), Modifier.padding(top = 4.dp))
                    IosCard {
                        if (view.showDefault) {
                            PlaceSwitches(
                                title = stringResource(R.string.settings_push_chat_default),
                                name = stringResource(R.string.settings_push_chat),
                                choice = chatDefault.choice ?: NotificationPlaces.ALL,
                                enabled = chatDefault.choice != null,
                                line = view.lines.isNotEmpty() || view.moreButton,
                                onChange = chatDefaultActions::setPlace,
                            )
                        }
                        view.lines.forEachIndexed { i, c ->
                            PlaceSwitches(
                                title = if (c.isTeam) "# ${c.name}" else c.name,
                                name = c.name,
                                choice = c.choice,
                                enabled = true,
                                line = i < view.lines.lastIndex || view.moreButton,
                                onChange = { place, on -> chatDefaultActions.setConversationPlace(c.id, place, on) },
                            )
                        }
                        if (view.moreButton) {
                            Text(
                                if (chatDefault.showAll) stringResource(R.string.settings_push_chat_differing) else stringResource(R.string.settings_push_chat_all, view.all),
                                style = TextStyle(fontSize = 15.sp),
                                color = PlimailTheme.colors.info,
                                modifier = Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = chatDefaultActions::toggleAll).padding(horizontal = 14.dp, vertical = 14.dp),
                            )
                        }
                    }
                    ErrorLine(chatDefault.error)
                    if (view.showDefault) Footnote(stringResource(R.string.settings_push_chat_note))
                }
            } else {
                PageLabel(stringResource(R.string.settings_push_by_account), Modifier.padding(top = 4.dp))
                IosCard {
                    state.accounts.forEachIndexed { i, a ->
                        AccountSwitchRow(a, enabled = a.id !in state.saving, line = i < state.accounts.lastIndex) {
                            actions.setNotifications(a.id, it)
                        }
                    }
                }
                ErrorLine(state.error)
                Footnote(stringResource(R.string.settings_push_accounts_note))
            }
        }

        IosCard {
            val hours = quiet.hours
            ToggleRow(stringResource(R.string.settings_quiet), hours.enabled, enabled = quiet.loaded, line = hours.enabled) {
                quietActions.setEnabled(it)
            }
            if (hours.enabled) {
                TimeRow(stringResource(R.string.settings_quiet_from), hours.start, quiet.loaded, line = true, onPick = quietActions::setStart)
                TimeRow(stringResource(R.string.settings_quiet_to), hours.end, quiet.loaded, line = false, onPick = quietActions::setEnd)
            }
        }
        Footnote(stringResource(R.string.settings_quiet_note))
        ErrorLine(quiet.error)
    }
}

@StringRes
internal fun previewLabel(preview: NotificationPreview): Int = when (preview) {
    NotificationPreview.Full -> R.string.settings_preview_full
    NotificationPreview.Sender -> R.string.settings_preview_sender
    NotificationPreview.Hidden -> R.string.settings_preview_hidden
}

@StringRes
private fun previewExplanation(preview: NotificationPreview): Int = when (preview) {
    NotificationPreview.Full -> R.string.settings_preview_full_note
    NotificationPreview.Sender -> R.string.settings_preview_sender_note
    NotificationPreview.Hidden -> R.string.settings_preview_hidden_note
}

/** An account with a switch for the computer and one for the phone (`notifications`). */
@Composable
private fun AccountPlacesRow(account: MailAccount, enabled: Boolean, line: Boolean, onChange: (NotifyPlace, Boolean) -> Unit) {
    val colors = PlimailTheme.colors
    Column(Modifier.fillMaxWidth()) {
        Row(
            Modifier.fillMaxWidth().padding(start = 14.dp, end = 14.dp, top = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            AccountChip(account, 28.dp)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(account.name, style = TextStyle(fontSize = 16.sp), color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(account.email, style = TextStyle(fontSize = 13.sp), color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        PlaceSwitches(title = null, name = account.name, choice = account.choice, enabled = enabled, line = line, onChange = onChange)
    }
}

/** « Ordinateur » and « Téléphone »: the two halves of [choice], each a switch (the web's two columns). */
@Composable
private fun PlaceSwitches(title: String?, name: String, choice: String, enabled: Boolean, line: Boolean, onChange: (NotifyPlace, Boolean) -> Unit) {
    val colors = PlimailTheme.colors
    Column(Modifier.fillMaxWidth()) {
        if (title != null) {
            Text(title, style = TextStyle(fontSize = 16.sp), color = colors.ink, modifier = Modifier.padding(start = 14.dp, end = 14.dp, top = 10.dp))
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 6.dp), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            NotifyPlace.entries.forEach { place ->
                val on = place.of(choice)
                val placeName = stringResource(if (place == NotifyPlace.Computer) R.string.settings_push_computer else R.string.settings_push_phone_column)
                val label = stringResource(R.string.settings_push_cell, name, placeName)
                Row(
                    Modifier.weight(1f).toggleable(value = on, enabled = enabled, role = Role.Switch, onValueChange = { onChange(place, it) })
                        .semantics { contentDescription = label },
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(placeName, style = TextStyle(fontSize = 15.sp), color = colors.ink2)
                    Switch(
                        checked = on,
                        onCheckedChange = null,
                        enabled = enabled,
                        colors = SwitchDefaults.colors(checkedTrackColor = colors.info, checkedBorderColor = colors.info),
                    )
                }
            }
        }
        if (line) RowLine()
    }
}

/** An account: its chip (28, its colour, its two letters), name over address, its switch. */
@Composable
private fun AccountSwitchRow(account: MailAccount, enabled: Boolean, line: Boolean, onChange: (Boolean) -> Unit) {
    val colors = PlimailTheme.colors
    val on = !account.notificationsMuted
    val label = stringResource(R.string.settings_push_account_switch, account.name)
    Column(
        Modifier.fillMaxWidth().toggleable(value = on, enabled = enabled, role = Role.Switch, onValueChange = onChange)
            .semantics { contentDescription = label },
    ) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            AccountChip(account, 28.dp)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(account.name, style = TextStyle(fontSize = 16.sp), color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(account.email, style = TextStyle(fontSize = 13.sp), color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Switch(
                checked = on,
                onCheckedChange = null,
                enabled = enabled,
                colors = SwitchDefaults.colors(checkedTrackColor = colors.info, checkedBorderColor = colors.info),
            )
        }
        if (line) RowLine()
    }
}

/** iOS `AccountChip`: the account's two letters on its colour. */
@Composable
internal fun AccountChip(account: MailAccount, size: Dp) {
    Box(
        Modifier.size(size).clip(CircleShape).background(parseHex(account.color) ?: PlimailTheme.colors.info),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            accountInitials(account),
            style = TextStyle(fontSize = (size.value * 0.42f).sp, fontWeight = FontWeight.SemiBold),
            color = OnAccent,
            maxLines = 1,
        )
    }
}

/** The first two letters or digits of the address's local part, as iOS `MailAccount.initials`. */
internal fun accountInitials(account: MailAccount): String {
    val local = account.email.substringBefore('@').ifEmpty { account.name }
    return local.filter { it.isLetterOrDigit() }.take(2).uppercase()
}

/** « De » or « À » of the quiet hours: the time in the account's clock, a tap opens Android's time picker. */
@Composable
private fun TimeRow(title: String, clock: String, enabled: Boolean, line: Boolean, onPick: (String) -> Unit) {
    val context = LocalContext.current
    val (h, m) = clock.split(":").map { it.toIntOrNull() ?: 0 }.let { (it.getOrElse(0) { 0 }) to (it.getOrElse(1) { 0 }) }
    PageRow(
        title,
        modifier = Modifier.clickable(enabled = enabled, role = Role.Button) {
            TimePickerDialog(context, { _, hour, minute -> onPick("%02d:%02d".format(hour, minute)) }, h, m, true).show()
        },
        line = line,
    ) {
        Box(
            Modifier.clip(RoundedCornerShape(8.dp)).background(PlimailTheme.colors.surface2).padding(horizontal = 10.dp, vertical = 6.dp),
        ) {
            Text(clock, style = TextStyle(fontSize = 16.sp, fontFeatureSettings = "tnum"), color = PlimailTheme.colors.ink)
        }
    }
}

/** « Sur ce téléphone »: Android registers for push only once this is on. */
@Composable
private fun PushRow(push: PushUiState, actions: PushActions) {
    val phone = stringResource(R.string.settings_push_phone)
    when (push.availability) {
        PushAvailability.Ready -> ToggleRow(phone, push.enabled, enabled = !push.busy) { actions.setEnabled(it) }
        PushAvailability.Loading -> PageRow(phone) {
            CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
        }
        PushAvailability.NoAppConfig -> NoteRow(phone, stringResource(R.string.settings_push_no_app_config))
        PushAvailability.NoServerRelay -> NoteRow(phone, stringResource(R.string.settings_push_no_relay))
        PushAvailability.Failed -> Column {
            SettingsRow(
                phone,
                supporting = stringResource((push.error ?: PushError.Failed).message),
                supportingColor = PlimailTheme.colors.warningInk,
                trailing = { TextButton(onClick = actions::retry) { Text(stringResource(R.string.settings_retry)) } },
            )
            RowLine()
        }
    }
}

/** This phone gets nothing any more: one sentence and the button that puts it right. */
@Composable
private fun PushLost(push: PushUiState, onRepair: () -> Unit) {
    IosCard {
        Row(
            Modifier.fillMaxWidth().padding(start = 14.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                stringResource(if (push.problem == PushProblem.Removed) R.string.settings_push_removed else R.string.settings_push_lost),
                style = TextStyle(fontSize = 15.sp, lineHeight = 20.sp),
                color = PlimailTheme.colors.warningInk,
                modifier = Modifier.weight(1f),
            )
            if (push.busy) {
                CircularProgressIndicator(modifier = Modifier.padding(12.dp).size(18.dp), strokeWidth = 2.dp)
            } else {
                TextButton(onClick = onRepair) { Text(stringResource(R.string.settings_push_repair)) }
            }
        }
    }
}

/** Push that cannot be had here: the row greyed, the reason under it. */
@Composable
private fun NoteRow(title: String, note: String) {
    Column {
        SettingsRow(title, supporting = note, labelColor = PlimailTheme.colors.ink3)
        RowLine()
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
