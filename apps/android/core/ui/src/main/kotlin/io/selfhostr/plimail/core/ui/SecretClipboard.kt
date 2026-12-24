package io.selfhostr.plimail.core.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.PersistableBundle
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject

/** Tells our clip from what the person copied since. */
private const val SECRET = "Plimail secret"

/** The label of the recovery codes: a secret too, but [SecretClipboard.forget] leaves them to the person. */
const val RECOVERY_CODES = "Plimail recovery codes"

/** The system does not show this clip in its preview (Android 13 and later). */
fun secretClip(text: String, label: String = SECRET): ClipData = ClipData.newPlainText(label, text).apply {
    // ClipDescription.EXTRA_IS_SENSITIVE, by its value: the constant itself is of API 33.
    description.extras = PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
}

/** A copied sign-in code or authenticator secret does not outlive its use in the clipboard. */
class SecretClipboard @Inject constructor(@ApplicationContext private val context: Context) {
    /**
     * Empties the clipboard when it still holds the secret, known by its label: the content is not read (the system tells
     * the person when it is). Without the focus the system hides the label, and nothing happens.
     */
    fun forget() {
        val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return
        if (clipboard.primaryClipDescription?.label?.toString() != SECRET) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) clipboard.clearPrimaryClip() else clipboard.setPrimaryClip(ClipData.newPlainText("", ""))
    }
}
