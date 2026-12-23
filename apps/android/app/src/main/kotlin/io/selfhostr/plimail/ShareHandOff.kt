package io.selfhostr.plimail

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import io.selfhostr.plimail.core.ui.share.ShareStore

/** The only thing [ShareEntryActivity] passes to [MainActivity]: the id of the copy, never the outside app's intent. */
internal object ShareHandOff {
    const val ACTION = "io.selfhostr.plimail.action.OPEN_SHARE"
    private const val ID = "share_id"

    fun intentFor(context: Context, id: String): Intent = Intent(ACTION)
        .setComponent(ComponentName(context, MainActivity::class.java))
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        .putExtra(ID, id)

    fun read(intent: Intent?): String? {
        if (intent?.action != ACTION) return null
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return null
        return intent.getStringExtra(ID)?.takeIf(ShareStore::validId)
    }
}

/** Whether the share screen can open now: nothing of the conversations shows before the sign-in and the unlock. */
internal fun canDeliverShare(signedIn: Boolean, locked: Boolean): Boolean = signedIn && !locked
