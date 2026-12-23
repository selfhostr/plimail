package io.selfhostr.plimail.feature.settings

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.PersistableBundle
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject

/** Tells our clip from what the person copied since. */
private const val LABEL = "Plimail sign-in code"

/** The system does not show this clip in its preview (Android 13 and later). */
internal fun secretClip(text: String): ClipData = ClipData.newPlainText(LABEL, text).apply {
    // ClipDescription.EXTRA_IS_SENSITIVE, by its value: the constant itself is of API 33.
    description.extras = PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
}

/** The sign-in code does not outlive its use in the clipboard. */
class SignInClipboard @Inject constructor(@ApplicationContext private val context: Context) {
    /**
     * Empties the clipboard when it still holds the code, known by its label: the content is not read (the system tells
     * the person when it is). Without the focus the system hides the label, and nothing happens.
     */
    fun forgetCode() {
        val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return
        if (clipboard.primaryClipDescription?.label?.toString() != LABEL) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) clipboard.clearPrimaryClip() else clipboard.setPrimaryClip(ClipData.newPlainText("", ""))
    }
}
