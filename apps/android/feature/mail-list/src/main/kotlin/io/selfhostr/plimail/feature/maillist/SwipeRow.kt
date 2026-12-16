package io.selfhostr.plimail.feature.maillist

import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.roundToInt

/** Past this share of the row's width, letting go runs the outermost button (iOS full swipe). */
internal const val SWIPE_FULL = 0.6f

/** The width of one swipe button, as iOS draws them. */
internal val SwipeButtonWidth = 74.dp

/** A button under the row, revealed by a swipe (iOS `swipeActions`). */
internal class SwipeAction(val icon: ImageVector, val label: String, val color: Color, val onClick: () -> Unit)

/** Where a row let go at [offset] (positive to the right) comes to rest. */
internal enum class SwipeSettle { Close, OpenLeading, OpenTrailing, FullLeading, FullTrailing }

internal fun swipeSettle(offset: Float, width: Float, leadingOpen: Float, trailingOpen: Float): SwipeSettle = when {
    leadingOpen > 0 && offset >= width * SWIPE_FULL -> SwipeSettle.FullLeading
    trailingOpen > 0 && offset <= -width * SWIPE_FULL -> SwipeSettle.FullTrailing
    leadingOpen > 0 && offset >= leadingOpen / 2 -> SwipeSettle.OpenLeading
    trailingOpen > 0 && offset <= -trailingOpen / 2 -> SwipeSettle.OpenTrailing
    else -> SwipeSettle.Close
}

/**
 * A row with the iOS swipe actions: to the right, [leading] (read or unread); to the left, [trailing], the first one
 * outermost (Corbeille, then Archiver, then Indésirable). A short swipe leaves the buttons open, a tap on one runs
 * it; a long swipe runs the outermost at once. A tap on an open row closes it. The same actions are offered to
 * accessibility services ([accessibility]).
 */
@Composable
internal fun SwipeRow(
    enabled: Boolean,
    leading: SwipeAction?,
    trailing: List<SwipeAction>,
    accessibility: List<CustomAccessibilityAction>,
    content: @Composable () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val offset = remember { Animatable(0f) }
    var width by remember { mutableFloatStateOf(1f) }
    val button = with(LocalDensity.current) { SwipeButtonWidth.toPx() }
    val start by rememberUpdatedState(leading)
    val end by rememberUpdatedState(trailing)
    suspend fun settle() {
        when (swipeSettle(offset.value, width, if (start != null) button else 0f, button * end.size)) {
            SwipeSettle.Close -> offset.animateTo(0f)
            SwipeSettle.OpenLeading -> offset.animateTo(button)
            SwipeSettle.OpenTrailing -> offset.animateTo(-button * end.size)
            SwipeSettle.FullLeading -> {
                start?.onClick?.invoke()
                offset.animateTo(0f)
            }
            SwipeSettle.FullTrailing -> {
                offset.animateTo(-width)
                end.firstOrNull()?.onClick?.invoke()
                // The row leaves the list; if it stays (the action was refused), it slides back.
                delay(400)
                offset.snapTo(0f)
            }
        }
    }

    fun run(action: SwipeAction) {
        scope.launch { offset.animateTo(0f) }
        action.onClick()
    }

    Box(
        Modifier.fillMaxWidth()
            .onSizeChanged { width = it.width.toFloat().coerceAtLeast(1f) }
            .then(if (enabled) Modifier.semantics { customActions = accessibility } else Modifier)
            .then(
                if (!enabled) {
                    Modifier
                } else {
                    Modifier.pointerInput(Unit) {
                        detectHorizontalDragGestures(
                            onDragEnd = { scope.launch { settle() } },
                            onDragCancel = { scope.launch { offset.animateTo(0f) } },
                        ) { change, amount ->
                            change.consume()
                            val min = if (end.isEmpty()) 0f else -width
                            val max = if (start == null) 0f else width
                            scope.launch { offset.snapTo((offset.value + amount).coerceIn(min, max)) }
                        }
                    }
                },
            ),
    ) {
        val value = offset.value
        if (value > 0 && leading != null) {
            Row(Modifier.matchParentSize()) {
                SwipeButton(leading, Modifier.width(with(LocalDensity.current) { value.toDp() }).fillMaxHeight()) { run(leading) }
            }
        } else if (value < 0 && trailing.isNotEmpty()) {
            Row(Modifier.matchParentSize(), horizontalArrangement = Arrangement.End) {
                val shown = with(LocalDensity.current) { abs(value).toDp() }
                // Past the full swipe, the outermost button takes the whole width, as on iOS.
                val full = abs(value) >= width * SWIPE_FULL
                Row(Modifier.width(shown).fillMaxHeight()) {
                    if (full) {
                        SwipeButton(trailing.first(), Modifier.weight(1f).fillMaxHeight()) { run(trailing.first()) }
                    } else {
                        trailing.reversed().forEach { action ->
                            SwipeButton(action, Modifier.weight(1f).fillMaxHeight()) { run(action) }
                        }
                    }
                }
            }
        }
        Box(Modifier.offset { IntOffset(value.roundToInt(), 0) }) {
            content()
            if (value != 0f) {
                // An open row: a tap anywhere on it closes it instead of opening the mail.
                Box(Modifier.matchParentSize().clickable(onClickLabel = null) { scope.launch { offset.animateTo(0f) } })
            }
        }
    }
}

@Composable
private fun SwipeButton(action: SwipeAction, modifier: Modifier, onClick: () -> Unit) {
    Box(modifier.background(action.color).clickable(onClick = onClick), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(horizontal = 4.dp)) {
            Icon(action.icon, contentDescription = null, tint = Color.White, modifier = Modifier.size(22.dp))
            Text(
                action.label,
                style = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.Medium, textAlign = TextAlign.Center),
                color = Color.White,
                maxLines = 2,
            )
        }
    }
}
