package io.selfhostr.plimail

import android.content.Context
import android.content.Intent
import io.selfhostr.plimail.core.ui.OwnEntry
import io.selfhostr.plimail.feature.compose.MailtoLink

/**
 * The only thing [MailtoEntryActivity] passes to [MainActivity]: an explicit intent with its own action and the
 * parsed link as plain extras. Nothing of the outside app's intent (other extras, clip data, flags) is forwarded.
 */
internal object MailtoHandOff {
    const val ACTION = "io.selfhostr.plimail.action.OPEN_MAILTO"
    private const val TO = "mailto_to"
    private const val CC = "mailto_cc"
    private const val BCC = "mailto_bcc"
    private const val SUBJECT = "mailto_subject"
    private const val BODY = "mailto_body"

    /**
     * The link an outside app's intent asks for (its data and the SENDTO extras), or null when it is not a mailto link, or
     * holds an extra of a class this app does not have (reading it throws).
     */
    fun parse(intent: Intent): MailtoLink? = try {
        if (intent.action != Intent.ACTION_SENDTO && intent.action != Intent.ACTION_VIEW) null else MailtoLink.of(
            data = intent.dataString,
            email = intent.getStringArrayExtra(Intent.EXTRA_EMAIL)?.toList().orEmpty(),
            cc = intent.getStringArrayExtra(Intent.EXTRA_CC)?.toList().orEmpty(),
            bcc = intent.getStringArrayExtra(Intent.EXTRA_BCC)?.toList().orEmpty(),
            subject = intent.getStringExtra(Intent.EXTRA_SUBJECT),
            text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT),
        )
    } catch (_: RuntimeException) {
        null
    }

    /** By the app's own entry, as the notifications and widgets: a running MainActivity gets onNewIntent. */
    fun intentFor(context: Context, link: MailtoLink): Intent = OwnEntry.intent(context).setAction(ACTION)
        .putExtra(TO, link.to.toTypedArray())
        .putExtra(CC, link.cc.toTypedArray())
        .putExtra(BCC, link.bcc.toTypedArray())
        .putExtra(SUBJECT, link.subject)
        .putExtra(BODY, link.body)

    /** The link of a hand-off, or null for any other intent (not replayed from the recents list either). */
    fun read(intent: Intent?): MailtoLink? {
        if (intent?.action != ACTION) return null
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return null
        return MailtoLink(
            to = intent.getStringArrayExtra(TO)?.toList().orEmpty(),
            cc = intent.getStringArrayExtra(CC)?.toList().orEmpty(),
            bcc = intent.getStringArrayExtra(BCC)?.toList().orEmpty(),
            subject = intent.getStringExtra(SUBJECT).orEmpty(),
            body = intent.getStringExtra(BODY).orEmpty(),
        )
    }
}
