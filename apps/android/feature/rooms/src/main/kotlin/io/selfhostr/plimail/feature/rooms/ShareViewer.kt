package io.selfhostr.plimail.feature.rooms

import android.app.Activity
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.view.WindowManager
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.clickable
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.Symbols

/** Bounds of the pinch zoom of a shared screen. */
internal const val MAX_ZOOM = 5f

/** The new zoom after a pinch of [gesture], kept between 1 and [MAX_ZOOM]. */
internal fun nextZoom(zoom: Float, gesture: Float): Float = (zoom * gesture).coerceIn(1f, MAX_ZOOM)

/**
 * How far a zoomed picture may be moved: half of what the zoom adds on each side, so an edge never leaves its border.
 * [size] is the view's size on one axis.
 */
internal fun panLimit(size: Float, zoom: Float): Float = size * (zoom - 1f) / 2f

@Composable
internal fun ShareViewerRoute(shareId: String, onBack: () -> Unit, viewModel: CallViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    CompositionLocalProvider(LocalCallConnection provides state.connection) { ShareViewerOf(shareId, state, viewModel, onBack) }
}

@Composable
private fun ShareViewerOf(shareId: String, state: CallState, viewModel: CallViewModel, onBack: () -> Unit) {
    if (shareId.startsWith(CAMERA_ID_PREFIX)) {
        // A camera, full screen: it closes by itself when that camera goes off (the viewer sees no picture to show).
        val person = state.people.firstOrNull { it.identity == shareId.removePrefix(CAMERA_ID_PREFIX) && it.camera }
        val camera = person?.let { RoomShare(it.identity, it.identity, it.name, it.local) }
        androidx.compose.runtime.LaunchedEffect(camera == null) { if (camera == null) onBack() }
        ShareViewer(camera, viewModel.manager.cameraFullViews, onBack, camera = true, sound = person?.soundBadge() ?: SoundBadge.None)
    } else {
        val share = state.shares.firstOrNull { it.id == shareId }
        ShareViewer(share, viewModel.manager.shareViews, onBack)
    }
}

/**
 * One shared screen, big: the video fills the screen, a pinch zooms it, a double tap puts it back, the buttons turn the
 * phone to landscape and hide the system bars. When the share ends the viewer closes.
 */
@Composable
internal fun ShareViewer(share: RoomShare?, views: ShareViews, onBack: () -> Unit, camera: Boolean = false, sound: SoundBadge = SoundBadge.None) {
    val context = LocalContext.current
    val view = LocalView.current
    var zoom by remember { mutableFloatStateOf(1f) }
    var pan by remember { mutableStateOf(Offset.Zero) }
    var fullscreen by remember { mutableStateOf(false) }
    var landscape by remember { mutableStateOf(false) }
    var size by remember { mutableStateOf(Offset.Zero) }
    val isLandscape = LocalConfiguration.current.orientation == Configuration.ORIENTATION_LANDSCAPE

    // The system bars and the orientation are the viewer's only while it is on screen.
    DisposableEffect(fullscreen, landscape) {
        val activity = context as? Activity
        val window = activity?.window
        val controller = window?.let { WindowCompat.getInsetsController(it, view) }
        if (controller != null) {
            if (fullscreen) {
                controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                controller.hide(WindowInsetsCompat.Type.systemBars())
            } else {
                controller.show(WindowInsetsCompat.Type.systemBars())
            }
        }
        activity?.requestedOrientation = if (landscape) ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE else ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        onDispose {
            controller?.show(WindowInsetsCompat.Type.systemBars())
            activity?.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        }
    }

    // A screen or a camera is watched, not touched: the system timeout must not blank it. The window's own flag, not the
    // view's property: the call screen under the viewer clears that one when it leaves the composition.
    DisposableEffect(share != null) {
        val window = (context as? Activity)?.window
        if (share != null) window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        onDispose { if (share != null) window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }
    }

    Box(Modifier.fillMaxSize().background(Color.Black).testTag("shareViewer")) {
        if (share == null) {
            Text(
                stringResource(R.string.rooms_share_gone),
                color = Color.White,
                style = TextStyle(fontSize = 16.sp),
                modifier = Modifier.align(Alignment.Center).testTag("shareGone"),
            )
        } else {
            Box(
                Modifier.fillMaxSize().clipToBounds()
                    .pointerInput(Unit) {
                        detectTransformGestures { _, panChange, gesture, _ ->
                            val next = nextZoom(zoom, gesture)
                            zoom = next
                            val limitX = panLimit(size.x, next)
                            val limitY = panLimit(size.y, next)
                            pan = if (next <= 1f) Offset.Zero else Offset((pan.x + panChange.x).coerceIn(-limitX, limitX), (pan.y + panChange.y).coerceIn(-limitY, limitY))
                        }
                    }
                    .pointerInput(Unit) { detectTapGestures(onDoubleTap = { zoom = 1f; pan = Offset.Zero }) }
                    .onSizeChanged { size = Offset(it.width.toFloat(), it.height.toFloat()) }
                    .graphicsLayer { scaleX = zoom; scaleY = zoom; translationX = pan.x; translationY = pan.y },
            ) {
                ShareVideo(share.id, views, Modifier.fillMaxSize())
            }
            Row(
                Modifier.align(Alignment.BottomCenter).padding(12.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.55f)).padding(horizontal = 14.dp, vertical = 6.dp).testTag("viewerLabel"),
                horizontalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    when {
                        camera -> if (share.local) stringResource(R.string.rooms_your_camera) else stringResource(R.string.rooms_camera_of, share.name)
                        share.local -> stringResource(R.string.rooms_your_share)
                        else -> stringResource(R.string.rooms_share_of, share.name)
                    },
                    color = Color.White,
                    style = TextStyle(fontSize = 14.sp),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                when (sound) {
                    SoundBadge.Deafened -> Icon(RoomIcons.HeadsetOff, contentDescription = stringResource(R.string.rooms_deafened), tint = Color.White, modifier = Modifier.size(16.dp).testTag("viewerDeafened"))
                    SoundBadge.Muted -> Icon(RoomIcons.MicOff, contentDescription = stringResource(R.string.rooms_muted), tint = Color.White, modifier = Modifier.size(16.dp))
                    SoundBadge.None -> Unit
                }
            }
        }
        Row(Modifier.align(Alignment.TopEnd).statusBarsPadding().padding(8.dp)) {
            ViewerButton(Symbols.Close, stringResource(R.string.rooms_close), "viewerClose", onBack)
        }
        Row(Modifier.align(Alignment.TopStart).statusBarsPadding().padding(8.dp)) {
            ViewerButton(
                if (fullscreen) RoomIcons.FullscreenExit else RoomIcons.Fullscreen,
                stringResource(if (fullscreen) R.string.rooms_exit_fullscreen else R.string.rooms_fullscreen),
                "viewerFullscreen",
            ) { fullscreen = !fullscreen }
            ViewerButton(RoomIcons.ScreenRotation, stringResource(R.string.rooms_rotate), "viewerRotate") { landscape = !isLandscape }
        }
    }
}

@Composable
private fun ViewerButton(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, tag: String, onClick: () -> Unit) {
    Box(
        Modifier.padding(horizontal = 4.dp).size(48.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.55f))
            .clickable(role = Role.Button, onClickLabel = label, onClick = onClick).semantics { contentDescription = label }.testTag(tag),
        contentAlignment = Alignment.Center,
    ) { Icon(icon, contentDescription = null, tint = Color.White, modifier = Modifier.size(22.dp)) }
}
