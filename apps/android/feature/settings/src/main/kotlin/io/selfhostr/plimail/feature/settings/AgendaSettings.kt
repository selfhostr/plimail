package io.selfhostr.plimail.feature.settings

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import javax.inject.Inject

/**
 * The choices of `eventReminderMinutes` (Réglages › Agenda › Rappel par défaut, as on the web): minutes before each
 * event, 0 none. `EVENT_REMINDER_MINUTES` of packages/contract/src/api/auth.ts.
 */
enum class DefaultReminder(val minutes: Int, @StringRes val label: Int) {
    None(0, R.string.settings_reminder_none),
    Min5(5, R.string.settings_reminder_5),
    Min10(10, R.string.settings_reminder_10),
    Min15(15, R.string.settings_reminder_15),
    Min30(30, R.string.settings_reminder_30),
    Hour1(60, R.string.settings_reminder_60),
    Hour2(120, R.string.settings_reminder_120),
    Day1(1440, R.string.settings_reminder_1440),
    ;

    companion object {
        /** What the server answers for a user who never chose: an hour before. */
        val Default = Hour1

        fun of(minutes: Int?): DefaultReminder = entries.firstOrNull { it.minutes == minutes } ?: Default
    }
}

data class AgendaSettingsUiState(
    /** Null until the server answered: the choices wait rather than show a guess. */
    val reminder: DefaultReminder? = null,
    val error: SettingsError? = null,
)

/** Réglages › Agenda: the default reminder, in the account (`auth.patchPreferences`), shared with the web. */
@HiltViewModel
class AgendaSettingsViewModel @Inject constructor(private val api: AuthApi) : ViewModel() {
    private val _state = MutableStateFlow(AgendaSettingsUiState())
    val state: StateFlow<AgendaSettingsUiState> = _state.asStateFlow()

    init {
        viewModelScope.launch {
            attempt(SettingsError.Load) { api.authGetPreferences().bodyOrThrow().eventReminderMinutes }
                .onSuccess { minutes -> _state.update { it.copy(reminder = DefaultReminder.of(minutes)) } }
                .onFailure { e -> _state.update { it.copy(error = e.settingsError) } }
        }
    }

    /** Moves at once, back to the previous choice if the server refuses. */
    fun select(reminder: DefaultReminder) {
        val before = _state.value.reminder ?: return
        if (before == reminder) return
        _state.update { it.copy(reminder = reminder, error = null) }
        viewModelScope.launch {
            attempt(SettingsError.Save) {
                api.authPatchPreferences(mapOf("eventReminderMinutes" to JsonPrimitive(reminder.minutes))).bodyOrThrow()
            }.onFailure { e -> _state.update { it.copy(reminder = before, error = e.settingsError) } }
        }
    }
}

@Composable
fun AgendaSettingsRoute(onBack: () -> Unit, viewModel: AgendaSettingsViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    AgendaSettingsScreen(state, onBack = onBack, onSelect = viewModel::select)
}

/** « Rappel par défaut »: one choice per row, the chosen one checked. */
@Composable
fun AgendaSettingsScreen(state: AgendaSettingsUiState, onBack: () -> Unit, onSelect: (DefaultReminder) -> Unit) {
    SettingsSubScreen(stringResource(R.string.settings_agenda), onBack = onBack) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(
                stringResource(R.string.settings_default_reminder),
                modifier = Modifier.padding(start = 4.dp, end = 4.dp).semantics { heading() },
                style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.SemiBold),
                color = PlimailTheme.colors.ink2,
            )
            IosCard(Modifier.testTag("defaultReminder")) {
                DefaultReminder.entries.forEach { r ->
                    ChoiceRow(
                        stringResource(r.label),
                        detail = null,
                        selected = r == state.reminder,
                        enabled = state.reminder != null,
                    ) { onSelect(r) }
                }
            }
            FootNote(stringResource(R.string.settings_default_reminder_footer))
            ErrorLine(state.error)
        }
    }
}
