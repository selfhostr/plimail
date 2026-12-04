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

    /** A selected row. */
    val Check: ImageVector by lazy { icon("Check", 24f, 2.2f, listOf("M5 12.5l4.5 4.5L19 7.5")) }

    /** Boîtes et dossiers (Inbox.dc.html, top left). */
    val Menu: ImageVector by lazy { icon("Menu", 24f, 1.8f, listOf("M4 7h16M4 12h16M4 17h16")) }

    /** Synchroniser. */
    val Sync: ImageVector by lazy { icon("Sync", 24f, 1.8f, listOf("M20 12a8 8 0 0 1-14 5.3M4 12a8 8 0 0 1 14-5.3M18 3v4h-4M6 21v-4h4")) }

    val Search: ImageVector by lazy { icon("Search", 24f, 2f, listOf("M18 11a7 7 0 1 1-14 0a7 7 0 1 1 14 0M20 20l-3.5-3.5")) }

    /** Écrire. */
    val Compose: ImageVector by lazy { icon("Compose", 24f, 2f, listOf("M4 20h4L19 9l-4-4L4 16zM14 6l4 4")) }

    /** Toutes les boîtes (Mailboxes.dc.html). */
    val Inbox: ImageVector by lazy { icon("Inbox", 24f, 1.8f, listOf("M3 12h5l2 3h4l2-3h5M5 5h14l2 7v7H3v-7z")) }

    /** Suivis (a flagged mail). */
    val Star: ImageVector by lazy {
        icon("Star", 24f, 1.8f, listOf("m12 3 2.6 5.6 6.1.6-4.6 4.1 1.3 6L12 16.2 6.6 19.3l1.3-6L3.3 9.2l6.1-.6z"))
    }

    val Paperclip: ImageVector by lazy {
        icon("Paperclip", 24f, 1.8f, listOf("M20 11.5 12.2 19.3a5 5 0 0 1-7.1-7.1l8-8a3.3 3.3 0 0 1 4.7 4.7l-8 8a1.7 1.7 0 0 1-2.4-2.4l7.3-7.3"))
    }

    val Archive: ImageVector by lazy { icon("Archive", 24f, 1.8f, listOf("M3 4h18v4H3zM5 8v12h14V8M10 12h4")) }

    val Trash: ImageVector by lazy { icon("Trash", 24f, 1.8f, listOf("M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3")) }

    /** Marquer comme lu: an open envelope. */
    val MarkRead: ImageVector by lazy { icon("MarkRead", 24f, 1.8f, listOf("M3 10l9-6 9 6v10H3zM3 10l9 6 9-6")) }

    /** Marquer comme non lu, and the Courrier tab: a closed envelope. */
    val Mail: ImageVector by lazy { icon("Mail", 24f, 1.8f, listOf("M3 5h18v14H3z", "m3 7 9 6 9-6")) }

    val Calendar: ImageVector by lazy { icon("Calendar", 24f, 1.8f, listOf("M3 5h18v16H3zM3 10h18M8 3v4M16 3v4")) }

    val Person: ImageVector by lazy {
        icon("Person", 24f, 1.8f, listOf("M16 9a4 4 0 1 1-8 0a4 4 0 1 1 8 0M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"))
    }

    val Settings: ImageVector by lazy {
        icon(
            "Settings",
            24f,
            1.8f,
            listOf("M15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"),
        )
    }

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
