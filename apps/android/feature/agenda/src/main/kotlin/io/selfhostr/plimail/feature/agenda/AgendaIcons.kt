package io.selfhostr.plimail.feature.agenda

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.dp

/** Line icons of Agenda.dc.html (24 viewport), tinted by `Icon`. */
internal object AgendaIcons {
    val Sync by lazy { icon("Sync", 1.8f, "M20 12a8 8 0 0 1-14 5.3M4 12a8 8 0 0 1 14-5.3M18 3v4h-4M6 21v-4h4") }
    val Plus by lazy { icon("Plus", 2f, "M12 5v14M5 12h14") }
    val Calendars by lazy { icon("Calendars", 1.8f, "M3 5h18v16H3zM3 10h18M8 3v4M16 3v4") }
    val Back by lazy { icon("Back", 2f, "M15 5l-7 7 7 7") }
    val Close by lazy { icon("Close", 2f, "M6 6l12 12M18 6L6 18") }
    val Prev by lazy { icon("Prev", 2f, "M15 6l-6 6 6 6") }
    val Down by lazy { icon("Down", 2f, "M6 9l6 6 6-6") }
    val Next by lazy { icon("Next", 2f, "M9 6l6 6-6 6") }
    val Edit by lazy { icon("Edit", 1.8f, "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4") }
    val Trash by lazy { icon("Trash", 1.8f, "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6") }
    val Clock by lazy { icon("Clock", 1.8f, "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM12 7v5l3 2") }
    val Pin by lazy { icon("Pin", 1.8f, "M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21zM12 7a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5z") }
    val People by lazy { icon("People", 1.8f, "M9 4a4 4 0 1 0 0 8a4 4 0 1 0 0-8zM2 21c1.2-3.6 3.8-5.5 7-5.5s5.8 1.9 7 5.5M16 4.5a3.5 3.5 0 0 1 0 7M18 15.5c2 .7 3.3 2.5 4 5.5") }
    val Bell by lazy { icon("Bell", 1.8f, "M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4") }
    val Repeat by lazy { icon("Repeat", 1.8f, "M4 11V9a3 3 0 0 1 3-3h12M16 3l3 3-3 3M20 13v2a3 3 0 0 1-3 3H5M8 21l-3-3 3-3") }
    val Notes by lazy { icon("Notes", 1.8f, "M5 4h14v16H5zM9 9h6M9 13h6M9 17h3") }
    val Check by lazy { icon("Check", 2f, "M5 12l5 5 9-10") }

    private fun icon(name: String, stroke: Float, d: String) =
        ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f).addPath(
            PathParser().parsePathString(d).toNodes(),
            stroke = SolidColor(Color.Black),
            strokeLineWidth = stroke,
            strokeLineCap = StrokeCap.Round,
            strokeLineJoin = StrokeJoin.Round,
        ).build()
}
