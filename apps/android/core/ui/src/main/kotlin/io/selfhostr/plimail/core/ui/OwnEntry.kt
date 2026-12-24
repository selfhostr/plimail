package io.selfhostr.plimail.core.ui

import android.content.Context
import android.content.Intent

/**
 * The way into the app for its own notifications, widgets, shortcuts and hand-offs: an alias of `MainActivity` that is not
 * exported (the app's manifest), so the system lets nobody else start it. `MainActivity` itself is open to every app (the
 * launcher starts it) and reads nothing of an intent that came by that door: what to open is only taken from this one.
 */
object OwnEntry {
    /** As in the app's manifest. */
    const val NAME = "io.selfhostr.plimail.OwnEntry"

    /** Opens the running app, or starts it as its icon does. The caller adds what to open. */
    fun intent(context: Context): Intent = Intent(Intent.ACTION_MAIN)
        .addCategory(Intent.CATEGORY_LAUNCHER)
        .setClassName(context.packageName, NAME)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)

    /** The system writes the component it started into the intent: another app cannot make this name up. */
    fun isOwn(intent: Intent?): Boolean = intent?.component?.className == NAME

    /**
     * What the app may read of [intent]: all of it from its own entry, nothing from any other. To be put in the place of
     * the activity's intent before anything reads it: Navigation opens the screens an intent's extras name by itself, and
     * the view models get those extras too.
     */
    fun kept(intent: Intent?): Intent =
        if (intent != null && isOwn(intent)) intent else Intent(Intent.ACTION_MAIN).setComponent(intent?.component)
}
