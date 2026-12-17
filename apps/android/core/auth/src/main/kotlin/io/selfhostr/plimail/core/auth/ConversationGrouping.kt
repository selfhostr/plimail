package io.selfhostr.plimail.core.auth

import android.content.Context
import androidx.core.content.edit
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.models.Preferences
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.JsonPrimitive
import javax.inject.Inject
import javax.inject.Singleton

/** Where [ConversationGrouping] keeps its choice on this phone (and the last server answer, once it has one). */
interface ConversationGroupingPrefs {
    var grouped: Boolean
}

class InMemoryConversationGroupingPrefs(override var grouped: Boolean = false) : ConversationGroupingPrefs

class SharedPreferencesConversationGroupingPrefs(context: Context) : ConversationGroupingPrefs {
    private val prefs = context.getSharedPreferences("plimail.mail.list", Context.MODE_PRIVATE)

    override var grouped: Boolean
        get() = prefs.getBoolean(KEY, false)
        set(v) = prefs.edit { putBoolean(KEY, v) }

    private companion object {
        const val KEY = "groupConversations"
    }
}

/**
 * The user preference that holds the choice on the server (`auth.getPreferences` / `auth.patchPreferences`):
 * its [key] in the PATCH body and how to [read] it from the answer.
 */
class ConversationGroupingServerPref(val key: String, val read: (Preferences) -> Boolean?)

/**
 * Réglages > « Regrouper les mails par conversation ». Off by default on mobile, like the web: the list then
 * shows one mail per row, and a conversation row only when the user turns it on.
 *
 * The web keeps the choice in the server user preferences. Until that preference is in the contract, [server]
 * is null and the choice stays on this phone. To share it with the web, set [SERVER_PREF] (one line), for
 * example `ConversationGroupingServerPref("<name>") { it.<name> }`: the choice is then read at [refresh] and
 * written at [setGrouped], the phone keeping the last value so the list does not change at start.
 */
@Singleton
class ConversationGrouping(
    private val prefs: ConversationGroupingPrefs,
    private val api: AuthApi,
    private val server: ConversationGroupingServerPref?,
) {
    @Inject
    constructor(prefs: ConversationGroupingPrefs, api: AuthApi) : this(prefs, api, SERVER_PREF)

    private val _grouped = MutableStateFlow(prefs.grouped)

    /** True: a row per conversation (`threaded=true`). False (the default): a row per mail. */
    val grouped: StateFlow<Boolean> = _grouped.asStateFlow()

    /** Reads the server preference, when there is one; the phone's value stays when it does not answer. */
    suspend fun refresh() {
        val pref = server ?: return
        val value = try {
            pref.read(api.authGetPreferences().bodyOrThrow())
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        } ?: return
        keep(value)
    }

    /** Changes the choice at once; with a server preference, puts it back and throws if the server refused it. */
    suspend fun setGrouped(value: Boolean) {
        val before = _grouped.value
        if (value == before) return
        keep(value)
        val pref = server ?: return
        try {
            api.authPatchPreferences(mapOf(pref.key to JsonPrimitive(value))).bodyOrThrow()
        } catch (e: Exception) {
            keep(before)
            throw e
        }
    }

    private fun keep(value: Boolean) {
        prefs.grouped = value
        _grouped.value = value
    }

    companion object {
        /** Null: kept on this phone only. The web's preference name goes here once it is in the contract. */
        val SERVER_PREF: ConversationGroupingServerPref? = null
    }
}

@Module
@InstallIn(SingletonComponent::class)
object ConversationGroupingModule {
    @Provides
    @Singleton
    fun conversationGroupingPrefs(@ApplicationContext context: Context): ConversationGroupingPrefs =
        SharedPreferencesConversationGroupingPrefs(context)
}
