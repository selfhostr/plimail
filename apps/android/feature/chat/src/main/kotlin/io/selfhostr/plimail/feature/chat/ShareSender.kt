package io.selfhostr.plimail.feature.chat

import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.auth.shareOwner
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.CurrentServer
import io.selfhostr.plimail.core.ui.ChatFocus
import io.selfhostr.plimail.core.ui.share.Outgoing
import io.selfhostr.plimail.core.ui.share.SendAttempt
import io.selfhostr.plimail.core.ui.share.ShareFailure
import io.selfhostr.plimail.core.ui.share.ShareStore
import io.selfhostr.plimail.core.ui.share.SharedItem
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.RequestBody
import okio.BufferedSink
import javax.inject.Inject
import javax.inject.Singleton

/** A JSON body OkHttp writes once: without it, a connection lost after the request left is tried again silently. */
internal class OneShotBody(private val bytes: ByteArray) : RequestBody() {
    override fun contentType(): MediaType = "application/json".toMediaType()

    override fun contentLength(): Long = bytes.size.toLong()

    override fun isOneShot(): Boolean = true

    override fun writeTo(sink: BufferedSink) {
        sink.write(bytes)
    }
}

/** How far the shares being sent are, 0 to 1 by item. */
@Singleton
internal class ShareProgress @Inject constructor() {
    private val _sent = MutableStateFlow<Map<String, Float>>(emptyMap())
    val sent: StateFlow<Map<String, Float>> = _sent.asStateFlow()

    fun set(id: String, fraction: Float) = _sent.update { it + (id to fraction) }

    fun done(id: String) = _sent.update { it - id }
}

/** [Held]: the session ended, or is another account's; the share waits for its own. [WaitsForApp]: until the app is opened. */
internal enum class ShareOutcome { Done, Retry, Failed, Expired, Held, WaitsForApp }

/**
 * Sends a shared item to its conversation, once.
 *
 * `chat.send` takes no key of the client, so a lost answer leaves a doubt. Three things settle it: the request is written
 * once ([OneShotBody]); the newest message before it is saved on the phone first ([SendAttempt]), so the next try looks
 * for the message among those that came since, by its files or its text, before sending anything; and the server
 * accepts an uploaded file in one message only, so a second message with the same files is refused.
 */
