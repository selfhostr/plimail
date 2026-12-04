package io.selfhostr.plimail.feature.settings

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.dp

/** The row icons of docs/design/mobile/Settings.dc.html (same paths), drawn in the tint of `Icon`. */
internal object SettingsIcons {
    val Accounts: ImageVector by lazy { icon("Accounts", "M3 5h18v14H3zM3 7l9 6 9-6") }
    val Signatures: ImageVector by lazy { icon("Signatures", "M4 20c4-1 6-9 9-9 2 0 1 4 3 4s3-2 4-3M4 20h16") }
    val Notifications: ImageVector by lazy { icon("Notifications", "M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8M10 20a2 2 0 0 0 4 0") }
    val Appearance: ImageVector by lazy { icon("Appearance", "M12 3a9 9 0 1 0 9 9 7 7 0 0 1-9-9z") }
    val Lock: ImageVector by lazy { icon("Lock", "M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4") }
    val Devices: ImageVector by lazy { icon("Devices", "M7 3h10v18H7zM11 18h2") }
    val About: ImageVector by lazy { icon("About", "M21 12a9 9 0 1 1-18 0a9 9 0 1 1 18 0M12 11v6M12 7.5v.01") }
    val Key: ImageVector by lazy { icon("Key", "M21 12a5 5 0 1 1-10 0a5 5 0 1 1 10 0M11.5 14.5 3 21v-3M7 17l-2-2") }
    val Chevron: ImageVector by lazy { icon("Chevron", "m9 6 6 6-6 6", stroke = 2f) }
    val Add: ImageVector by lazy { icon("Add", "M12 5v14M5 12h14", stroke = 2f) }
    val Check: ImageVector by lazy { icon("Check", "M5 12l5 5 9-10", stroke = 2f) }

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
