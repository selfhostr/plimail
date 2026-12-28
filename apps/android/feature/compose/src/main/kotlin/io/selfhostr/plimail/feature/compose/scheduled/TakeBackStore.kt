package io.selfhostr.plimail.feature.compose.scheduled

import android.content.Context
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import javax.inject.Singleton

/** A scheduled mail being put back in the drafts, from the tap until the person was told how it ended. */
@Serializable
data class TakeBack(
    val id: String,
    val accountId: String,
    val subject: String,
    val to: List<String>,
    /** When it was asked for (epoch ms): its draft is not older. */
    val at: Long,
    /** The edit hold of this phone, once the server gave it. */
    val token: String? = null,
)

/**
 * Written before the server is asked to hold the mail: killed on the way, the app finishes at its next opening. Without it the
 * hold runs out after 30 minutes, and a mail believed taken back leaves at its time. In the app's private storage, erased
 * at sign-out.
 */
interface TakeBackStore {
    fun all(): List<TakeBack>

    /** [entry] replaces the one of the same mail. */
    fun put(entry: TakeBack)
    fun remove(id: String)
    fun clear()
}

class PrefsTakeBackStore(context: Context) : TakeBackStore {
    private val prefs = context.getSharedPreferences("compose_take_backs", Context.MODE_PRIVATE)

    @Synchronized
    override fun all(): List<TakeBack> =
        prefs.getString(KEY, null)?.let { runCatching { json.decodeFromString(entries, it) }.getOrNull() }.orEmpty()

    @Synchronized
    override fun put(entry: TakeBack) = save((all().filterNot { it.id == entry.id } + entry).takeLast(MAX))

    @Synchronized
    override fun remove(id: String) {
        val kept = all()
        if (kept.any { it.id == id }) save(kept.filterNot { it.id == id })
    }

    @Synchronized
    override fun clear() {
        prefs.edit().clear().commit()
    }

    /** On the disk before it returns: the process may end at any time after. */
    private fun save(list: List<TakeBack>) {
        prefs.edit().putString(KEY, json.encodeToString(entries, list)).commit()
    }

    private companion object {
        const val KEY = "entries"
        const val MAX = 20
        val json = Json { ignoreUnknownKeys = true }
        val entries = ListSerializer(TakeBack.serializer())
    }
}

@Module
@InstallIn(SingletonComponent::class)
object TakeBackStoreModule {
    @Provides
    @Singleton
    fun takeBackStore(@ApplicationContext context: Context): TakeBackStore = PrefsTakeBackStore(context)
}
