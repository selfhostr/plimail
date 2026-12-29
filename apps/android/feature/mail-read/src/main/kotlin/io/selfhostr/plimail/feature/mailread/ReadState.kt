package io.selfhostr.plimail.feature.mailread

import androidx.compose.ui.graphics.ImageBitmap
import io.selfhostr.plimail.api.models.AttachmentInfo
import io.selfhostr.plimail.api.models.AccountWithAliases
import io.selfhostr.plimail.api.models.MailAddress
import io.selfhostr.plimail.api.models.MailUnsubscribeResult
import io.selfhostr.plimail.feature.maillist.data.Promotions
import io.selfhostr.plimail.api.models.MessageBody
import io.selfhostr.plimail.api.models.MessageDetail
import io.selfhostr.plimail.api.models.ThreadMessage
import io.selfhostr.plimail.core.network.fileSize
import io.selfhostr.plimail.core.designsystem.LabelOption
import io.selfhostr.plimail.feature.maillist.data.MailRow
import java.io.File
import java.time.Instant

data class Address(val name: String, val email: String) {
    /** The name when there is one, else the address. */
    val label: String get() = name.ifBlank { email }
}

/** One message of the reader: the opened one, or another of its thread. */
data class ReaderMessage(
    val id: String,
    val accountId: String,
    val accountEmail: String,
    val folder: String,
    val subject: String?,
    val fromName: String?,
    val fromEmail: String?,
    val to: List<Address>,
    val cc: List<Address>,
    val replyTo: List<Address>,
    val date: Instant?,
    val snippet: String?,
    val isRead: Boolean,
    val isStarred: Boolean,
    val isDraft: Boolean = false,
    /** Ids of the labels the message holds; only the opened message (from `mail.getMessage`) carries them. */
    val labelIds: List<String> = emptyList(),
    /** The message has a `List-Unsubscribe` header: « Se désabonner » is offered. */
    val canUnsubscribe: Boolean = false,
    /** The user already unsubscribed (`unsubscribed_at`). */
    val unsubscribed: Boolean = false,
    /** The name of the mailbox that received it ("Perso"): said in place of the user's own address. */
    val accountName: String = "",
    /**
     * `sender_verified`: the server that received the mail vouches for its sender (true), or does not (false), or
     * nothing is known (null, absent on an older server). Kept for later; no decoration is drawn from it.
     */
    val senderVerified: Boolean? = null,
) {
    /** The message sits in a junk folder: « Pas un spam » puts it back. */
    val inJunk: Boolean
        get() = folder.lowercase().let { it == "junk" || it == "spam" || it.endsWith(".junk") || it.endsWith("/junk") }

    /** Where an answer goes when it is not to the sender: the addresses of Reply-To other than From, never their names. */
    val replyElsewhere: List<String>
        get() = replyTo.map { it.email.trim() }.filter { it.isNotEmpty() && !it.equals(fromEmail?.trim(), ignoreCase = true) }.distinctBy { it.lowercase() }

    /** The account's own address is among the recipients ("À moi"). */
    val toMe: Boolean get() = (to + cc).any { it.email.equals(accountEmail, ignoreCase = true) }
    val senderLabel: String get() = fromName?.takeIf { it.isNotBlank() } ?: fromEmail.orEmpty()
}

data class Attachment(val part: String, val filename: String, val type: String, val size: Long) {
    /** The types the thumbnail route makes (spec mail.getAttachmentThumbnail): PNG and JPEG. */
    val thumbnailable: Boolean
        get() = type.substringBefore(';').trim().lowercase() in setOf("image/png", "image/jpeg", "image/jpg", "image/pjpeg")

    /** The extension shown on the badge when there is no thumbnail (`PDF`). */
    val badge: String
        get() = filename.substringAfterLast('.', "").takeIf { it.isNotEmpty() && it.length <= 4 && it != filename }?.uppercase()
            ?: type.substringAfter('/').substringBefore(';').take(4).uppercase()
}

