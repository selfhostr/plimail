package io.selfhostr.plimail.feature.compose

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class SendRefusalTest {
    @Test
    fun `the server's own sentences are said in French, or not at all`() {
        // packages/smtp/src/errors.ts, WORDING.
        val said = mapOf(
            "Could not connect to the mail server. Check your SMTP settings." to SendReason.Connect,
            "Authentication failed. Check your email account credentials." to SendReason.SignIn,
            "The mail server has too many open connections from your network right now. Please try again in a minute." to SendReason.Busy,
            "The mail server is rate limiting sends. Please try again shortly." to SendReason.Busy,
            "Message was rejected by the mail server." to SendReason.Refused,
            "Secure connection to the mail server failed. Check your TLS settings." to SendReason.Tls,
            "Failed to send message. Please try again." to null,
            "Internal server error" to null,
            "" to null,
            null to null,
        )
        for ((text, reason) in said) assertEquals(ComposeError.SendFailed(reason), sendFailure(text, null), "$text")
        assertEquals(ComposeError.SendFailed(SendReason.MicrosoftOff), sendFailure("Microsoft has turned off sending", "smtp_auth_disabled"))
        assertEquals(ComposeError.SendUnknown, sendFailure("This message may already have been sent.", "check_sent"))
        assertEquals(ComposeError.SmtpDisabled, sendFailure("Sending mail is turned off", "smtp_disabled"))
    }

    @Test
    fun `the mail server's own reason is kept as it is`() =
        assertEquals(ComposeError.SendFailed(said = "550 5.7.1 Relay denied"), sendFailure("550 5.7.1 Relay denied", null))
}
