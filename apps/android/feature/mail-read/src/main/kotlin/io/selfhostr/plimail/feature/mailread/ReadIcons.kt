package io.selfhostr.plimail.feature.mailread

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.dp

/** The line icons of Read.dc.html (24 viewport), tinted by `Icon`. */
internal object ReadIcons {
    val Archive by lazy { icon("Archive", "M3 4h18v4H3zM5 8v12h14V8M10 12h4") }
    val Delete by lazy { icon("Delete", "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3") }
    val Move by lazy { icon("Move", "M3 6h6l2 2h10v11H3zM12 11v5M9.5 13.5 12 11l2.5 2.5") }
    val Reply by lazy { icon("Reply", "M9 14 4 9l5-5M4 9h10a6 6 0 0 1 6 6v4") }
    val ReplyAll by lazy { icon("ReplyAll", "M7 14 2 9l5-5M12 14 7 9l5-5M7 9h7a6 6 0 0 1 6 6v4") }
    val Forward by lazy { icon("Forward", "m15 14 5-5-5-5M20 9H10a6 6 0 0 0-6 6v4") }
    val More by lazy { icon("More", "M5 12h.01M12 12h.01M19 12h.01", stroke = 3.2f) }
    val MoreBar by lazy { icon("MoreBar", "M5 12h.01M12 12h.01M19 12h.01") }
    val Image by lazy { icon("Image", "M3 5h18v14H3zm0 11 5-5 4 4 3-3 6 6") }
    val Flag by lazy { icon("Flag", "M5 21V4M5 4h11l-2 4 2 4H5") }
    val Unread by lazy { icon("Unread", "M15 6H3v12h18v-7M3 6l9 7 3-2.3M19 6h.01", stroke = 1.8f) }
    val Download by lazy { icon("Download", "M12 4v11M7 10l5 5 5-5M5 20h14") }
    val Folder by lazy { icon("Folder", "M3 6h6l2 2h10v11H3z") }
    val ChevronDown by lazy { icon("ChevronDown", "m6 9 6 6 6-6", stroke = 2f) }
    val ChevronUp by lazy { icon("ChevronUp", "m6 15 6-6 6 6", stroke = 2f) }

    private fun icon(name: String, d: String, stroke: Float = 1.8f) =
        ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f).apply {
            addPath(
                PathParser().parsePathString(d).toNodes(),
                stroke = SolidColor(Color.Black),
                strokeLineWidth = stroke,
                strokeLineCap = StrokeCap.Round,
                strokeLineJoin = StrokeJoin.Round,
            )
        }.build()
}