@Singleton
internal class ShareSender(
    private val repository: ChatRepository,
    private val store: ShareStore,
    private val progress: ShareProgress,
    private val session: () -> AuthState,
    private val now: () -> Long,
    /** The server refused the token while the app is not on the screen: nothing is asked until it is opened. */
    private val waitsForApp: () -> Boolean = { false },
) {
    @Inject
    constructor(repository: ChatRepository, store: ShareStore, progress: ShareProgress, sessions: SessionRepository, server: CurrentServer) :
        this(repository, store, progress, { sessions.state.value }, System::currentTimeMillis, { server.waitsForApp })

    private val lock = Mutex()

    /** One share at a time, and never the same one twice at once. */
    suspend fun send(id: String): ShareOutcome = lock.withLock {
        val item = store.item(id) ?: return ShareOutcome.Done
        if (item.outgoing == null || item.outgoing?.failure != null) return ShareOutcome.Done
        if (store.expired(item)) {
            store.delete(id)
            return ShareOutcome.Expired
        }
        when (val auth = session()) {
            is AuthState.Unavailable -> return ShareOutcome.Retry
            is AuthState.SignedOut -> return ShareOutcome.Held
            is AuthState.SignedIn -> if (item.owner != auth.session.shareOwner) return ShareOutcome.Held
        }
        if (waitsForApp()) return later(id)
        progress.set(id, 0f)
        try {
            change(id) { it.copy(waiting = false) }
            deliver(id)
            ShareOutcome.Done
        } catch (e: CancellationException) {
            // Stopped by the system, which starts it again later: said as such, with « Réessayer ».
            tell(id) { it.copy(waiting = true) }
            throw e
        } catch (_: ItemGone) {
            ShareOutcome.Done
        } catch (e: Refusal) {
            failed(id, e.why)
        } catch (e: ApiException) {
            val why = e.permanent()
            if (why != null) failed(id, why) else later(id)
        } catch (_: Exception) {
            // The network, or an answer that could not be read: the next try finds out what the server has.
            later(id)
        } finally {
            progress.done(id)
        }
    }

    private fun failed(id: String, why: ShareFailure): ShareOutcome =
        // Not written (no room left): the next try finds the same reason.
        if (tell(id) { it.copy(failure = why, waiting = false) }) ShareOutcome.Failed else notTold(id)

    private fun later(id: String): ShareOutcome =
        when {
            !tell(id) { it.copy(waiting = true) } -> notTold(id)
            // The answer that failed was the end of the session.
            session() is AuthState.SignedOut -> ShareOutcome.Held
            // Kept, and sent when the app is opened (ShareWork.resume): trying again before that is of no use.
            waitsForApp() -> ShareOutcome.WaitsForApp
            else -> ShareOutcome.Retry
        }

    private fun tell(id: String, change: (Outgoing) -> Outgoing): Boolean =
        store.tryUpdate(id) { it.copy(outgoing = it.outgoing?.let(change)) } != null

    private fun notTold(id: String): ShareOutcome = if (store.item(id) == null) ShareOutcome.Done else ShareOutcome.Retry

    private suspend fun deliver(id: String) {
        var item = store.item(id) ?: throw ItemGone()
        // Read again at each send: the seat kept in memory may be another account's.
        val me = repository.me()
        if (item.outgoing?.attempt != null && arrived(item, me.userId)) return sent(item)
        item = change(id) { it.copy(attempt = null) }

        val out = item.outgoing ?: throw ItemGone()
        val conversationId = out.conversationId
            ?: repository.openDirect(out.peerId ?: throw Refusal(ShareFailure.Gone)).id.also { found -> item = change(id) { it.copy(conversationId = found) } }

        if (item.files.any { it.size > me.features.maxAttachmentBytes }) throw Refusal(ShareFailure.TooLarge)
        if (item.files.any { !store.file(id, it.key).isFile }) throw Refusal(ShareFailure.Gone)
        item = upload(item, conversationId)

        val newest = repository.messages(conversationId, limit = 1).messages.lastOrNull()?.seq ?: "0"
        item = change(id) { it.copy(attempt = SendAttempt(newest, now())) }
        try {
            repository.sendOnce(conversationId, item.text.toMessage(), item.files.mapNotNull { it.attachmentId })
        } catch (e: ApiException) {
            if (e.payload?.code == "chat_attachment_invalid") {
                // Either this very message is there already, or the server dropped files that waited too long.
                if (arrived(item, me.userId)) return sent(item)
                if (item.outgoing?.uploadedAgain == true) throw Refusal(ShareFailure.Refused)
                store.update(id) { i ->
                    i.copy(files = i.files.map { it.copy(attachmentId = null) }, outgoing = i.outgoing?.copy(attempt = null, uploadedAgain = true))
                } ?: throw ItemGone()
                return deliver(id)
            }
            // A 4xx stored nothing; after a 5xx nobody knows, so the attempt stays to be checked.
            if (e.status in 400..499) change(id) { it.copy(attempt = null) }
            throw e
        }
        sent(item)
    }

    private suspend fun upload(start: SharedItem, conversationId: String): SharedItem {
        var item = start
        val total = item.files.sumOf { it.size }.coerceAtLeast(1)
        var before = 0L
        for (file in start.files) {
            if (file.attachmentId == null) {
                if ((item.outgoing?.cutUploads ?: 0) >= MAX_CUT) throw Refusal(ShareFailure.TooSlow)
                val source = store.file(item.id, file.key)
                // An upload starts again from its first byte. One that went far is counted as cut until it ends, on the
                // disk, so that a file this connection cannot finish is not sent over and over for a day.
                var counted = false
                val body = UploadBody(file.type.toMediaTypeOrNull(), file.size, { source.inputStream() }, once = true) { p ->
                    progress.set(item.id, (before + p * file.size) / total)
                    if (!counted && p * file.size >= FAR) {
                        counted = true
                        tell(item.id) { it.copy(cutUploads = it.cutUploads + 1) }
                    }
                }
                val uploaded = repository.upload(conversationId, file.name, body)
                item = store.update(item.id) { i ->
                    i.copy(files = i.files.map { if (it.key == file.key) it.copy(attachmentId = uploaded.id) else it }, outgoing = i.outgoing?.copy(cutUploads = 0))
                } ?: throw ItemGone()
            }
            before += file.size
            progress.set(item.id, before.toFloat() / total)
        }
        return item
    }

    /**
     * Whether the message of the last attempt is in the conversation: with one of its files, or, without files, with its
     * text. One of the user's messages deleted since may have been this one: nobody can tell, so the user is asked.
     */
    private suspend fun arrived(item: SharedItem, myId: String): Boolean {
        val attempt = item.outgoing?.attempt ?: return false
        val conversationId = item.outgoing?.conversationId ?: return false
        // The server may still be storing a request whose answer was lost.
        val since = now() - attempt.at
        if (since in 0 until SETTLE_MS) delay(SETTLE_MS - since)
        val files = item.files.mapNotNull { it.attachmentId }.toSet()
        val text = item.text.toMessage()
        val start = attempt.afterSeq.toLongOrNull() ?: 0L
        var after = start
        var deleted = false
        fun missing(): Boolean = if (deleted) throw Refusal(ShareFailure.Unknown) else false
        repeat(PAGES) {
            val page = repository.messagesAfter(conversationId, after.toString(), PAGE).messages
            val found = page.any { m ->
                m.order > start && m.authorId == myId && when {
                    m.deleted -> false.also { deleted = true }
                    files.isNotEmpty() -> m.attachments.any { it.id in files }
                    else -> m.attachments.isEmpty() && m.text.toMessage() == text
                }
            }
            if (found) return true
            val last = page.maxOfOrNull { it.order } ?: return missing()
            if (page.size < PAGE || last <= after) return missing()
            after = last
        }
        // Too many messages to read them all. With files the server refuses a second message; with text alone, ask.
        if (files.isNotEmpty()) return missing()
        throw Refusal(ShareFailure.Unknown)
    }

    private fun sent(item: SharedItem) {
        store.delete(item.id)
        // The thread on screen shows it at once.
        item.outgoing?.conversationId?.let(ChatFocus::swallow)
    }

    /** Written before going on: an exception here stops the send. */
    private fun change(id: String, change: (Outgoing) -> Outgoing): SharedItem =
        store.update(id) { it.copy(outgoing = it.outgoing?.let(change)) } ?: throw ItemGone()

    /** Cancelled, or signed out, while it was being sent. */
    private class ItemGone : Exception()

    private class Refusal(val why: ShareFailure) : Exception()

    private companion object {
        const val SETTLE_MS = 10_000L
        const val PAGE = 100
        const val PAGES = 20

        /** An upload cut after this much counts; below, trying again costs little and the network may just be coming back. */
        const val FAR = 1024f * 1024
        const val MAX_CUT = 5
    }
}

/** Why trying again by itself is no use, or null when it is (too many requests, a server in trouble, a session to renew). */
internal fun ApiException.permanent(): ShareFailure? = when {
    payload?.code == "chat_attachment_storage_full" -> ShareFailure.StorageFull
    status == 413 -> ShareFailure.TooLarge
    payload?.code == "chat_direct_closed" -> ShareFailure.Closed
    status == 404 -> ShareFailure.Gone
    status == 401 || status == 408 || status == 429 || status >= 500 -> null
    else -> ShareFailure.Refused
}

/** The text as the server keeps it: plain line breaks, trimmed. */
internal fun String.toMessage(): String = replace("\r\n", "\n").replace('\r', '\n').trim()
