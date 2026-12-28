package io.selfhostr.plimail.feature.compose

import androidx.compose.ui.text.input.TextFieldValue

/** A file in the message: one being uploaded or uploaded, or a file of the forwarded original. */
sealed interface ComposeAttachment {
    val key: String
    val name: String
    val size: Long?

    data class Upload(
        override val key: String,
        override val name: String,
        override val size: Long?,
        /** 0 to 1 while sending; null when the size is unknown. */
        val progress: Float? = 0f,
        /** The server id once uploaded (`uploadedAttachments`). */
        val serverId: String? = null,
        val type: String = "",
        /** See [KeptFile]. */
        val source: String? = null,
        val uploadedAt: Long = 0,
        /** The SHA-256 of its bytes: the same file uploaded again is still the same. */
        val print: String? = null,
        /** It could not be attached: the message neither goes nor replaces its draft without it until the person decides. */
        val failed: Boolean = false,
    ) : ComposeAttachment {
        val uploading: Boolean get() = serverId == null && !failed
    }

    data class Forwarded(override val key: String, val file: ForwardedFile) : ComposeAttachment {
        override val name: String get() = file.name
        override val size: Long get() = file.size
    }
}

/** What the composer tells the user; each maps to one French string. */
sealed interface ComposeError {
    data object LoadFailed : ComposeError
    data object Network : ComposeError
    data object NoAccount : ComposeError
    data object NoRecipient : ComposeError
    data class BadRecipient(val text: String) : ComposeError
    data object WaitFiles : ComposeError
    data class TooLarge(val name: String) : ComposeError
    data object StorageFull : ComposeError
    data class UploadFailed(val name: String) : ComposeError
    data object RateLimited : ComposeError

    /** `409 draft_encrypted`: the saved copy is encrypted and this app has no key; nothing was stored or deleted. */
    data object DraftEncrypted : ComposeError
    data object SmtpDisabled : ComposeError
    /** [reason], in the app's words; else [said], what the mail server itself answered; else nothing more is known. */
    data class SendFailed(val reason: SendReason? = null, val said: String? = null) : ComposeError
    data object SendUnknown : ComposeError
    data object ScheduleFailed : ComposeError
    data object ScheduleTooSoon : ComposeError
    data object ScheduleTooFar : ComposeError
    data object ScheduleTooMany : ComposeError
    data object UndoTooLate : ComposeError
    data object UndoFailed : ComposeError
    data object SaveFailed : ComposeError

    /** A message taken back whose draft is not on the server any more: this is the phone's copy, saved as another. */
    data object DraftElsewhere : ComposeError

    /** A message taken back without these files: the phone cannot read them any more. */
    data class FilesLost(val names: String) : ComposeError

    /** What the saved draft holds could not all be read: it stays in Drafts as it is, this is another message. */
    data object DraftIncomplete : ComposeError
    data object DeleteFailed : ComposeError
}

/** Where the message stands once "Envoyer" was pressed. */
sealed interface SendPhase {
    data object Editing : SendPhase

    /** The request is on its way. */
    data object Sending : SendPhase

    /** Held by the server for the undo window: "Annuler" is offered for [secondsLeft] more seconds. */
    data class Held(val pendingId: String, val secondsLeft: Int) : SendPhase

    /** The window is over (or there was none): waiting for the outcome. */
    data object Delivering : SendPhase

    /** Handed to the server for [at]: the time is shown for a moment, then the screen closes. */
    data class Scheduled(val at: java.time.Instant) : SendPhase

    /** Delivered: the screen closes. */
    data object Sent : SendPhase

    /** The outcome is unknown (`unknown`, or no answer for as long as the server may wait): the user should check Sent. */
    data object Unknown : SendPhase
}

/** A question in a dialog before going on. */
enum class ComposeDialog {
    NoSubject,
    Discard,
    Schedule,

    /** Files could not be attached ([ComposeUiState.missing]): go on without them? */
    SendWithoutFiles,
    ScheduleWithoutFiles,
    SaveWithoutFiles,

    /** An earlier version of this message may have gone: send this one too? */
    SendChanged,
    ScheduleChanged,

    /** This very message may have gone, and the server will not say more: send it once more? */
    SendAgain,

    /** The server has an earlier version of this message among the scheduled ones. */
    ScheduleExists,
}

/** The autosave line next to the toolbar. */
sealed interface DraftStatus {
    data object Idle : DraftStatus
    data object Saving : DraftStatus
    data class Saved(val at: String) : DraftStatus
    data object Failed : DraftStatus
}

