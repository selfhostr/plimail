package io.selfhostr.plimail.feature.agenda

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import java.time.LocalDate

/** Closing the fingers to this scale steps out (towards the year), opening them to [PinchIn] steps in. */
internal const val PinchOut = 0.8f
internal const val PinchIn = 1.25f

/**
 * A two-finger pinch over the agenda, as on the iOS app (AgendaPinch): [onScale] while the fingers move (the
 * content follows them a little), [onStep] once a gesture when the scale passes a threshold, then [onEnd]. The
 * events are read before the content's own scrolls and taps, and taken from them once a second finger is down,
 * so the fingers of a pinch never scroll, open a day or start an event.
 */
internal fun Modifier.agendaPinch(
    enabled: Boolean,
    onScale: (scale: Float, centroid: Offset) -> Unit,
    onStep: (out: Boolean, centroid: Offset) -> Unit,
    onEnd: (stepped: Boolean) -> Unit,
): Modifier = if (!enabled) {
    this
} else {
    composed {
        val scale by rememberUpdatedState(onScale)
        val step by rememberUpdatedState(onStep)
        val end by rememberUpdatedState(onEnd)
        pointerInput(Unit) {
            awaitEachGesture {
                awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                var zoom = 1f
                var pinching = false
                var stepped = false
                do {
                    val event = awaitPointerEvent(PointerEventPass.Initial)
                    val down = event.changes.count { it.pressed }
                    if (down >= 2) {
                        pinching = true
                        zoom *= event.calculateZoom()
                        val centroid = event.calculateCentroid(useCurrent = true)
                        if (!stepped) {
                            when {
                                zoom < PinchOut -> {
                                    stepped = true
                                    step(true, centroid)
                                }
                                zoom > PinchIn -> {
                                    stepped = true
                                    step(false, centroid)
                                }
                                else -> scale(zoom, centroid)
                            }
                        }
                    }
                    // The finger left after the other lifted is still the pinch's.
                    if (pinching) event.changes.forEach { it.consume() }
                } while (event.changes.any { it.pressed })
                if (pinching) end(stepped)
            }
        }
    }
}

/** Where the weeks of the month view and the months of the year view are, in the content: what a pinch lands on. */
internal class ZoomTargets {
    var root: LayoutCoordinates? = null
    val weeks = mutableMapOf<LocalDate, Rect>()
    val months = mutableMapOf<LocalDate, Rect>()

    /** Left edge and width of the 3-day grid's first column, for the day under the fingers. */
    var gridLeft = 0f
    var columnWidth = 0f

    fun bounds(of: LayoutCoordinates): Rect? {
        val r = root ?: return null
        return if (r.isAttached && of.isAttached) r.localBoundingBoxOf(of, clipBounds = false) else null
    }

    /** The day of the month view under [point]. */
    fun monthDay(point: Offset): LocalDate? = weeks.entries.firstOrNull { it.value.contains(point) }?.let { (monday, frame) ->
        if (frame.width <= 0f) return null
        monday.plusDays(((point.x - frame.left) / (frame.width / 7)).toInt().coerceIn(0, 6).toLong())
    }

    /** The month of the year view under [point]. */
    fun month(point: Offset): LocalDate? = months.entries.firstOrNull { it.value.contains(point) }?.key

    /** The column of the 3-day grid under [point]; the hours on the left count as the first column. */
    fun gridDay(point: Offset, first: LocalDate): LocalDate? {
        if (columnWidth <= 0f) return null
        return first.plusDays(((point.x - gridLeft) / columnWidth).toInt().coerceIn(0, 2).toLong())
    }

    /** The centre of [day]'s cell in the month view. */
    fun center(day: LocalDate): Offset? = weeks[day.weekStart()]?.let { frame ->
        val column = day.dayOfWeek.value - 1
        Offset(frame.left + (column + 0.5f) * frame.width / 7, frame.center.y)
    }
}

/** Keeps [key]'s frame in [map] while it is on screen. */
@Composable
internal fun Modifier.zoomTarget(targets: ZoomTargets, map: MutableMap<LocalDate, Rect>, key: LocalDate): Modifier {
    DisposableEffect(key) { onDispose { map.remove(key) } }
    return onGloballyPositioned { c -> targets.bounds(c)?.let { map[key] = it } }
}