/** The body of `mail.getBody`, as the reader shows it. */
data class ReaderBody(
    val html: String?,
    val text: String?,
    val darkCss: String?,
    val lightOnly: Boolean,
    val attachments: List<Attachment>,
    /** Blocking removed remote images from this HTML: the banner offers to show them. */
    val imagesHidden: Boolean,
    /** Loaded with `remoteImages=1` (the user asked to see the images). */
    val remoteImagesRequested: Boolean = false,
    /** The server blocks the remote images of this message (`remoteImagesBlocked`): after a tap it means the user's own setting says never. */
    val remoteImagesBlocked: Boolean = false,
    /** `senderWarning`: the server could not confirm that the mail comes from its address. Absent on an older server: false. */
    val senderWarning: Boolean = false,
    /** `pgp` is `encrypted`: the phone has no key, the body is not shown. */
    val encrypted: Boolean = false,
) {
    /** The images are still hidden after the user asked for them: the setting « never » wins, nothing to tap. */
    val imagesRefused: Boolean get() = imagesHidden && remoteImagesRequested && remoteImagesBlocked
}

sealed interface BodyState {
    data object Loading : BodyState
    data class Ready(val body: ReaderBody) : BodyState
    data class Failed(val error: ReadError) : BodyState
}

data class AttachmentKey(val messageId: String, val part: String)

sealed interface DownloadState {
    /** [progress] in 0..1, null while the size is unknown. */
    data class Running(val progress: Float?) : DownloadState
    data class Done(val file: File) : DownloadState
    data object Failed : DownloadState
}

enum class ReadError { NotFound, Network, ServerBusy, Unknown }

/**
 * A short message in the snackbar. [Offline]: an action refused because the phone has no network. [NotKept]: an
 * attachment that is not on the phone, and the server does not answer.
 */
enum class ReadNotice { ActionFailed, DownloadFailed, NotKept, NoApp, Offline, Unsubscribed, UnsubscribeMail, UnsubscribeNone, LabelsFailed, Saved, SaveFailed, PromoFailed }

data class FolderChoice(val path: String, val name: String, val delimiter: String? = "/", val special: Boolean = false)

/** The folders of another account of the user, where the message can be moved too. */
data class AccountFolders(val accountId: String, val label: String, val folders: List<FolderChoice>)

/** The "Déplacer" sheet: [folders] null while they load; [others] are the user's other accounts, as they load. */
data class MoveSheet(
    val folders: List<FolderChoice>? = null,
    val failed: Boolean = false,
    val others: List<AccountFolders> = emptyList(),
)

data class ReadUiState(
    val messageId: String,
    val loading: Boolean = true,
    val error: ReadError? = null,
    /** The thread, newest first; just the message when it has no thread. */
    val thread: List<ReaderMessage> = emptyList(),
    /** The mail of the conversation shown (iOS `current`), picked in the conversation strip; null for the opened one. */
    val selected: String? = null,
    /** The other mails of the conversation are on their way; [threadCount]: how many it has in all, as the list said (0: unknown). */
    val threadLoading: Boolean = false,
    val threadCount: Int = 0,
    val bodies: Map<String, BodyState> = emptyMap(),
    val downloads: Map<AttachmentKey, DownloadState> = emptyMap(),
    val thumbnails: Map<AttachmentKey, ImageBitmap> = emptyMap(),
    /** A link the user touched in a body, waiting for the confirmation to open it. */
    val pendingLink: String? = null,
    val move: MoveSheet? = null,
    /** An action on the message is running: the action bar waits. */
    val busy: Boolean = false,
    val notice: ReadNotice? = null,
    /** The user's labels (`labels.list`), to draw the chips and fill the picker. */
    val labels: List<LabelOption> = emptyList(),
    val labelSheet: Boolean = false,
    /** Which accounts file their promotions, when the server has them. */
    val promotions: Promotions? = null,
    /** « Ce n'est pas une promotion » was just said: the banner says where the mail is, with « Annuler ». */
    val correction: PromoCorrection? = null,
    /** « Se désabonner » waits for the confirmation. */
    val confirmUnsubscribe: Boolean = false,
) {
    val message: ReaderMessage? get() = thread.firstOrNull { it.id == messageId }

    /** The mail on screen: the one picked in the conversation, else the opened one. */
    val shown: ReaderMessage? get() = selected?.let { id -> thread.firstOrNull { it.id == id } } ?: message

    /** The chips of the opened message: its labels the user still has. */
    val messageLabels: List<LabelOption>
        get() = message?.labelIds.orEmpty().mapNotNull { id -> labels.firstOrNull { it.id == id } }
}

sealed interface ReadEvent {
    /** The message left this folder (archived, deleted, moved, marked unread): back to the list. */
    data object Close : ReadEvent
    /** [text]: a reply the assistant wrote, for the composer to open with. */
    data class Compose(val mode: ComposeMode, val messageId: String, val text: String? = null) : ReadEvent
    data class OpenLink(val url: String) : ReadEvent

