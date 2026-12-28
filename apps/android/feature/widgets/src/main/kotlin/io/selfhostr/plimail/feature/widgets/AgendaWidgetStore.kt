package io.selfhostr.plimail.feature.widgets

import android.content.Context
import android.content.SharedPreferences
import androidx.core.content.edit
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.conflate
import kotlinx.serialization.json.Json

/**
 * The widgets' data on the phone: the last [AgendaSnapshot] and each widget's [AgendaFilter], in plain
 * preferences (no credential, nothing a widget could not show). Cleared at sign-out.
 */
class AgendaWidgetStore(context: Context) {
    private val prefs: SharedPreferences = context.applicationContext.getSharedPreferences(NAME, Context.MODE_PRIVATE)

    /** What a widget draws: the snapshot, its filter, and when it was last asked to draw (the time moves on). */
    data class State(val snapshot: AgendaSnapshot?, val filter: AgendaFilter, val drawnAt: Long)

    fun snapshot(): AgendaSnapshot? = prefs.getString(SNAPSHOT, null)?.let {
        runCatching { json.decodeFromString(AgendaSnapshot.serializer(), it) }.getOrNull()
    }

    fun save(snapshot: AgendaSnapshot) {
        prefs.edit {
            putString(SNAPSHOT, json.encodeToString(AgendaSnapshot.serializer(), snapshot))
            putLong(TICK, System.currentTimeMillis())
        }
    }

    /** The time moved on (an event starts or ends, a new day): the widgets draw again from the same snapshot. */
    fun tick() {
        prefs.edit { putLong(TICK, System.currentTimeMillis()) }
    }

    /** Signed out: nothing of the account stays for the widgets. The filters stay (they name no event). */
    fun clear() {
        prefs.edit {
            remove(SNAPSHOT)
            putLong(TICK, System.currentTimeMillis())
        }
    }

    fun filter(appWidgetId: Int): AgendaFilter = prefs.getString(filterKey(appWidgetId), null)?.let {
        runCatching { json.decodeFromString(AgendaFilter.serializer(), it) }.getOrNull()
    } ?: AgendaFilter.Everything

    fun setFilter(appWidgetId: Int, filter: AgendaFilter) {
        prefs.edit { putString(filterKey(appWidgetId), json.encodeToString(AgendaFilter.serializer(), filter)) }
    }

    fun removeFilter(appWidgetId: Int) {
        prefs.edit { remove(filterKey(appWidgetId)) }
    }

    fun state(appWidgetId: Int): State = State(snapshot(), filter(appWidgetId), prefs.getLong(TICK, 0))

    /** [state], then again at each change of the preferences. */
    fun states(appWidgetId: Int): Flow<State> = callbackFlow {
        val listener = SharedPreferences.OnSharedPreferenceChangeListener { _, _ -> trySend(state(appWidgetId)) }
        prefs.registerOnSharedPreferenceChangeListener(listener)
        trySend(state(appWidgetId))
        awaitClose { prefs.unregisterOnSharedPreferenceChangeListener(listener) }
    }.conflate()

    private fun filterKey(appWidgetId: Int) = "filter.$appWidgetId"

    private companion object {
        const val NAME = "agenda_widgets"
        const val SNAPSHOT = "snapshot"
        const val TICK = "tick"
        val json = Json { ignoreUnknownKeys = true }
    }
}
