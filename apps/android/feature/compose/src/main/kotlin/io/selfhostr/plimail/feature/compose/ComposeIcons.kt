package io.selfhostr.plimail.feature.compose

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.dp

/** The line icons of docs/design/mobile/Compose.dc.html (24 viewBox), tinted by `Icon`. */
internal object ComposeIcons {
    val Send by lazy { icon("Send", 2f, "M12 19V5M5 12l7-7 7 7") }
    val Chevron by lazy { icon("Chevron", 2f, "m6 9 6 6 6-6") }
    val Attach by lazy { icon("Attach", 1.8f, "m20 12-8 8a5 5 0 0 1-7-7l9-9a3.5 3.5 0 0 1 5 5l-9 9a2 2 0 0 1-3-3l8-8") }
    val Photo by lazy { icon("Photo", 1.8f, "M3 7h4l2-3h6l2 3h4v13H3zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z") }
    val Format by lazy { icon("Format", 1.8f, "M6 4h7a4 4 0 0 1 0 8H6zM6 12h8a4 4 0 0 1 0 8H6z") }
    val Italic by lazy { icon("Italic", 1.8f, "M19 4h-9M14 20H5M15 4 9 20") }
    val List by lazy { icon("List", 1.8f, "M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01") }
    val Emoji by lazy { icon("Emoji", 1.8f, "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01") }
    val Options by lazy { icon("Options", 2.4f, "M5 12h.01M12 12h.01M19 12h.01") }
    val Close by lazy { icon("Close", 2f, "M6 6l12 12M18 6L6 18") }
    val Assistant by lazy { icon("Assistant", 1.8f, "m12 3 1.8 4.7L18 9.5l-4.2 1.8L12 16l-1.8-4.7L6 9.5l4.2-1.8z") }
    val File by lazy { icon("File", 1.8f, "M14 3H6v18h12V7zM14 3v4h4") }

    private fun icon(name: String, stroke: Float, d: String) =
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
