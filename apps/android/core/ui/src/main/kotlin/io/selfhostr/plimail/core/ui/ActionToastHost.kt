package io.selfhostr.plimail.core.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.withFrameNanos
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size as GeometrySize
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.LocalToastSpace
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Symbols
import android.os.Build
import android.view.accessibility.AccessibilityManager
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/** The text of a [ToastText], from the strings of the module that posted it. */
@Composable
fun ToastText.resolve(): String {
    val text = if (count > 1 && many != 0) stringResource(many, count) else stringResource(res)
    return subject?.let { stringResource(R.string.toast_about, it, text) } ?: text
}

/** Space between the toast and the bar under it (or the bottom of the screen): the floating button's own margin. */
private val ToastLift = 16.dp

/** How far down a swipe must go to send the toast away, and how far its fling must carry (iOS `ToastView`). */
private val SwipeAway = 36.dp
private val FlingAway = 90.dp

/**
 * The toast of [UndoCenter], over the whole app (iOS `MainView` and `ToastView`): what was done, « Annuler » while
 * it can be taken back. It sits above the bottom bar while the bar is shown ([LocalToastSpace]), at the bottom of
 * the screen when the bar has slid away, and takes the floating button's place rather than stacking over it.
 * A swipe down sends it away at once (a held action then goes to the server now); it closes itself at the end of
 * its time. Give it the whole screen: it finds its own place at the bottom.
 */
@Composable
fun ActionToastHost(center: UndoCenter, modifier: Modifier = Modifier) {
    val toast by center.toast.collectAsStateWithLifecycle()
    val context = LocalContext.current
    DisposableEffect(center, context) {
        val manager = context.getSystemService(AccessibilityManager::class.java)
        center.timeout = { base, undoable ->
            if (manager == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
                base
            } else {
                val flags = AccessibilityManager.FLAG_CONTENT_TEXT or (if (undoable) AccessibilityManager.FLAG_CONTENT_CONTROLS else 0)
                manager.getRecommendedTimeoutMillis(base.coerceAtMost(Int.MAX_VALUE.toLong()).toInt(), flags).toLong()
            }
        }
        onDispose { center.timeout = { base, _ -> base } }
    }
    val space = LocalToastSpace.current
    val visible = toast != null
    LaunchedEffect(space, visible) { space.shown = visible }
    val density = LocalDensity.current
    val insets = WindowInsets.navigationBars.union(WindowInsets.ime).getBottom(density)
    val bottom = with(density) { maxOf(space.floor, insets).toDp() } + ToastLift
    Box(modifier.fillMaxSize().padding(bottom = bottom), contentAlignment = Alignment.BottomCenter) {
        AnimatedVisibility(
            visible = visible,
            enter = fadeIn(tween(300, easing = FastOutSlowInEasing)) +
                slideInVertically(tween(300, easing = FastOutSlowInEasing)) { with(density) { 24.dp.roundToPx() } },
            exit = fadeOut(tween(300, easing = FastOutSlowInEasing)) +
                slideOutVertically(tween(300, easing = FastOutSlowInEasing)) { with(density) { 24.dp.roundToPx() } },
        ) {
            // The last toast stays drawn while it goes out.
            val shown = remember { Last<ActionToast>() }
            toast?.let { shown.value = it }
            shown.value?.let {
                ActionToastView(it, onUndo = { center.undo() }, onTimeout = { center.dismiss(it.id) }, onDismiss = { center.dismiss(it.id) })
            }
        }
    }
}

private class Last<T>(var value: T? = null)

/** One toast of [UndoCenter]: [onTimeout] at the end of its time, the ring of « Annuler » emptying meanwhile. */
@Composable
fun ActionToastView(
    toast: ActionToast,
    onUndo: () -> Unit,
    onTimeout: () -> Unit,
    modifier: Modifier = Modifier,
    onDismiss: () -> Unit = onTimeout,
) {
    var left by remember(toast.id) { mutableFloatStateOf(1f) }
    LaunchedEffect(toast.id) {
        // The time of the toast is real time, whatever the animator scale: only the ring is drawn by frames, and it
        // stays full when animations are off. « Annuler » lasts exactly as long as the toast.
        val ring = if (this.coroutineContext[MotionDurationScale]?.scaleFactor == 0f) null else launch {
            val start = withFrameNanos { it }
            while (true) withFrameNanos { now -> left = (1f - (now - start) / (toast.durationMs * 1_000_000f)).coerceIn(0f, 1f) }
        }
        delay(toast.durationMs)
        ring?.cancel()
        left = 0f
        onTimeout()
    }
    ToastCard(
        text = toast.text.resolve(),
        onDismiss = onDismiss,
        modifier = modifier,
        onUndo = if (toast.undoable) onUndo else null,
        remaining = { left },
        action = toast.action?.let { a -> stringResource(a.label) to { a.run(); onDismiss() } },
    )
}

