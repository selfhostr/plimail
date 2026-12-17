package io.selfhostr.plimail.core.auth

import android.content.Context
import androidx.core.content.edit
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonPrimitive
import retrofit2.Retrofit
import retrofit2.http.GET
import javax.inject.Inject
import javax.inject.Singleton

/** Where [ConversationGrouping] keeps the last value it knows, so the list does not change kind at start. */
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
 * `auth.getPreferences` as plain JSON: the generated `Preferences` model only knows the keys of the contract it
 * was made from, and drops the newer ones.
 */
interface PreferencesJsonApi {
    @GET("api/auth/preferences")
    suspend fun get(): JsonObject
}

/**
 * Réglages > « Regrouper les mails par conversation », the user preference [KEY] shared with the web. Off by
 * default: the list shows one mail per row, and one row per conversation only when it is on. A server that
 * does not have the key yet means off. The old `threadedView` is not read.
 *
 * The phone keeps the last value ([prefs]) so the list starts in the right kind; [refresh] reads the server's,
 * [setGrouped] changes it at once and writes it with `auth.patchPreferences`.
 */
@Singleton
class ConversationGrouping @Inject constructor(
    private val prefs: ConversationGroupingPrefs,
    private val api: AuthApi,
    private val json: PreferencesJsonApi,
) {
    private val _grouped = MutableStateFlow(prefs.grouped)

    /** True: a row per conversation (`threaded=true`). False (the default): a row per mail. */
    val grouped: StateFlow<Boolean> = _grouped.asStateFlow()

    /** Reads the server's value; a missing key is off. The phone's value stays when the server does not answer. */
    suspend fun refresh() {
        val value = try {
            json.get()[KEY]?.let { runCatching { it.jsonPrimitive.booleanOrNull }.getOrNull() } ?: false
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return
        }
        keep(value)
    }

    /** Changes the choice at once; puts it back and throws when the server refuses it. */
    suspend fun setGrouped(value: Boolean) {
        val before = _grouped.value
        if (value == before) return
        keep(value)
        try {
            api.authPatchPreferences(mapOf(KEY to JsonPrimitive(value))).bodyOrThrow()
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
        /** The user preference (boolean), as the web names it. */
        const val KEY = "groupByConversation"
    }
}

@Module
@InstallIn(SingletonComponent::class)
object ConversationGroupingModule {
    @Provides
    @Singleton
    fun conversationGroupingPrefs(@ApplicationContext context: Context): ConversationGroupingPrefs =
        SharedPreferencesConversationGroupingPrefs(context)

    @Provides
    @Singleton
    fun preferencesJsonApi(retrofit: Retrofit): PreferencesJsonApi = retrofit.create(PreferencesJsonApi::class.java)
}
