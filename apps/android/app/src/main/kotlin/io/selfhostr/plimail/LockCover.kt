package io.selfhostr.plimail

import android.view.View

/**
 * Hides [content] from the return of a locked app until its lock screen is composed: the window still holds the mail it
 * showed when the user left, and would draw it for a frame.
 */
internal class LockCover(private val content: View) {
    private var lockShown = false

    fun resumed(locked: Boolean) {
        content.alpha = if (locked && !lockShown) 0f else 1f
    }

    fun lockShown(shown: Boolean) {
        lockShown = shown
        if (shown) content.alpha = 1f
    }

    /** Opened before the lock was even drawn. */
    fun unlocked() {
        content.alpha = 1f
    }
}
