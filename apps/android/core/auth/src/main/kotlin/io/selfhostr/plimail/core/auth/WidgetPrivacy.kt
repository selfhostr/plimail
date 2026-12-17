package io.selfhostr.plimail.core.auth

import android.content.Context
import androidx.core.content.edit
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import javax.inject.Inject
import javax.inject.Singleton

/** Where [WidgetPrivacy] keeps its choice: a preference of this phone, kept at sign-out as on iOS. */
interface WidgetPrivacyPrefs {
    var hidesContent: Boolean
}

class InMemoryWidgetPrivacyPrefs : WidgetPrivacyPrefs {
    override var hidesContent = false
}

class SharedPreferencesWidgetPrivacyPrefs(context: Context) : WidgetPrivacyPrefs {
    private val prefs = context.getSharedPreferences("plimail.widgets.privacy", Context.MODE_PRIVATE)

    override var hidesContent: Boolean
        get() = prefs.getBoolean(KEY, false)
        set(v) = prefs.edit { putBoolean(KEY, v) }

    private companion object {
        /** The iOS key (`WidgetPrivacy.hideContentKey`). */
        const val KEY = "widgetsHideContent"
    }
}

/**
 * Réglages > Verrouillage > « Masquer le contenu des widgets » (iOS `WidgetPrivacy`): the agenda widgets then show
 * « Contenu masqué » instead of the events. Off by default, PIN or not, as on iOS: the choice is the user's, and
 * it holds while the app is unlocked too (a widget is on the home screen whatever the app's lock).
 */
@Singleton
class WidgetPrivacy @Inject constructor(private val prefs: WidgetPrivacyPrefs) {
    private val _hidesContent = MutableStateFlow(prefs.hidesContent)
    val hidesContent: StateFlow<Boolean> = _hidesContent.asStateFlow()

    fun setHidesContent(hides: Boolean) {
        if (hides == _hidesContent.value) return
        prefs.hidesContent = hides
        _hidesContent.value = hides
    }
}

@Module
@InstallIn(SingletonComponent::class)
object WidgetPrivacyModule {
    @Provides
    @Singleton
    fun widgetPrivacyPrefs(@ApplicationContext context: Context): WidgetPrivacyPrefs = SharedPreferencesWidgetPrivacyPrefs(context)
}
