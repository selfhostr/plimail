package io.selfhostr.plimail

import android.content.ComponentName
import android.content.Context
import android.content.Intent

/**
 * How [ShareEntryActivity] opens the app once its copy is made: nothing of the outside app's intent goes with it, not
 * even an id. The app finds the copy in the ShareStore.
 */
internal fun shareHandOff(context: Context): Intent = Intent("io.selfhostr.plimail.action.OPEN_SHARE")
    .setComponent(ComponentName(context, MainActivity::class.java))
    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)

/** Whether the share screen can open now: nothing of the conversations shows before the sign-in and the unlock. */
internal fun canDeliverShare(signedIn: Boolean, locked: Boolean): Boolean = signedIn && !locked
