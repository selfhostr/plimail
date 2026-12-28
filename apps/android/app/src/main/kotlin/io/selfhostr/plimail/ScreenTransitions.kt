package io.selfhostr.plimail

import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut

/**
 * The NavHost's transitions: a short fade of the top screen only, as on iOS. The default of Navigation
 * fades both screens at once for 700 ms, so halfway through each is half transparent and a quarter of what
 * lies under them shows through: a grey veil in dark (a white flash when the window behind is light).
 *
 * Here the screen underneath stays opaque the whole time: a new screen fades in over the old one, which is
 * kept until the fade ends; on back the popped screen (drawn on top by the NavHost) fades out over the one
 * it returns to, shown at once. Nothing behind the two screens is ever seen.
 */
internal object ScreenTransitions {
    const val DURATION_MS = 220

    private fun <T> spec() = tween<T>(DURATION_MS, easing = FastOutSlowInEasing)

    val enter: EnterTransition = fadeIn(spec())
    /** Opaque until the new screen is, then gone: kept for the whole fade without being seen through. */
    val exit: ExitTransition = fadeOut(snap(delayMillis = DURATION_MS))
    val popEnter: EnterTransition = EnterTransition.None
    val popExit: ExitTransition = fadeOut(spec())
}
