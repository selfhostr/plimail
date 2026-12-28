package io.selfhostr.plimail

import android.app.Activity
import android.os.Bundle

/**
 * Where a `mailto:` link from any app lands: no screen, no history, its own empty task. It parses the link and hands
 * only the parsed link to [MainActivity] ([MailtoHandOff]), then finishes. A link that is not a mailto link is dropped.
 */
class MailtoEntryActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Not on a recreation: the link was handed over the first time.
        if (savedInstanceState == null) {
            MailtoHandOff.parse(intent)?.let { startActivity(MailtoHandOff.intentFor(this, it)) }
        }
        finish()
    }
}
