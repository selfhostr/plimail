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

@HiltViewModel
class AppearanceViewModel @Inject constructor(private val store: AppearanceStore) : ViewModel() {
    val mode: StateFlow<ThemeMode> = store.mode

    fun select(mode: ThemeMode) = store.set(mode)
}