data class ComposeUiState(
    val mode: ComposeMode = ComposeMode.New,
    val loading: Boolean = true,
    val loadError: ComposeError? = null,
    val identities: List<Identity> = emptyList(),
    val from: Identity? = null,
    val to: List<Recipient> = emptyList(),
    val cc: List<Recipient> = emptyList(),
    val bcc: List<Recipient> = emptyList(),
    val showCcBcc: Boolean = false,
    /** What is being typed in each recipient field, before it becomes a chip. */
    val inputs: Map<RecipientField, String> = emptyMap(),
    val activeField: RecipientField? = null,
    val suggestions: List<Recipient> = emptyList(),
    val subject: String = "",
    val body: TextFieldValue = TextFieldValue(""),
    val rich: Boolean = false,
    val quote: Quote? = null,
    val signatureRemoved: Boolean = false,
    /** A reopened draft: its text already holds the signature it was saved with, so none is added. */
    val signatureInText: Boolean = false,
    val attachments: List<ComposeAttachment> = emptyList(),
    /** The user's reply templates (`replyTemplates`), offered under "Modèles". */
    val templates: List<MailTemplate> = emptyList(),
    val highPriority: Boolean = false,
    val readReceipt: Boolean = false,
    val draft: DraftRef? = null,
    val draftStatus: DraftStatus = DraftStatus.Idle,
    val phase: SendPhase = SendPhase.Editing,
    /**
     * With [SendPhase.Delivering]: what the slow mail server was said to take (see [waitingLevel]): 0 nothing, 1 it checks
     * the message, 2 it may take minutes and the screen may be left, the send goes on.
     */
    val waiting: Int = 0,
    val dialog: ComposeDialog? = null,
    val error: ComposeError? = null,
    /** Set once the screen should close (sent, discarded, or saved and left). */
    val closed: Boolean = false,
    /** The user changed something since the screen opened. */
    val edited: Boolean = false,
    /** The assistant is set up for this user (`ai.getSettings`): "Assistant IA" is shown. */
    val aiReady: Boolean = false,
    /** The assistant's sheet, while it is open. */
    val ai: AiDraftState? = null,
    /** The `Reply-To` addresses of the original other than its sender's. */
    val replyElsewhere: List<String> = emptyList(),
) {
    /** Those the message still goes to: said under « À », whatever name they came with. */
    val replyTo: List<String> get() = replyElsewhere.filter { e -> (to + cc + bcc).any { it.email.equals(e, ignoreCase = true) } }

    fun recipients(field: RecipientField): List<Recipient> = when (field) {
        RecipientField.To -> to
        RecipientField.Cc -> cc
        RecipientField.Bcc -> bcc
    }

    fun input(field: RecipientField): String = inputs[field].orEmpty()

    /** The signature that will go, as text; null when there is none or it was removed. */
    val signature: String? get() = if (signatureRemoved || signatureInText) null else from?.signatureHtml?.let(::signatureText)?.ifBlank { null }

    /** The files with a chip: the inline images of the quote travel with the message but are not listed. */
    val chips: List<ComposeAttachment> get() = attachments.filterNot { it is ComposeAttachment.Forwarded && it.file.contentId != null }

    val uploading: Boolean get() = attachments.any { it is ComposeAttachment.Upload && it.uploading }

    /** The files that could not be attached. */
    val missing: List<ComposeAttachment.Upload> get() = attachments.filterIsInstance<ComposeAttachment.Upload>().filter { it.failed }

    val attachedBytes: Long get() = (attachments - missing.toSet()).sumOf { it.size ?: 0L }

    /** Nothing changed by the user and no draft saved: leaving needs no question. */
    val pristine: Boolean get() = !edited && draft == null

    val editable: Boolean get() = phase == SendPhase.Editing && !loading && loadError == null

    /** Someone to send to, as a chip or still typed: "Envoyer" is dimmed without. */
    val hasRecipient: Boolean
        get() = (to + cc + bcc).isNotEmpty() || inputs.values.any { it.isNotBlank() }
}

/** What the assistant does to the text being written (iOS `AIDraftSheet`, `ai.run` write actions). */
enum class DraftAction { Fix, Improve, Shorten }

/** Why the assistant did not answer, by the codes of `ai.run`. */
enum class AiFailure { NotConfigured, Quota, Unreachable, Failed }

/**
 * The assistant's sheet over the composer: the action run on the text, its answer as it is, and why it failed. The
 * answer replaces the text only when the user asks for it.
 */
data class AiDraftState(
    val action: DraftAction? = null,
    val text: String = "",
    val running: Boolean = false,
    val failure: AiFailure? = null,
) {
    /** The answer "Remplacer mon texte" puts in place of the text; null while there is none. */
    val answer: String? get() = if (running) null else text.trim().ifEmpty { null }
}
