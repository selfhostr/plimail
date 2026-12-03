package io.selfhostr.plimail.core.designsystem

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.dp

/** Line icons of the mobile mockups (docs/design/mobile), drawn in the current content colour via `Icon`. */
object PlimailIcons {
    /** The envelope of the sign-in screen (Main.dc.html). */
    val Logo: ImageVector by lazy {
        icon("Logo", 64f, 2.4f, listOf("M10 18h44v28H10z", "m10 18 22 16 22-16"), filled = listOf("M42 46l12-12v12z"))
    }

    /** Scanner un QR code. */
    val ScanQr: ImageVector by lazy {
        icon("ScanQr", 24f, 2f, listOf("M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M8 12h8"))
    }

    val Close: ImageVector by lazy { icon("Close", 24f, 2f, listOf("M6 6l12 12M18 6L6 18")) }

    val Back: ImageVector by lazy { icon("Back", 24f, 2f, listOf("M15 5l-7 7 7 7")) }

    private fun icon(name: String, size: Float, stroke: Float, paths: List<String>, filled: List<String> = emptyList()) =
        ImageVector.Builder(name, size.dp, size.dp, size, size).apply {
            // Black is replaced by the tint of `Icon`.
            paths.forEach { d ->
                addPath(
                    PathParser().parsePathString(d).toNodes(),
                    stroke = SolidColor(Color.Black),
                    strokeLineWidth = stroke,
                    strokeLineCap = StrokeCap.Round,
                    strokeLineJoin = StrokeJoin.Round,
                )
            }
            filled.forEach { d -> addPath(PathParser().parsePathString(d).toNodes(), fill = SolidColor(Color.Black)) }
        }.build()
}
