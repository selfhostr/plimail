package io.selfhostr.plimail.core.network

import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import javax.inject.Inject
import javax.inject.Singleton

/** What the server says of new mail while the app is used, on its socket or by a push. */
sealed interface MailNews {
    /**
     * New mail in [folder] of [accountId]: [ids], and maybe more that are not named when [all] is false. The same mail may
     * be told twice (the socket, then the push).
     */
    data class Arrived(val accountId: String, val folder: String, val ids: List<String>, val all: Boolean) : MailNews {
        val inInbox: Boolean get() = folder.equals("INBOX", ignoreCase = true)
    }

    /** Mail of [accountId] (null: any) left, moved or changed, here or on another device; which is not told. */
    data class Changed(val accountId: String?) : MailNews

    /** These messages were read, starred or labelled, here or on another device: what they are now, null for what did not change. */
    data class Flagged(val changes: List<Flags>) : MailNews
    data class Flags(val id: String, val read: Boolean?, val starred: Boolean?, val labels: List<String>?)

    /** The socket is there (again): what came while it was not is not told. */
    data object Connected : MailNews
}

/** The mail events of the server's socket (specs/ws.md), which is open while someone collects. */
interface LiveMail {
    fun news(): Flow<MailNews>
}

/** The new-mail pushes, told to the screens too: the socket may be down, or closed by a proxy. */
@Singleton
class PushedMail @Inject constructor() {
    private val _news = MutableSharedFlow<MailNews>(extraBufferCapacity = 16, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    val news: SharedFlow<MailNews> = _news.asSharedFlow()

    fun tell(arrived: MailNews.Arrived) {
        _news.tryEmit(arrived)
    }
}
