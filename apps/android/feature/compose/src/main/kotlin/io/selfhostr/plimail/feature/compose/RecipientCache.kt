package io.selfhostr.plimail.feature.compose

import android.content.Context
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import javax.inject.Singleton

/**
 * The addresses the phone keeps for « À : » without the network: the ones the user sent to and the contacts the
 * server suggested, the most recent first, [MAX_KEPT_RECIPIENTS] at most. Kept in the app's private storage, which
 * no backup takes; cleared at sign-out.
 */
interface RecipientCache {
    /** [recipients] were used now: on top, with their name when one is known. */
    fun remember(recipients: List<Recipient>)

    /** The kept addresses matching [query] (address or name), the most recent first. */
    fun matches(query: String, limit: Int = 8): List<Recipient>

    fun clear()
}

/** [used] on top of [kept], once per address whatever its case, a known name never lost, [max] at most. */
internal fun rememberedRecipients(kept: List<Recipient>, used: List<Recipient>, max: Int = MAX_KEPT_RECIPIENTS): List<Recipient> {
    val fresh = used.filter { it.email.isNotBlank() }.distinctBy { it.email.lowercase() }
    val known = (kept + fresh).groupBy { it.email.lowercase() }.mapValues { (_, all) -> all.firstNotNullOfOrNull { it.name } }
    val top = fresh.map { it.copy(name = it.name ?: known[it.email.lowercase()]) }
    val taken = top.map { it.email.lowercase() }.toSet()
    return (top + kept.filter { it.email.lowercase() !in taken }).take(max)
}

/** Every word of [query] in the address or the name. */
internal fun matchingRecipients(kept: List<Recipient>, query: String, limit: Int): List<Recipient> {
    val words = query.trim().split(' ').filter { it.isNotBlank() }
    if (words.isEmpty()) return emptyList()
    return kept.filter { r -> words.all { w -> r.email.contains(w, ignoreCase = true) || r.name?.contains(w, ignoreCase = true) == true } }
        .take(limit)
}

/** The server's suggestions first, then the kept ones it did not give, once per address, [limit] at most. */
internal fun mergedSuggestions(server: List<Recipient>, local: List<Recipient>, limit: Int = 8): List<Recipient> =
    (server + local).distinctBy { it.email.lowercase() }.take(limit)

const val MAX_KEPT_RECIPIENTS = 200

/** One line per address: `email` TAB `name`, the most recent first. */
class PrefsRecipientCache(context: Context) : RecipientCache {
    private val prefs = context.getSharedPreferences("compose_recipients", Context.MODE_PRIVATE)

    @Volatile
    private var kept: List<Recipient>? = null

    private fun load(): List<Recipient> = kept ?: prefs.getString(KEY, null).orEmpty().split('\n').mapNotNull { line ->
        val email = line.substringBefore('\t').trim()
        if (email.isEmpty()) null else Recipient(email, line.substringAfter('\t', "").trim().ifEmpty { null })
    }.also { kept = it }

    @Synchronized
    override fun remember(recipients: List<Recipient>) {
        val clean = recipients.map { Recipient(it.email.clean(), it.name?.clean()?.ifEmpty { null }) }
        val next = rememberedRecipients(load(), clean)
        kept = next
        prefs.edit().putString(KEY, next.joinToString("\n") { "${it.email}\t${it.name.orEmpty()}" }).apply()
    }

    override fun matches(query: String, limit: Int): List<Recipient> = matchingRecipients(load(), query, limit)

    @Synchronized
    override fun clear() {
        kept = emptyList()
        prefs.edit().clear().apply()
    }

    private fun String.clean() = replace('\t', ' ').replace('\n', ' ').replace('\r', ' ').trim()

    private companion object {
        const val KEY = "recipients"
    }
}

@Module
@InstallIn(SingletonComponent::class)
object RecipientCacheModule {
    @Provides
    @Singleton
    fun recipientCache(@ApplicationContext context: Context): RecipientCache = PrefsRecipientCache(context)
}
