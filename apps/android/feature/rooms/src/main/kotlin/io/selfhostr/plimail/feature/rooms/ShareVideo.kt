package io.selfhostr.plimail.feature.rooms

import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView

/** The live video of one shared screen, from the engine's view; it lets go of the track when it leaves the screen. */
@Composable
internal fun ShareVideo(shareId: String, views: ShareViews, modifier: Modifier = Modifier) {
    val holder = remember(shareId) { arrayOfNulls<ShareView>(1) }
    DisposableEffect(shareId) {
        onDispose {
            holder[0]?.release?.invoke()
            holder[0] = null
        }
    }
    AndroidView(
        modifier = modifier,
        factory = { context ->
            FrameLayout(context).also { frame ->
                // A factory that runs again lets go of what the first run held: never two renderers for one place.
                holder[0]?.release?.invoke()
                val share = views.create(context, shareId)
                holder[0] = share
                if (share != null) {
                    frame.addView(share.view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
                }
            }
        },
    )
}
