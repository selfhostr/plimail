package io.selfhostr.plimail.feature.compose.scheduled

import android.content.Context
import dagger.hilt.android.qualifiers.ApplicationContext
import io.selfhostr.plimail.api.models.MailSendRescheduleScheduledRequestSendAt
import io.selfhostr.plimail.api.models.SaveDraftBody
import io.selfhostr.plimail.api.models.SaveDraftBodyFromScheduled
import io.selfhostr.plimail.api.models.SaveDraftBodyTo
import io.selfhostr.plimail.api.models.ScheduledDetailSpec
import io.selfhostr.plimail.api.models.ScheduledMessage
import io.selfhostr.plimail.api.models.ScheduledSendStatus
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.NetworkMonitor
import io.selfhostr.plimail.core.network.meansNoServer
import io.selfhostr.plimail.core.ui.TimeFormatStore
import io.selfhostr.plimail.core.ui.ToastAction
import io.selfhostr.plimail.core.ui.ToastText
import io.selfhostr.plimail.core.ui.UndoCenter
import io.selfhostr.plimail.core.ui.forToast
import io.selfhostr.plimail.feature.compose.AttachmentUploader
import io.selfhostr.plimail.feature.compose.DraftFinder
import io.selfhostr.plimail.feature.compose.DraftRef
import io.selfhostr.plimail.feature.compose.DraftTrace
import io.selfhostr.plimail.feature.compose.HeldReopen
import io.selfhostr.plimail.feature.compose.PickedFile
import io.selfhostr.plimail.feature.compose.R
import io.selfhostr.plimail.feature.compose.ReopenOptions
import io.selfhostr.plimail.feature.compose.SendWatcher
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.getAndUpdate
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.math.BigDecimal
import java.time.Instant
import java.time.ZoneId
import java.util.concurrent.ConcurrentHashMap
import javax.inject.Inject
import javax.inject.Singleton

/** What became of an action, for the screen: the rest is told by the toast of the app. */
enum class ScheduledOutcome { Done, Refused, AskFirst }

/**
 * What is done to a scheduled mail. It goes on when the screen is left (a mail believed taken back must not leave because
 * its screen closed halfway), and the toast of the app says how it ended.
 */
