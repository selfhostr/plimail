package io.selfhostr.plimail.feature.contacts

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.dp

/** Line icons of docs/design/mobile/Contacts.dc.html and of the detail, drawn in the tint of `Icon`. */
internal object ContactsIcons {
    val Add: ImageVector by lazy { icon("Add", "M12 5v14M5 12h14") }
    val Search: ImageVector by lazy { icon("Search", "M18 11a7 7 0 1 1-14 0a7 7 0 1 1 14 0M20 20l-3.5-3.5") }
    val Mail: ImageVector by lazy { icon("Mail", "M3 5h18v14H3zM3 7l9 6 9-6", stroke = 1.8f) }
    val Phone: ImageVector by lazy {
        icon("Phone", "M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2", stroke = 1.8f)
    }
    val Edit: ImageVector by lazy { icon("Edit", "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4", stroke = 1.8f) }
    val Delete: ImageVector by lazy { icon("Delete", "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3", stroke = 1.8f) }
    val Remove: ImageVector by lazy { icon("Remove", "M6 6l12 12M18 6L6 18") }

    private fun icon(name: String, d: String, stroke: Float = 2f) =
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
