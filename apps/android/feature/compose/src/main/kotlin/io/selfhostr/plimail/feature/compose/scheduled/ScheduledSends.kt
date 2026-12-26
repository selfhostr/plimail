package io.selfhostr.plimail.feature.compose.scheduled

import io.selfhostr.plimail.api.models.SaveDraftBody
import io.selfhostr.plimail.api.models.SaveDraftBodyFromScheduled
import io.selfhostr.plimail.api.models.SaveDraftBodyTo
import io.selfhostr.plimail.api.models.ScheduledDetailSpec
import io.selfhostr.plimail.api.models.ScheduledMessage
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.NetworkMonitor
import io.selfhostr.plimail.core.ui.ToastAction
import io.selfhostr.plimail.core.ui.ToastText
import io.selfhostr.plimail.core.ui.UndoCenter
import io.selfhostr.plimail.core.ui.forToast
import io.selfhostr.plimail.feature.compose.AttachmentUploader
import io.selfhostr.plimail.feature.compose.DraftRef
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
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.getAndUpdate
import kotlinx.coroutines.flow.update
import java.time.Instant
import java.time.ZoneId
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
    private val scope: CoroutineScope,
) {
    @Inject
    constructor(repo: ScheduledRepository, uploader: AttachmentUploader, network: NetworkMonitor, undo: UndoCenter, sends: SendWatcher) :
        this(repo, uploader, network, undo, sends, CoroutineScope(SupervisorJob() + Dispatchers.IO))

    private val _busy = MutableStateFlow<Set<String>>(emptySet())

    /** The mails something is being asked for. */
    val busy: StateFlow<Set<String>> = _busy.asStateFlow()

    private val _changes = MutableSharedFlow<Unit>(extraBufferCapacity = 8)

    /** Something was asked, done or not: the list is read again. */
    val changes: SharedFlow<Unit> = _changes.asSharedFlow()

    /** The person left. */
    fun forget() {
        scope.coroutineContext.cancelChildren()
        _busy.value = emptySet()
    }

    fun reschedule(m: ScheduledMessage, at: Instant, zone: ZoneId, confirm: Boolean = false) = act(m) {
        repo.reschedule(m.id, at, zone, confirm)
        undo.inform(ToastText(R.string.scheduled_done_time))
    }

    /** The server waits 10 s before it sends: the time of « Annuler ». */
    fun sendNow(m: ScheduledMessage, confirm: Boolean = false) = act(m) {
        val answer = repo.sendNow(m.id, confirm)
        undo.offer(ToastText(R.string.scheduled_done_now)) { act(m) { repo.undoSendNow(m.id, answer.undoToken) } }
    }

    fun cancel(m: ScheduledMessage) = act(m) {
        repo.cancel(m.id)
        val said = if (ScheduledAction.Remove in actionsOf(m, Instant.now())) R.string.scheduled_done_removed else R.string.scheduled_done_cancelled
        undo.offer(ToastText(said)) { restore(m) }
    }

    fun restore(m: ScheduledMessage) = act(m) { repo.restore(m.id) }

    private fun act(m: ScheduledMessage, block: suspend () -> Unit): Deferred<ScheduledOutcome> = scope.async {
        if (!network.online.value) {
            undo.inform(ToastText(R.string.scheduled_error_offline))
            return@async ScheduledOutcome.Refused
        }
        // A second tap while the first is on its way.
        if (m.id in _busy.getAndUpdate { it + m.id }) return@async ScheduledOutcome.Refused
        try {
            undo.awaiting(block = block)
            ScheduledOutcome.Done
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (e.asksFirst()) {
                ScheduledOutcome.AskFirst
            } else {
                undo.tellLater(ToastText(refusal(e), subject = m.summary?.subject.forToast()))
                ScheduledOutcome.Refused
            }
        } finally {
            _busy.update { it - m.id }
            _changes.tryEmit(Unit)
        }
    }

    /** The mail goes back to the drafts, whole: held first, so that it does not leave meanwhile. */
    fun toDraft(m: ScheduledMessage) = act(m) {
        val hold = repo.hold(m.id)
        val saved = try {
            save(m.id, hold.editToken)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return@act notBack(m, hold.editToken)
        }
        val subject = m.summary?.subject.forToast()
        if (saved.stillThere) {
            undo.tellLater(ToastText(R.string.scheduled_draft_twice, subject = subject))
            return@act
        }
        val text = ToastText(if (saved.imagesApart) R.string.scheduled_done_draft_images else R.string.scheduled_done_draft)
        undo.tellLater(text, saved.draft?.let { d -> ToastAction(R.string.scheduled_open_draft) { sends.open(HeldReopen(d, saved.options)) } })
    }

    /** The draft could not be stored, or its answer was lost: the row says which. */
    private suspend fun notBack(m: ScheduledMessage, token: String) {
        val subject = m.summary?.subject.forToast()
        val said = try {
            repo.release(m.id, token)
            R.string.scheduled_draft_paused
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // The row goes only once the draft is stored.
            if (e is ApiException && e.status == 404 && e.payload != null) R.string.scheduled_done_draft else R.string.scheduled_draft_failed
        }
        undo.tellLater(ToastText(said, subject = subject))
    }

    private class Saved(val draft: DraftRef?, val options: ReopenOptions, val stillThere: Boolean, val imagesApart: Boolean)

    private suspend fun save(id: String, token: String): Saved {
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
}