@Singleton
class ScheduledSends(
    private val repo: ScheduledRepository,
    private val uploader: AttachmentUploader,
    private val network: NetworkMonitor,
    private val undo: UndoCenter,
    private val sends: SendWatcher,
    private val drafts: DraftFinder,
    private val store: TakeBackStore,
    private val scope: CoroutineScope,
    /** Whether the times it tells run to 24. */
    private val h24: () -> Boolean,
    /** How long the server may still be storing a draft whose answer was lost. */
    private val patienceMs: Long = PATIENCE_MS,
) {
    @Inject
    constructor(
        repo: ScheduledRepository, uploader: AttachmentUploader, network: NetworkMonitor, undo: UndoCenter, sends: SendWatcher,
        drafts: DraftFinder, store: TakeBackStore, @ApplicationContext context: Context,
    ) : this(repo, uploader, network, undo, sends, drafts, store, CoroutineScope(SupervisorJob() + Dispatchers.IO), { TimeFormatStore.uses24Hour(context) })

    private val _busy = MutableStateFlow<Set<String>>(emptySet())

    /** The mails something is being asked for. */
    val busy: StateFlow<Set<String>> = _busy.asStateFlow()

    private val _changes = MutableSharedFlow<Unit>(extraBufferCapacity = 8)

    /** Something was asked, done or not: the list is read again. */
    val changes: SharedFlow<Unit> = _changes.asSharedFlow()

    private val lock = Any()
    private var person = 0

    /** The mails put back whose end was told, or waits to be: not looked at again. */
    private val told = ConcurrentHashMap.newKeySet<String>()

    /** The person left: nothing goes on, nothing is kept. */
    fun forget() {
        synchronized(lock) {
            person++
            scope.coroutineContext.cancelChildren()
            store.clear()
        }
        told.clear()
        _busy.value = emptySet()
    }

    /** Not for somebody who left meanwhile: a write on its way comes after the erasing. */
    private fun note(entry: TakeBack, whose: Int) = synchronized(lock) { if (whose == person) store.put(entry) }

    fun reschedule(m: ScheduledMessage, at: Instant, zone: ZoneId, confirm: Boolean = false) = act(m) {
        repo.reschedule(m.id, at, zone, confirm)
        store.remove(m.id)
        undo.inform(ToastText(R.string.scheduled_done_time))
    }

    /** The server waits 10 s before it sends: the time of « Annuler ». */
    fun sendNow(m: ScheduledMessage, confirm: Boolean = false) = act(m) {
        val answer = repo.sendNow(m.id, confirm)
        store.remove(m.id)
        undo.offer(ToastText(R.string.scheduled_done_now)) { act(m) { repo.undoSendNow(m.id, answer.undoToken) } }
    }

    fun cancel(m: ScheduledMessage) = act(m) {
        repo.cancel(m.id)
        store.remove(m.id)
        val said = if (ScheduledAction.Remove in actionsOf(m, Instant.now())) R.string.scheduled_done_removed else R.string.scheduled_done_cancelled
        undo.offer(ToastText(said)) { restore(m) }
    }

    fun restore(m: ScheduledMessage) = act(m) { repo.restore(m.id) }

    private fun act(m: ScheduledMessage, block: suspend () -> Unit) = act(m.id, m.summary?.subject, block)

    private fun act(id: String, subject: String?, block: suspend () -> Unit): Deferred<ScheduledOutcome> = scope.async {
        if (!network.online.value) {
            undo.inform(ToastText(R.string.scheduled_error_offline))
            return@async ScheduledOutcome.Refused
        }
        // A second tap while the first is on its way.
        if (id in _busy.getAndUpdate { it + id }) return@async ScheduledOutcome.Refused
        try {
            undo.awaiting(block = block)
            ScheduledOutcome.Done
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (e.asksFirst()) {
                ScheduledOutcome.AskFirst
            } else {
                undo.tellLater(ToastText(refusal(e), subject = subject.forToast()))
                ScheduledOutcome.Refused
            }
        } finally {
            _busy.update { it - id }
            _changes.tryEmit(Unit)
        }
    }

    /** The mail goes back to the drafts, whole: held first, so that it does not leave meanwhile. */
    fun toDraft(m: ScheduledMessage) = toDraft(m.id, m.accountId, m.summary?.subject.orEmpty(), m.summary?.to.orEmpty())

    private fun toDraft(id: String, accountId: String, subject: String, to: List<String>) = act(id, subject) {
        val whose = synchronized(lock) { person }
        val entry = TakeBack(id, accountId, subject, to, System.currentTimeMillis())
        told.remove(id)
        note(entry, whose)
        val hold = try {
            repo.hold(id)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // Without an answer it may be held: looked at again at the next opening.
            if (!e.meansNoServer()) store.remove(id)
            throw e
        }
        note(entry.copy(token = hold.editToken), whose)
        finish(entry, hold.editToken, replaces = null)
    }

    /**
     * At the opening of the app, once its lock is open: what a process that ended was putting back in the drafts. One the
     * server still holds is finished. One scheduled again is not taken back unasked, 30 minutes or days later: it is said.
     */
    fun resume() {
        val whose = synchronized(lock) { person }
        store.all().forEach { entry ->
            if (entry.id in told) return@forEach
            scope.launch {
                if (!network.online.value || entry.id in _busy.getAndUpdate { it + entry.id }) return@launch
                try {
                    pickUp(entry, whose)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    // No answer: the next opening asks again.
                } finally {
                    _busy.update { it - entry.id }
                    _changes.tryEmit(Unit)
                }
            }
        }
    }

    private suspend fun pickUp(entry: TakeBack, whose: Int) {
        val now = try {
            repo.detail(entry.id)
        } catch (e: ApiException) {
            if (e.status != 404 || e.payload == null) throw e
            // The mail goes once its draft is stored: nothing to say then.
            if (drafts.find(entry.trace()) != null) store.remove(entry.id) else tell(entry, ToastText(R.string.scheduled_later_gone))
            return
        }
        when (now.status) {
            ScheduledSendStatus.EDITING -> {
                val token = try {
                    entry.token?.let { repo.renew(entry.id, it).editToken }
                } catch (e: ApiException) {
                    if (e.meansNoServer()) throw e
                    null
                }
                // Without its token it is this phone's all the same: held at the tap, whose answer was never read.
                val mine = token ?: if (entry.token == null) repo.takeOver(entry.id).editToken else return tell(entry, ToastText(R.string.scheduled_error_elsewhere))
                note(entry.copy(token = mine), whose)
                finish(entry, mine, replaces = drafts.find(entry.trace()))
            }
            ScheduledSendStatus.SCHEDULED ->
                if (now.sendingNow) tell(entry, ToastText(R.string.scheduled_later_leaving))
                else tell(entry, ToastText(R.string.scheduled_later_again, arg = instantOf(now.sendAt)?.let { whenLabel(it, h24(), Instant.now()) }.orEmpty()), again = true)
            ScheduledSendStatus.SENDING -> tell(entry, ToastText(R.string.scheduled_later_leaving))
            ScheduledSendStatus.SENT -> tell(entry, ToastText(R.string.scheduled_later_sent))
            ScheduledSendStatus.PAUSED, ScheduledSendStatus.FAILED, ScheduledSendStatus.UNCERTAIN -> tell(entry, ToastText(R.string.scheduled_draft_paused), again = true)
            ScheduledSendStatus.CANCELLED -> tell(entry, ToastText(R.string.scheduled_later_gone))
        }
    }

    private fun TakeBack.trace() = DraftTrace(accountId, at, subject, to)

    /** How [entry] ended; kept until it is on screen. [again]: with « Remettre en brouillon ». */
    private fun tell(entry: TakeBack, text: ToastText, again: Boolean = false) =
        tell(entry, text, if (again) ToastAction(R.string.scheduled_to_draft) { toDraft(entry.id, entry.accountId, entry.subject, entry.to) } else null)

    private fun tell(entry: TakeBack, text: ToastText, action: ToastAction?) {
        told.add(entry.id)
        undo.tellLater(text.copy(subject = entry.subject.forToast()), action, onShown = { store.remove(entry.id) })
    }

    /** Held by this phone with [token]: made a draft, in the place of the copy [replaces] an earlier try left. */
    private suspend fun finish(entry: TakeBack, token: String, replaces: DraftRef?) {
        val saved = try {
            save(entry.id, token, replaces)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            return notBack(entry, token, asked = !e.meansNoServer())
        }
        when {
            saved.stillThere -> tell(entry, ToastText(R.string.scheduled_draft_twice))
            else -> tell(
                entry, ToastText(if (saved.imagesApart) R.string.scheduled_done_draft_images else R.string.scheduled_done_draft),
                saved.draft?.let { d -> ToastAction(R.string.scheduled_open_draft) { sends.open(HeldReopen(d, saved.options)) } },
            )
        }
    }

    /**
     * The draft could not be stored ([asked]: the server says so), or its answer was lost: then the server may be storing it
     * still, and the mail goes once it has.
     */
    private suspend fun notBack(entry: TakeBack, token: String, asked: Boolean) {
        val until = System.currentTimeMillis() + if (asked) 0 else patienceMs
        try {
            while (System.currentTimeMillis() < until) {
                repo.detail(entry.id)
                delay(LOOK_AGAIN_MS)
            }
            repo.release(entry.id, token)
            tell(entry, ToastText(R.string.scheduled_draft_paused))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (e is ApiException && e.status == 404 && e.payload != null) {
                val draft = runCatching { drafts.find(entry.trace()) }.getOrNull()
                tell(entry, ToastText(R.string.scheduled_done_draft), draft?.let { d -> ToastAction(R.string.scheduled_open_draft) { sends.open(HeldReopen(d)) } })
            } else {
                // Nobody knows: said now, and looked at again at the next opening.
                undo.tellLater(ToastText(R.string.scheduled_draft_failed, subject = entry.subject.forToast()))
            }
        }
    }

    private class Saved(val draft: DraftRef?, val options: ReopenOptions, val stillThere: Boolean, val imagesApart: Boolean)

    private suspend fun save(id: String, token: String, replaces: DraftRef?): Saved {
        val detail = repo.detail(id)
        val spec = requireNotNull(detail.spec) { "nothing left of it" }
        val uploads = detail.attachments.map { f ->
            uploader.upload(PickedFile(f.filename, f.contentType, f.propertySize.toLong()) { repo.file(id, f.index.toInt()) }) { _, _ -> }.id
        }
        val high = spec.priority == ScheduledDetailSpec.Priority.HIGH
        val result = repo.saveDraft(
            SaveDraftBody(
                accountId = detail.accountId,
                aliasId = spec.aliasId,
                to = SaveDraftBodyTo.ListStringValue(spec.to),
                cc = spec.cc,
                bcc = spec.bcc,
                subject = spec.subject,
                body = spec.body,
                bodyIsHtml = spec.bodyIsHtml,
                quotedBody = spec.quotedBody,
                quotedBodyHtml = spec.quotedBodyHtml,
                editedSignature = spec.signature.orEmpty(),
                inReplyTo = spec.inReplyTo,
                references = spec.references,
                priority = when (spec.priority) {
                    ScheduledDetailSpec.Priority.HIGH -> SaveDraftBody.Priority.HIGH
                    ScheduledDetailSpec.Priority.LOW -> SaveDraftBody.Priority.LOW
                    ScheduledDetailSpec.Priority.NORMAL -> null
                },
                readReceipt = spec.readReceipt?.takeIf { it },
                existingUid = replaces?.let { MailSendRescheduleScheduledRequestSendAt.BigDecimalValue(BigDecimal(it.uid)) },
                existingFolder = replaces?.folder,
                existingAccountId = replaces?.accountId,
                uploadedAttachments = uploads.ifEmpty { null },
                fromScheduled = SaveDraftBodyFromScheduled(id = id, editToken = token),
            ),
        )
        return Saved(
            draft = result.uid?.let { DraftRef(it.toLong(), result.folder, detail.accountId) },
            options = ReopenOptions(highPriority = high, readReceipt = spec.readReceipt == true),
            stillThere = result.scheduledRemoved == false,
            // The server does not say which picture of the quote is which file.
            imagesApart = spec.quotedBodyHtml?.contains("cid:") == true && detail.attachments.any { it.kind == "forwarded" && it.contentType.startsWith("image/") },
        )
    }

    private companion object {
        const val PATIENCE_MS = 8_000L
        const val LOOK_AGAIN_MS = 1_000L
    }
}
