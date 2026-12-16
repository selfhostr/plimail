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

/**
 * The clock of the times shown (`timeFormat` of the preferences, kept in the account as on the web): the
 * phone's, 24 or 12 hours. [wire] is the API's value; missing or unknown is [Auto].
 */
enum class TimeFormat(val wire: String) {
    Auto("auto"),
    TwelveHour("12"),
    TwentyFourHour("24"),
    ;

    /** 14:30 as this clock writes it; [phone24] is the phone's own setting, for [Auto]. */
    fun example(phone24: Boolean): String = when (this) {
        TwentyFourHour -> "14:30"
        TwelveHour -> "2:30 PM"
        Auto -> if (phone24) "14:30" else "2:30 PM"
    }

    companion object {
        fun of(wire: String?): TimeFormat = entries.firstOrNull { it.wire == wire } ?: Auto
    }
}

data class AppearanceUiState(
    val mode: ThemeMode = ThemeMode.System,
    /** Null until the server answered: the choices then wait rather than show a guess. */
    val timeFormat: TimeFormat? = null,
    val error: SettingsError? = null,
)

/** Apparence: the theme (on this phone) and the time format (in the account, `auth.patchPreferences`). */
@HiltViewModel
class AppearanceViewModel @Inject constructor(private val store: AppearanceStore, private val api: AuthApi) : ViewModel() {
    private val _state = MutableStateFlow(AppearanceUiState(mode = store.mode.value))
    val state: StateFlow<AppearanceUiState> = _state.asStateFlow()

    init {
        viewModelScope.launch { store.mode.collect { m -> _state.update { it.copy(mode = m) } } }
        viewModelScope.launch {
            attempt(SettingsError.Load) { api.authGetPreferences().bodyOrThrow().timeFormat?.value }
                .onSuccess { wire -> _state.update { it.copy(timeFormat = TimeFormat.of(wire)) } }
                .onFailure { e -> _state.update { it.copy(error = e.settingsError) } }
        }
    }

    fun select(mode: ThemeMode) = store.set(mode)

    /** Moves at once, back to the previous choice if the server refuses. */
    fun select(format: TimeFormat) {
        val before = _state.value.timeFormat ?: return
        if (before == format) return
        _state.update { it.copy(timeFormat = format, error = null) }
        viewModelScope.launch {
            attempt(SettingsError.Save) { api.authPatchPreferences(mapOf("timeFormat" to JsonPrimitive(format.wire))).bodyOrThrow() }
                .onFailure { e -> _state.update { it.copy(timeFormat = before, error = e.settingsError) } }
        }
    }
}