/**
 * The look of every toast of the app (iOS `ToastView`): a 56 dp pill in the primary colour (dark on the light
 * theme, light on the dark one, so it reads apart from the list under it), the text on up to two lines and, with
 * [onUndo], « Annuler » behind a ring that empties over the time left ([remaining], 1 to 0). A swipe down runs
 * [onDismiss]; screen readers get it as the « Fermer » action.
 */
@Composable
fun ToastCard(
    text: String,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    onUndo: (() -> Unit)? = null,
    remaining: () -> Float = { 1f },
    action: Pair<String, () -> Unit>? = null,
) {
    val colors = PlimailTheme.colors
    val density = LocalDensity.current
    val scope = rememberCoroutineScope()
    val drag = remember { Animatable(0f) }
    val closeLabel = stringResource(R.string.toast_close)
    val shape = RoundedCornerShape(28.dp)
    Surface(
        shape = shape,
        color = colors.primary,
        shadowElevation = 8.dp,
        modifier = modifier
            .padding(horizontal = 12.dp)
            .fillMaxWidth()
            .offset { IntOffset(0, drag.value.roundToInt()) }
            .graphicsLayer { alpha = 1f - (drag.value / with(density) { 120.dp.toPx() }).coerceIn(0f, 0.6f) }
            .draggable(
                orientation = Orientation.Vertical,
                state = rememberDraggableState { delta -> scope.launch { drag.snapTo((drag.value + delta).coerceAtLeast(0f)) } },
                onDragStopped = { velocity ->
                    // Where the fling would carry it, as iOS's predicted end of the drag.
                    val predicted = drag.value + velocity * 0.2f
                    if (drag.value > with(density) { SwipeAway.toPx() } || predicted > with(density) { FlingAway.toPx() }) {
                        onDismiss()
                    } else {
                        drag.animateTo(0f, spring())
                    }
                },
            )
            .semantics {
                liveRegion = LiveRegionMode.Polite
                customActions = listOf(CustomAccessibilityAction(closeLabel) { onDismiss(); true })
            }
            .testTag("toast"),
    ) {
        Row(
            Modifier.heightIn(min = 56.dp).padding(start = 18.dp, end = if (onUndo != null || action != null) 6.dp else 18.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text,
                style = TextStyle(fontSize = 15.sp, lineHeight = 20.sp),
                color = colors.onPrimary,
                maxLines = 2,
                modifier = Modifier.weight(1f).padding(vertical = 8.dp).testTag("toastText"),
            )
            if (onUndo != null) {
                Spacer(Modifier.width(12.dp))
                UndoButton(onUndo, remaining)
            }
            if (action != null) {
                Spacer(Modifier.width(12.dp))
                Text(
                    action.first,
                    modifier = Modifier.heightIn(min = 46.dp).clip(RoundedCornerShape(23.dp)).clickable(role = Role.Button, onClick = action.second)
                        .padding(horizontal = 14.dp, vertical = 12.dp).testTag("toastAction"),
                    style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.onPrimary,
                )
            }
        }
    }
}

/** « Annuler » with its ring: the time left shows where the tap is. */
@Composable
private fun UndoButton(onUndo: () -> Unit, remaining: () -> Float) {
    val colors = PlimailTheme.colors
    val ink = colors.onPrimary
    Row(
        Modifier
            .heightIn(min = 46.dp)
            .clip(RoundedCornerShape(23.dp))
            .clickable(role = Role.Button, onClick = onUndo)
            .padding(start = 4.dp, end = 12.dp)
            .testTag("toastUndo"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(34.dp), contentAlignment = Alignment.Center) {
            Canvas(Modifier.size(34.dp)) {
                val stroke = 2.5.dp.toPx()
                val inset = stroke / 2
                val arc = GeometrySize(size.width - stroke, size.height - stroke)
                drawArc(ink.copy(alpha = 0.22f), 0f, 360f, false, Offset(inset, inset), arc, style = Stroke(stroke))
                drawArc(
                    ink, -90f, 360f * remaining().coerceIn(0f, 1f), false, Offset(inset, inset), arc,
                    style = Stroke(stroke, cap = StrokeCap.Round),
                )
            }
            Icon(Symbols.Undo, contentDescription = null, tint = ink, modifier = Modifier.size(18.dp))
        }
        Text(
            stringResource(R.string.toast_undo),
            style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
            color = ink,
            modifier = Modifier.padding(start = 7.dp),
        )
    }
}

