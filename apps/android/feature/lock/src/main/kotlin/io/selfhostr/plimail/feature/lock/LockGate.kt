package io.selfhostr.plimail.feature.lock

import androidx.activity.compose.BackHandler
import androidx.compose.runtime.Composable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder

/**
 * The app, or its lock instead of it. While [locked], [content] leaves the composition: its dialogs, bottom
 * sheets, menus and popups are windows of their own that a lock drawn over the content would leave above it,
 * readable and clickable (and taps on the PIN pad could land on them). Out of the composition, nothing of the
 * app is drawn, touched, focused or read by TalkBack; its saved state (the NavHost's back stack, the
 * `rememberSaveable` of each screen) is kept by a [rememberSaveableStateHolder] and comes back at the unlock.
 *
 * Retour, predictive back included, goes to [onLockedBack] (the app to the background), never past the lock:
 * the back handlers of the screens are not composed.
 */
@Composable
fun LockGate(
    locked: Boolean,
    onLockedBack: () -> Unit,
    lock: @Composable () -> Unit,
    content: @Composable () -> Unit,
) {
    val holder = rememberSaveableStateHolder()
    if (locked) {
        BackHandler(onBack = onLockedBack)
        lock()
    } else {
        holder.SaveableStateProvider(APP_KEY) { content() }
    }
}

private const val APP_KEY = "plimail.app"
