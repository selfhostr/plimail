package io.selfhostr.plimail.feature.widgets

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * What a widget cannot draw with its views: a card washed in its calendar's colour, or split along its diagonal in
 * the two colours of an event held by two calendars, and the bars of a week's column. Drawn in the calendars'
 * colours only, on a transparent ground, so that they suit the light and the dark home screen alike.
 */
internal object WidgetBitmaps {
    /** How much of the calendar's colour washes a card, as in the app's agenda (22 %) and on iOS. */
    const val WASH = 0.24f

    /** A colour for an event without a calendar colour. */
    private const val FALLBACK = 0xFF8E8E93.toInt()

    /** `#rrggbb` (or `#rgb`) to an opaque colour; [FALLBACK] when it is not one. */
    fun color(hex: String?): Int {
        val h = hex?.trim()?.removePrefix("#") ?: return FALLBACK
        val full = when (h.length) {
            3 -> h.map { "$it$it" }.joinToString("")
            6 -> h
            8 -> h.substring(0, 6)
            else -> return FALLBACK
        }
        return full.toLongOrNull(16)?.let { (0xFF000000 or it).toInt() } ?: FALLBACK
    }

    private fun withAlpha(color: Int, alpha: Float): Int = ((alpha * 255).roundToInt().coerceIn(0, 255) shl 24) or (color and 0xFFFFFF)

    private fun paint(color: Int) = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        this.color = color
        style = Paint.Style.FILL
    }

    /** Fills [rect] with the first colour, and with the second under the diagonal from its bottom left to its top right. */
    private fun Canvas.fill(rect: RectF, colors: List<String>, alpha: Float, radius: Float) {
        val clip = Path().apply { addRoundRect(rect, radius, radius, Path.Direction.CW) }
        save()
        clipPath(clip)
        drawRect(rect, paint(withAlpha(color(colors.firstOrNull()), alpha)))
        if (colors.size > 1) {
            val lower = Path().apply {
                moveTo(rect.right, rect.top)
                lineTo(rect.right, rect.bottom)
                lineTo(rect.left, rect.bottom)
                close()
            }
            drawPath(lower, paint(withAlpha(color(colors[1]), alpha)))
        }
        restore()
    }

    /** A card's ground, [width] by [height] pixels. */
    fun card(colors: List<String>, width: Int, height: Int, radius: Float): Bitmap {
        val bitmap = Bitmap.createBitmap(max(width, 1), max(height, 1), Bitmap.Config.ARGB_8888)
        Canvas(bitmap).fill(RectF(0f, 0f, bitmap.width.toFloat(), bitmap.height.toFloat()), colors, WASH, radius)
        return bitmap
    }

    /** A column's timed events at their hours ([WeekLayout]), side by side when at the same time. */
    fun bars(bars: List<WeekBar>, width: Int, height: Int, scale: Float): Bitmap {
        val bitmap = Bitmap.createBitmap(max(width, 1), max(height, 1), Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val w = bitmap.width.toFloat()
        val h = bitmap.height.toFloat()
        val gap = 1f * scale
        for (bar in bars) {
            val lanes = max(bar.lanes, 1)
            val laneWidth = max((w - gap * (lanes - 1)) / lanes, 1f)
            val left = bar.lane * (laneWidth + gap)
            val top = (h * bar.top).toFloat()
            val barHeight = max((h * bar.height).toFloat(), 3f * scale)
            canvas.fill(RectF(left, top, left + laneWidth, minOf(top + barHeight, h)), bar.item.colors, 1f, 2f * scale)
        }
        return bitmap
    }

    /** A column's all-day events, two at most, as pills side by side. */
    fun allDay(items: List<AgendaItem>, width: Int, height: Int, scale: Float): Bitmap {
        val bitmap = Bitmap.createBitmap(max(width, 1), max(height, 1), Bitmap.Config.ARGB_8888)
        val shown = items.take(2)
        if (shown.isEmpty()) return bitmap
        val canvas = Canvas(bitmap)
        val gap = 1f * scale
        val w = (bitmap.width - gap * (shown.size - 1)) / shown.size
        val h = bitmap.height.toFloat()
        shown.forEachIndexed { index, item ->
            val left = index * (w + gap)
            canvas.fill(RectF(left, 0f, left + w, h), item.colors, 1f, h / 2)
        }
        return bitmap
    }
}
