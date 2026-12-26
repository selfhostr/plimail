package io.selfhostr.plimail.feature.compose

import androidx.annotation.StringRes

/** Why a message did not go, in the app's words. The server has English sentences for them (`packages/smtp/src/errors.ts`). */
enum class SendReason(@StringRes val message: Int) {
    Connect(R.string.compose_send_reason_connect),
    SignIn(R.string.compose_send_reason_sign_in),
    Busy(R.string.compose_send_reason_busy),
    Refused(R.string.compose_send_reason_refused),
    Tls(R.string.compose_send_reason_tls),
    MicrosoftOff(R.string.compose_send_reason_microsoft_off),
    FilesGone(R.string.compose_send_reason_files_gone),
}

/** What to say of a refused send: [said] is the server's sentence, [code] its code. Nothing in English that is Plimail's own. */
internal fun sendFailure(said: String?, code: String?): ComposeError {
    val text = said.orEmpty().trim()
    fun starts(vararg s: String) = s.any { text.startsWith(it, ignoreCase = true) }
    return when {
        code == "smtp_disabled" -> ComposeError.SmtpDisabled
        code == "check_sent" || starts("This message is already being sent") -> ComposeError.SendUnknown
        code == "smtp_auth_disabled" -> ComposeError.SendFailed(SendReason.MicrosoftOff)
        code == "oauth_reauth" || code == "oauth_app_config" || starts("Authentication failed") -> ComposeError.SendFailed(SendReason.SignIn)
        starts("Could not connect to the mail server") -> ComposeError.SendFailed(SendReason.Connect)
        starts("The mail server has too many open connections", "The mail server is rate limiting") -> ComposeError.SendFailed(SendReason.Busy)
        starts("Message was rejected by the mail server") -> ComposeError.SendFailed(SendReason.Refused)
        starts("Secure connection to the mail server failed") -> ComposeError.SendFailed(SendReason.Tls)
        starts("Forwarded message not found", "Attachment not found in message") -> ComposeError.SendFailed(SendReason.FilesGone)
        // An SMTP reply ("550 5.7.1 …"): the mail server's own words, whatever their language.
        isSmtpReply(text) -> ComposeError.SendFailed(said = text)
        else -> ComposeError.SendFailed()
    }
}

internal fun isSmtpReply(text: String) = SMTP_REPLY.containsMatchIn(text)

private val SMTP_REPLY = Regex("^[45]\\d\\d[ -]")
