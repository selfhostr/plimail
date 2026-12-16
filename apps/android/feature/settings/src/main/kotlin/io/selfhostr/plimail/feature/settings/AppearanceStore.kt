package io.selfhostr.plimail.feature.settings

import android.content.Context
import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.android.lifecycle.HiltViewModel
import androidx.lifecycle.ViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.network.bodyOrThrow
import io.selfhostr.plimail.core.ui.TimeFormatStore
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import androidx.lifecycle.viewModelScope
import javax.inject.Inject
import javax.inject.Singleton

/** Réglages > Apparence: like the system (the default), light or dark. Kept on the phone, not on the server. */
enum class ThemeMode {
    System,
    Light,
    Dark,
    ;

    fun isDark(systemDark: Boolean): Boolean = when (this) {
        System -> systemDark
        Light -> false
        Dark -> true
    }
}

/** The theme choice; the activity follows [mode] to pick `PlimailTheme(dark = ...)`. */
interface AppearanceStore {
    val mode: StateFlow<ThemeMode>
    fun set(mode: ThemeMode)
}

class InMemoryAppearanceStore(initial: ThemeMode = ThemeMode.System) : AppearanceStore {
    private val _mode = MutableStateFlow(initial)
    override val mode: StateFlow<ThemeMode> = _mode.asStateFlow()
    override fun set(mode: ThemeMode) {
        _mode.value = mode
    }
}

/** A plain preference: the theme is not a secret, and is read once at start before the first frame. */
@Singleton
class SharedPreferencesAppearanceStore @Inject constructor(@ApplicationContext context: Context) : AppearanceStore {
    private val prefs = context.getSharedPreferences("appearance", Context.MODE_PRIVATE)
    private val _mode = MutableStateFlow(
        prefs.getString(KEY, null)?.let { saved -> ThemeMode.entries.firstOrNull { it.name == saved } } ?: ThemeMode.System,
    )
    override val mode: StateFlow<ThemeMode> = _mode.asStateFlow()

    override fun set(mode: ThemeMode) {
        prefs.edit().putString(KEY, mode.name).apply()
        _mode.value = mode
    }

    private companion object {
        const val KEY = "theme"
    }
}

@Module
@InstallIn(SingletonComponent::class)
abstract class AppearanceModule {
    @Binds
    abstract fun appearanceStore(store: SharedPreferencesAppearanceStore): AppearanceStore
}

/** The clock of the times shown, in the account; shared with Mail and Agenda by `core:ui`. */
typealias TimeFormat = io.selfhostr.plimail.core.ui.TimeFormat

data class AppearanceUiState(
    val mode: ThemeMode = ThemeMode.System,
    /** Null until the server answered: the choices then wait rather than show a guess. */
    val timeFormat: TimeFormat? = null,
    val error: SettingsError? = null,
)

/** Apparence: the theme (on this phone) and the time format (in the account, `auth.patchPreferences`). */
@HiltViewModel
class AppearanceViewModel @Inject constructor(
    private val store: AppearanceStore,
    private val api: AuthApi,
    /** What Mail and Agenda follow: set from the server's answer and from each choice. */
    private val clock: TimeFormatStore,
) : ViewModel() {
    private val _state = MutableStateFlow(AppearanceUiState(mode = store.mode.value))
    val state: StateFlow<AppearanceUiState> = _state.asStateFlow()

    init {
        viewModelScope.launch { store.mode.collect { m -> _state.update { it.copy(mode = m) } } }
        viewModelScope.launch {
            attempt(SettingsError.Load) { api.authGetPreferences().bodyOrThrow().timeFormat?.value }
                .onSuccess { wire ->
                    val format = TimeFormat.of(wire)
                    clock.set(format)
                    _state.update { it.copy(timeFormat = format) }
                }
                .onFailure { e -> _state.update { it.copy(error = e.settingsError) } }
        }
    }

    fun select(mode: ThemeMode) = store.set(mode)

    /** Moves at once, back to the previous choice if the server refuses. */
    fun select(format: TimeFormat) {
        val before = _state.value.timeFormat ?: return
        if (before == format) return
        _state.update { it.copy(timeFormat = format, error = null) }
        clock.set(format)
        viewModelScope.launch {
            attempt(SettingsError.Save) { api.authPatchPreferences(mapOf("timeFormat" to JsonPrimitive(format.wire))).bodyOrThrow() }
                .onFailure { e ->
                    clock.set(before)
                    _state.update { it.copy(timeFormat = before, error = e.settingsError) }
                }
        }
    }
}
