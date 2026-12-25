package io.selfhostr.plimail.feature.compose

import android.content.Context
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import javax.inject.Singleton

/**
 * What is kept on the phone about a message sent and not yet told as delivered: the id of its send and the pointer of its
 * draft (the copy the server keeps until the mail server has accepted the message), nothing of its text. It is how a send
 * left with the screen, or with the process, is found again.
 */
data class HeldEntry(
    /** `held`: the send is not over; `failed` and `unknown`: it ended so, and the person has not been told yet. */
    val kind: Kind,
    val pendingId: String,
    val draft: DraftRef,
    /** What the saved copy cannot tell when it is read back (the message route has no field for it). */
    val options: ReopenOptions = ReopenOptions(),
) {
    enum class Kind(val arg: String) {
        Held("held"),
        Failed("failed"),
        Unknown("unknown"),
    }
}

/** The priority and the read receipt of a message, kept with the ids so that a reopened message has them again. */
data class ReopenOptions(
    val highPriority: Boolean = false,
    val readReceipt: Boolean = false,
    /** The key it was sent under, for a send that may have gone: the same message once more must not be a second one. */
    val sendKey: String? = null,
)

/** What a tap on « Rouvrir » asks to open: the draft and its [options]. */
data class HeldReopen(val draft: DraftRef, val options: ReopenOptions = ReopenOptions())

interface HeldSendStore {
    fun all(): List<HeldEntry>

    /** [entry] replaces the one of the same send. */
    fun put(entry: HeldEntry)

    fun remove(pendingId: String)

    fun clear()
}

/** Nothing kept (tests, and a watcher built without a store). */
object NoHeldSends : HeldSendStore {
    override fun all(): List<HeldEntry> = emptyList()

    override fun put(entry: HeldEntry) = Unit

    override fun remove(pendingId: String) = Unit

    override fun clear() = Unit
}

/** One line per send: `kind` TAB `pendingId` TAB `uid` TAB `accountId` TAB `folder` TAB `priority` TAB `receipt` (1 or 0) TAB `key`. In the app's private storage, erased at sign-out. */
class PrefsHeldSendStore(context: Context) : HeldSendStore {
    private val prefs = context.getSharedPreferences("compose_held_sends", Context.MODE_PRIVATE)

    @Synchronized
    override fun all(): List<HeldEntry> = prefs.getString(KEY, null).orEmpty().split('\n').mapNotNull { line ->
        val f = line.split('\t')
        val kind = HeldEntry.Kind.entries.firstOrNull { it.arg == f.getOrNull(0) } ?: return@mapNotNull null
        val uid = f.getOrNull(2)?.toLongOrNull() ?: return@mapNotNull null
        val pending = f[1].ifEmpty { return@mapNotNull null }
        val account = f.getOrNull(3)?.ifEmpty { null } ?: return@mapNotNull null
        val folder = f.getOrNull(4)?.ifEmpty { null } ?: return@mapNotNull null
        HeldEntry(kind, pending, DraftRef(uid, folder, account), ReopenOptions(f.getOrNull(5) == "1", f.getOrNull(6) == "1", f.getOrNull(7)?.ifEmpty { null }))
    }

    @Synchronized
    override fun put(entry: HeldEntry) = save(all().filterNot { it.pendingId == entry.pendingId } + entry)

    @Synchronized
    override fun remove(pendingId: String) = save(all().filterNot { it.pendingId == pendingId })

    @Synchronized
    override fun clear() {
        prefs.edit().clear().apply()
    }

    private fun save(entries: List<HeldEntry>) {
        val kept = entries.takeLast(MAX_HELD)
        prefs.edit().putString(KEY, kept.joinToString("\n") { "${it.kind.arg}\t${it.pendingId.clean()}\t${it.draft.uid}\t${it.draft.accountId.clean()}\t${it.draft.folder.clean()}\t${if (it.options.highPriority) 1 else 0}\t${if (it.options.readReceipt) 1 else 0}\t${it.options.sendKey.orEmpty().clean()}" }).apply()
    }

    private fun String.clean() = replace('\t', ' ').replace('\n', ' ').replace('\r', ' ')

    private companion object {
        const val KEY = "sends"
        const val MAX_HELD = 20
    }
}

@Module
@InstallIn(SingletonComponent::class)
object HeldSendStoreModule {
    @Provides
    @Singleton
    fun heldSendStore(@ApplicationContext context: Context): HeldSendStore = PrefsHeldSendStore(context)
}