    /** The mail that asks the sender to stop, to write from the address that received theirs. */
    data class PrepareMail(val mailto: String, val accountId: String, val recipients: List<String>) : ReadEvent
    data class OpenFile(val file: File, val type: String) : ReadEvent
}

private fun List<MailAddress>?.addresses() = orEmpty().map { Address(it.name, it.email) }

private fun String?.instant(): Instant? = this?.let { runCatching { Instant.parse(it) }.getOrNull() }

internal fun MessageDetail.toReader() = ReaderMessage(
    id = id, accountId = accountId, accountEmail = accountEmail, folder = folder, subject = subject,
    fromName = fromName, fromEmail = fromEmail, to = toAddresses.addresses(), cc = ccAddresses.addresses(),
    replyTo = replyTo.addresses(), date = date.instant(), snippet = snippet, isRead = isRead, isStarred = isStarred,
    labelIds = labels.orEmpty(), canUnsubscribe = !listUnsubscribe.isNullOrBlank(), unsubscribed = unsubscribedAt != null,
    accountName = accountName, senderVerified = senderVerified,
)

/** The message as its row in the list knows it, until `mail.getMessage` answers. */
internal fun MailRow.toReader(account: AccountWithAliases?) = ReaderMessage(
    id = id, accountId = accountId, accountEmail = account?.emailAddress.orEmpty(), folder = folder, subject = subject,
    fromName = fromName, fromEmail = fromEmail, to = to.addresses(), cc = cc.addresses(), replyTo = emptyList(),
    date = date.instant(), snippet = snippet, isRead = isRead, isStarred = isStarred, labelIds = labels,
    accountName = account?.name.orEmpty(), senderVerified = senderVerified,
)

internal fun ThreadMessage.toReader() = ReaderMessage(
    id = id, accountId = accountId, accountEmail = accountEmail, folder = folder, subject = subject,
    fromName = fromName, fromEmail = fromEmail, to = toAddresses.addresses(), cc = ccAddresses.addresses(),
    replyTo = replyTo.addresses(), date = date.instant(), snippet = snippet, isRead = isRead, isStarred = isStarred,
    isDraft = isDraft, accountName = accountName, senderVerified = senderVerified,
)

internal fun AttachmentInfo.toReader() = Attachment(part, filename, type, fileSize)

internal fun MessageBody.toReader(remoteImagesRequested: Boolean) = ReaderBody(
    html = html, text = text, darkCss = darkCss, lightOnly = lightOnly,
    attachments = attachments.map { it.toReader() },
    imagesHidden = hasBlockedRemoteImages,
    remoteImagesRequested = remoteImagesRequested,
    remoteImagesBlocked = remoteImagesBlocked,
    senderWarning = senderWarning == true,
    encrypted = pgp == MessageBody.Pgp.ENCRYPTED,
)

/**
 * The mail [shownId] the person took out of Promotions: [id] is what the server calls it now, null when it did not say
 * (then nothing can be taken back). [moved]: it left the folder.
 */
data class PromoCorrection(
    val shownId: String,
    val id: String?,
    val moved: Boolean,
    val busy: Boolean = false,
    /** The sender's next mails stay in the inbox. */
    val stays: Boolean = true,
    /** The folder the mail was taken from. */
    val from: String = "",
)

/** What `mail.unsubscribe` did: nothing to do (one click), a page to open, a mail to send, or nothing to go on. */
internal sealed interface UnsubscribeOutcome {
    data object OneClick : UnsubscribeOutcome
    data class Page(val url: String) : UnsubscribeOutcome
    data class Mail(val address: String) : UnsubscribeOutcome
    data object None : UnsubscribeOutcome
}

internal fun MailUnsubscribeResult.toOutcome(): UnsubscribeOutcome = when (this) {
    is MailUnsubscribeResult.MailUnsubscribeResultAnyOf1Value -> UnsubscribeOutcome.OneClick
    is MailUnsubscribeResult.MailUnsubscribeResultAnyOfValue -> {
        // Nothing but https is ever opened.
        val page = value.url?.takeIf { it.startsWith("https://", ignoreCase = true) }
        val mail = value.mailto?.takeIf { it.isNotBlank() }
        when {
            page != null -> UnsubscribeOutcome.Page(page)
            mail != null -> UnsubscribeOutcome.Mail(if (mail.startsWith("mailto:", ignoreCase = true)) mail else "mailto:$mail")
            else -> UnsubscribeOutcome.None
        }
    }
}
