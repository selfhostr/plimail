package io.selfhostr.plimail.core.designsystem

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.findRootCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import kotlin.math.roundToInt

/**
 * Where the app's toast may sit (iOS `MainView`: above the bar while it is shown, never over it). The bars at the
 * bottom of the screens say how far their top is from the bottom of the window ([holdsToastAbove]); the toast sits
 * just above the highest. While a toast is on screen ([shown]) the floating button steps aside: the toast takes its
 * place, as on iOS, rather than stacking over it.
 */
@Stable
class ToastSpace {
    /** True while the app's toast is on screen. */
    var shown by mutableStateOf(false)

    private val floors = mutableStateMapOf<Any, Int>()

    /** The top of the highest bar at the bottom, in px from the bottom of the window; 0 when there is none. */
    val floor: Int get() = floors.values.maxOrNull() ?: 0

    fun report(key: Any, px: Int) {
        if (px <= 0) floors.remove(key) else if (floors[key] != px) floors[key] = px
    }

    fun forget(key: Any) {
        floors.remove(key)
    }
}

/** The app provides one over the NavHost and the toast; previews and tests get a fresh one. */
val LocalToastSpace = staticCompositionLocalOf { ToastSpace() }

/** A bar at the bottom of a screen: the app's toast shows above it, following it as it slides in and out. */
@Composable
fun Modifier.holdsToastAbove(): Modifier {
    val space = LocalToastSpace.current
    val key = remember { Any() }
    DisposableEffect(space, key) { onDispose { space.forget(key) } }
    return onGloballyPositioned { coordinates ->
        val bounds = coordinates.boundsInRoot()
        val root = coordinates.findRootCoordinates().size.height
        space.report(key, if (bounds.height <= 0f) 0 else (root - bounds.top).roundToInt())
    }
}
