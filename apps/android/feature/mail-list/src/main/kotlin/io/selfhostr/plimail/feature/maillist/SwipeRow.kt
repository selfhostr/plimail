package io.selfhostr.plimail.feature.maillist

import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import io.selfhostr.plimail.core.designsystem.PlimailIcons
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Space
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.roundToInt

/** Past this share of the width, a swipe acts: right toggles read, left archives. */
internal const val SWIPE_ACT = 0.25f

/** Past this share to the left, the swipe goes to the trash instead of the archive. */
internal const val SWIPE_FULL = 0.6f

/** What a swipe released at [fraction] of the width does (positive to the right). */
internal enum class SwipeOutcome { None, ToggleRead, Archive, Trash }

internal fun swipeOutcome(fraction: Float): SwipeOutcome = when {
    fraction >= SWIPE_ACT -> SwipeOutcome.ToggleRead
    fraction <= -SWIPE_FULL -> SwipeOutcome.Trash
    fraction <= -SWIPE_ACT -> SwipeOutcome.Archive
    else -> SwipeOutcome.None
}

/**
 * A row that follows the finger (docs/design/mobile/README.md): to the right, read or unread; to the left,
 * archive, and far to the left, trash. Behind the row, the colour and icon of what letting go will do.
 * The same actions are offered to accessibility services.
 */
@Composable
internal fun SwipeRow(
    unread: Boolean,
    enabled: Boolean,
    onToggleRead: () -> Unit,
    onArchive: () -> Unit,
    onTrash: () -> Unit,
    content: @Composable () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val offset = remember { Animatable(0f) }
    var width by remember { mutableFloatStateOf(1f) }
    val a11y = swipeActions(unread, onToggleRead, onArchive, onTrash)
    // The gesture detector lives across recompositions: it calls the latest callbacks.
    val toggleRead by rememberUpdatedState(onToggleRead)
    val archive by rememberUpdatedState(onArchive)
    val trash by rememberUpdatedState(onTrash)

    suspend fun settle() {
        when (swipeOutcome(offset.value / width)) {
            SwipeOutcome.ToggleRead -> {
                toggleRead()
                offset.animateTo(0f)
            }
            SwipeOutcome.Archive, SwipeOutcome.Trash -> {
                val toTrash = swipeOutcome(offset.value / width) == SwipeOutcome.Trash
                offset.animateTo(-width)
                if (toTrash) trash() else archive()
                // The row leaves the list; if it stays (the action was refused), it slides back.
                delay(400)
                offset.snapTo(0f)
            }
            SwipeOutcome.None -> offset.animateTo(0f)
        }
    }

    Box(
        Modifier.fillMaxWidth()
            .onSizeChanged { width = it.width.toFloat().coerceAtLeast(1f) }
            .swipeSemantics(a11y, enabled)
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
                            scope.launch { offset.snapTo((offset.value + amount).coerceIn(-width, width)) }
                        }
                    }
                },
            ),
    ) {
        if (offset.value != 0f) SwipeBackground(offset.value / width, unread, Modifier.matchParentSize())
        Box(Modifier.offset { IntOffset(offset.value.roundToInt(), 0) }) { content() }
    }
}

@Composable
private fun SwipeBackground(fraction: Float, unread: Boolean, modifier: Modifier) {
    val colors = PlimailTheme.colors
    val right = fraction > 0
    val outcome = swipeOutcome(fraction)
    val color = when {
        right -> colors.info
        outcome == SwipeOutcome.Trash -> colors.warning
        else -> colors.signal
    }
    val icon = when {
        right -> if (unread) PlimailIcons.MarkRead else PlimailIcons.Mail
        abs(fraction) >= SWIPE_FULL -> PlimailIcons.Trash
        else -> PlimailIcons.Archive
    }
    // Faint until the swipe would act, so letting go early visibly does nothing.
    val alpha = if (outcome == SwipeOutcome.None) 0.45f else 1f
    Box(modifier.background(color.copy(alpha = alpha))) {
        Icon(
            icon,
            contentDescription = null,
            tint = colors.canvas,
            modifier = Modifier.align(if (right) Alignment.CenterStart else Alignment.CenterEnd)
                .padding(horizontal = Space.s12).size(24.dp),
        )
    }
}
