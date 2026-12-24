package io.selfhostr.plimail

import android.content.Intent
import io.selfhostr.plimail.core.ui.OwnEntry

/**
 * Whether this MainActivity is a second one started by the launcher icon over an app that is already running.
 *
 * When the app was started cold by a notification, a widget, a share or a mailto link, the root intent of its task is
 * not the launcher's own, so a tap on the icon (MAIN + LAUNCHER) does not match the task and Android stacks a new
 * MainActivity on top of the running one. That one must close at once: the running instance (with its draft, its
 * screens) is below it and comes back. A launcher start that is the task's root is the normal first start. The app's own
 * notifications look like the icon ([OwnEntry]) but bring something to open: never closed.
 */
internal fun isRedundantLauncherStart(isTaskRoot: Boolean, intent: Intent?): Boolean =
    !isTaskRoot && !OwnEntry.isOwn(intent) && intent?.action == Intent.ACTION_MAIN && intent.hasCategory(Intent.CATEGORY_LAUNCHER)
