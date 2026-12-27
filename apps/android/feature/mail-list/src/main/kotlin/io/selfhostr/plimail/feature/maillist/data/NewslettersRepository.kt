package io.selfhostr.plimail.feature.maillist.data

import android.util.Log
import io.selfhostr.plimail.api.endpoints.BlockListApi
import io.selfhostr.plimail.api.endpoints.MailApi
import io.selfhostr.plimail.api.models.BlockListAddBody
import io.selfhostr.plimail.api.models.MailBulkDeleteRequest
import io.selfhostr.plimail.api.models.MailUnsubscribeResult
import io.selfhostr.plimail.api.models.NewsletterSender
import io.selfhostr.plimail.core.database.MailCache
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonPrimitive
import javax.inject.Inject
import javax.inject.Singleton

/** One sender of the Newsletters page, of one account. */
@Serializable
data class NewsSender(
    val accountId: String,
    val address: String,
    val name: String,
    /** Mails of the last 90 days. */
    val count: Int,
    /** The mail an unsubscription is asked about. */
    val lastMessageId: String? = null,
    /** `one-click`, `page`, `mail` or `none`. */
    val method: String,
    val site: String? = null,
    val doubtful: Boolean = false,
    val unchecked: Boolean = false,
    val recipients: List<String> = emptyList(),
    /** `done`, `page`, `mail`, `failed`, or nothing tried. */
    val state: String? = null,
    val stateAt: String? = null,
    val writesAgain: Int? = null,
    val blocked: Boolean = false,
) {
    val key: String get() = "$accountId $address"
}

@Serializable
data class Newsletters(val senders: List<NewsSender>, val truncated: Boolean = false)

/** What `mail.unsubscribe` did: done in one click, a page to open, a mail to write, or nothing. */
sealed interface LeaveOutcome {
    data object OneClick : LeaveOutcome

    /** [url] is https: nothing else is ever opened. */
    data class Page(val url: String) : LeaveOutcome
    data class Mail(val mailto: String) : LeaveOutcome
    data object OneClickFailed : LeaveOutcome
    data object Nothing : LeaveOutcome
    data object Failed : LeaveOutcome
}

/** What a move of the old mails did. */
enum class OldMoved { All, Some, NoArchiveFolder }

/**
 * The Newsletters page (`mail.newsletters`). [list] is null until a server that has the route answered. Nothing is asked
 * of a sender before [unsubscribe].
 */
@Singleton
class NewslettersRepository @Inject constructor(
    private val mail: MailApi,
    private val blockList: BlockListApi,
    private val cache: MailCache,
) {
    private val _list = MutableStateFlow<Newsletters?>(null)
    val list: StateFlow<Newsletters?> = _list.asStateFlow()

    /** The server has no such page. */
    private val _missing = MutableStateFlow(false)
    val missing: StateFlow<Boolean> = _missing.asStateFlow()

    @Volatile
    private var session = 0

    /** False when the server did not answer: the last list stays. */
    suspend fun refresh(): Boolean {
        val asked = session
        val gen = cache.generation
        if (_list.value == null) {
            kept()?.let { if (asked == session) _list.value = it }
        }
        return try {
            val res = mail.mailNewsletters().bodyOrThrow()
            val next = Newsletters(res.senders.map { it.toModel() }, res.truncated)
            if (asked == session) {
                _missing.value = false
                _list.value = next
                cache.guarded(gen) { cache.putValue(KEY, null, PlimailHttp.json.encodeToString(Newsletters.serializer(), next)) }
            }
            true
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiException) {
            if (e.status == 404 && asked == session) {
                _missing.value = true
                _list.value = null
                cache.guarded(gen) { cache.putValue(KEY, null, "") }
            }
            false
        } catch (e: Exception) {
            Log.w(TAG, "newsletters not read", e)
            false
        }
    }

    private suspend fun kept(): Newsletters? = try {
        cache.value(KEY)?.takeIf { it.isNotEmpty() }?.let { PlimailHttp.json.decodeFromString(Newsletters.serializer(), it) }
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    /** [byHand]: no one-click request, the sender's page or a mail to write. */
    suspend fun unsubscribe(messageId: String, byHand: Boolean): LeaveOutcome = try {
        leaveOutcome(mail.mailUnsubscribe(messageId, manual = if (byHand) "1" else null).bodyOrThrow())
    } catch (e: CancellationException) {
        throw e
    } catch (e: ApiException) {
        if (e.status == 400) LeaveOutcome.Nothing else LeaveOutcome.Failed
    } catch (_: Exception) {
        LeaveOutcome.Failed
    }

    /** « C'est fait ». */
    suspend fun done(messageId: String): Boolean = tried { mail.mailUnsubscribeDone(messageId).bodyOrThrow() }

    suspend fun block(address: String): Boolean = tried { blockList.blockListAdd(BlockListAddBody(emailAddress = JsonPrimitive(address))).bodyOrThrow() }

    /** The old mails of a sender that can still go to [archive] or the trash. */
    suspend fun oldMails(sender: NewsSender, archive: Boolean): List<String> =
        mail.mailNewsletterMessages(sender.accountId, sender.address, if (archive) MailApi.ToMailNewsletterMessages.ARCHIVE else MailApi.ToMailNewsletterMessages.TRASH).bodyOrThrow().ids

    /** Moves them a batch at a time until the server names none that is new. [gone] is told each batch that left. */
    suspend fun moveOld(sender: NewsSender, archive: Boolean, first: List<String>, gone: suspend (List<String>) -> Unit): OldMoved {
        val tried = HashSet<String>()
        var ids = first
        while (ids.isNotEmpty()) {
            tried += ids
            if (archive) {
                val res = mail.mailBulkArchive(MailBulkDeleteRequest(ids)).bodyOrThrow()
                if (res.noArchiveFolder.isNotEmpty()) return OldMoved.NoArchiveFolder
            } else {
                mail.mailBulkDelete(MailBulkDeleteRequest(ids)).bodyOrThrow()
            }
            gone(ids)
            ids = oldMails(sender, archive).filter { it !in tried }
        }
        return if (oldMails(sender, archive).isEmpty()) OldMoved.All else OldMoved.Some
    }

    private suspend fun tried(send: suspend () -> Unit): Boolean = try {
        send()
        true
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Log.w(TAG, "not done", e)
        false
    }

    fun clear() {
        session++
        _list.value = null
        _missing.value = false
    }

    private fun NewsletterSender.toModel() = NewsSender(
        accountId, address, name, count.toInt(), lastMessageId, method.value, site, doubtful, unchecked, recipients,
        state?.value, stateAt?.toString(), writesAgain?.toInt(), blocked,
    )

    private companion object {
        const val KEY = "newsletters"
        const val TAG = "NewslettersRepository"
    }
}

internal fun leaveOutcome(result: MailUnsubscribeResult): LeaveOutcome = when (result) {
    is MailUnsubscribeResult.MailUnsubscribeResultAnyOf1Value -> LeaveOutcome.OneClick
    is MailUnsubscribeResult.MailUnsubscribeResultAnyOfValue -> {
        val value = result.value
        val page = value.url?.takeIf { it.startsWith("https://", ignoreCase = true) }
        val mail = value.mailto?.takeIf { it.isNotBlank() }
        when {
            value.oneClickFailed == true -> LeaveOutcome.OneClickFailed
            page != null -> LeaveOutcome.Page(page)
            mail != null -> LeaveOutcome.Mail(if (mail.startsWith("mailto:", ignoreCase = true)) mail else "mailto:$mail")
            else -> LeaveOutcome.Nothing
        }
    }
}
