package io.selfhostr.plimail.feature.compose

import io.selfhostr.plimail.core.network.ApiException
import kotlinx.serialization.Serializable
import java.io.InputStream
import java.security.DigestInputStream
import java.security.MessageDigest

/*
 * One key, one message. The server answers a key it knows with the answer of the first time, without looking at the text:
 * a message corrected after a lost answer, sent again under the same key, would be said to be sent while the earlier one
 * went. So the key goes with what was sent ([SendAttempt.print]), and changes with it.
 */

@Serializable
enum class SendKind { Send, Schedule }

/** The last message handed to the server under its key, and what is known of it. */
@Serializable
data class SendAttempt(
    val kind: SendKind,
    /** What the reader would have received ([messagePrint]); [OPENED] for a draft opened again and not touched since. */
    val print: String,
    /** No answer says that it did not go. */
    val unsure: Boolean,
    /** The key cannot serve again, even for the same message: the server keeps « may have been sent » or another content under it. */
    val spent: Boolean = false,
) {
    /** The same message once more. */
    fun isAgain(kind: SendKind, print: String) = this.kind == kind && (this.print == print || this.print == OPENED)

    companion object {
        /**
         * The saved draft of a send that may have gone: read back, its text is not the one that was sent, but its message
         * is. Also a message whose earlier version the person went to see among the scheduled ones.
         */
        const val OPENED = "opened"
    }
}

/** What an answer says of the message it was asked to send. */
internal enum class SendVerdict {
    /** Nothing went under this key, whatever an earlier try did: the server says it, or the mail server refused the message. */
    Refused,

    /** Nothing went for this request, turned away or refused while it was prepared: it says nothing of an earlier try. */
    NotTaken,

    /** It may have gone. */
    Unsure,

    /** It may have gone, and its key answers nothing else from now on (`check_sent`). */
    CheckSent,

    /** The key is of another content (`send_changed`). */
    Changed,
}

internal fun Throwable.sendVerdict(): SendVerdict {
    if (this !is ApiException) return SendVerdict.Unsure
    val said = payload?.error?.trim().orEmpty()
    return when {
        payload?.code == "check_sent" -> SendVerdict.CheckSent
        payload?.code == "send_changed" -> SendVerdict.Changed
        payload?.code == "not_sent" -> SendVerdict.Refused
        said.isEmpty() -> SendVerdict.Unsure
        payload?.code == "smtp_disabled" -> SendVerdict.NotTaken
        // Being delivered at this moment, or too slow to come in whole.
        status == 408 || status == 409 -> SendVerdict.Unsure
        status in 400..499 || said.startsWith("Could not fetch attachment") -> SendVerdict.NotTaken
        // The transport could not be opened: the account is to be signed in again.
        status == 502 && payload?.code in setOf("oauth_reauth", "oauth_app_config") -> SendVerdict.NotTaken
        // A server without « not_sent »: why the mail server did not take it, or in general words that it did not go.
        status == 500 && (said.startsWith("Failed to send message") || saysWhy(said, payload?.code)) -> SendVerdict.Refused
        else -> SendVerdict.Unsure
    }
}

private fun saysWhy(said: String, code: String?) = (sendFailure(said, code) as? ComposeError.SendFailed)?.let { it.reason != null || it.said != null } == true

/** The same for two messages a reader could not tell apart: [parts] in order, each with its length, so that none runs into the next. */
internal fun messagePrint(parts: List<String?>): String {
    val sha = MessageDigest.getInstance("SHA-256")
    for (part in parts) {
        val bytes = part?.encodeToByteArray()
        sha.update("${bytes?.size ?: -1}:".encodeToByteArray())
        bytes?.let(sha::update)
    }
    return sha.digest().hex()
}

/** Spaces and line ends do not make another message. */
internal fun String.evenSpaces(): String = trim().replace(SPACES, " ")

private val SPACES = Regex("[\\s\\u00a0]+")

/** Addresses whatever their order and letter case; their names are not read by the server. */
internal fun List<Recipient>.evenAddresses(): List<String> = map { it.email.trim().lowercase() }.distinct().sorted()

private fun ByteArray.hex() = joinToString("") { "%02x".format(it) }

/** [file], which also says what its bytes were once it was read to the end: the last reading counts. */
internal class PrintedFile(file: PickedFile) {
    @Volatile
    private var sha: MessageDigest? = null

    val file = PickedFile(file.name, file.type, file.size, file.source) { printed(file.open()) }

    private fun printed(input: InputStream): InputStream {
        val digest = MessageDigest.getInstance("SHA-256")
        sha = digest
        return DigestInputStream(input, digest)
    }

    fun print(): String? = sha?.digest()?.hex()
}
