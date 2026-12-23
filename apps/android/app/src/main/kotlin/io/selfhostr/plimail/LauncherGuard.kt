package io.selfhostr.plimail

import android.content.Intent

/**
 * Whether this MainActivity is a second one started by the launcher icon over an app that is already running.
 *
 * When the app was started cold by a notification, a widget, a share or a mailto link, the root intent of its task is
 * not the launcher's own, so a tap on the icon (MAIN + LAUNCHER) does not match the task and Android stacks a new
 * MainActivity on top of the running one. That one must close at once: the running instance (with its draft, its
 * screens) is below it and comes back. A launcher start that is the task's root is the normal first start.
 */
internal fun isRedundantLauncherStart(isTaskRoot: Boolean, intent: Intent?): Boolean =
    !isTaskRoot && intent?.action == Intent.ACTION_MAIN && intent.hasCategory(Intent.CATEGORY_LAUNCHER)
