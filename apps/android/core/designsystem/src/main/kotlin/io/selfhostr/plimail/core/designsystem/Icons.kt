package io.selfhostr.plimail.core.designsystem

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.dp

/**
 * The icons of the app, drawn in the current content colour via `Icon`: Material Symbols Rounded 500 ([Symbols], the
 * weight of the iOS SF Symbols), but the logo of the sign-in screen, drawn from the mockup, and the few symbols drawn
 * here with the same stroke ([SYMBOL_STROKE]).
 */
object PlimailIcons {
    /** The envelope of the sign-in screen (Main.dc.html). */
    val Logo: ImageVector by lazy {
        icon("Logo", 64f, 2.4f, listOf("M10 18h44v28H10z", "m10 18 22 16 22-16"), filled = listOf("M42 46l12-12v12z"))
    }

    /** Scanner un QR code. */
    val ScanQr: ImageVector get() = Symbols.QrCodeScanner

    val Close: ImageVector get() = Symbols.Close

    /** Une clé: la clé de configuration d'une application d'authentification. */
    val Key: ImageVector get() = Symbols.Key

    val Back: ImageVector get() = Symbols.ArrowBack

    /** A selected row. */
    val Check: ImageVector get() = Symbols.Check

    /** Boîtes et dossiers (Inbox.dc.html, top left). */
    val Menu: ImageVector get() = Symbols.Menu

    /** Synchroniser. */
    val Sync: ImageVector get() = Symbols.Sync

    val Search: ImageVector get() = Symbols.Search

    /** Écrire. */
    val Compose: ImageVector get() = Symbols.EditSquare

    /** Toutes les boîtes (Mailboxes.dc.html). */
    val Inbox: ImageVector get() = Symbols.Inbox

    /** Suivis (a flagged mail). */
    val Star: ImageVector get() = Symbols.Star

    val Paperclip: ImageVector get() = Symbols.AttachFile

    val Archive: ImageVector get() = Symbols.Archive

    val Trash: ImageVector get() = Symbols.Delete
    val Warning: ImageVector get() = Symbols.Warning

    /** Marquer comme lu: an open envelope. */
    val MarkRead: ImageVector get() = Symbols.Drafts

    /** Marquer comme non lu, and the Courrier tab: a closed envelope. */
    val Mail: ImageVector get() = Symbols.Mail

    val Calendar: ImageVector get() = Symbols.CalendarMonth

    val Person: ImageVector get() = Symbols.Person

    val Settings: ImageVector get() = Symbols.Settings

    /** The Tâches tab: a ring with a tick, drawn bolder when current. */
    val TaskCircle: ImageVector by lazy {
        icon("TaskCircle", 24f, SYMBOL_STROKE, listOf("M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17Z", "m8.2 12.3 2.6 2.6 5-5.2"))
    }
    val TaskCircleFilled: ImageVector by lazy {
        icon("TaskCircleFilled", 24f, 2.4f, listOf("M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17Z", "m8.2 12.3 2.6 2.6 5-5.2"))
    }

    /**
     * The assistant (SF Symbol `sparkles`, which Material Symbols lacks): a large four-pointed star, outlined, and
     * two small filled ones above and to the right.
     */
    val Sparkles: ImageVector by lazy {
        icon(
            "Sparkles", 24f, SYMBOL_STROKE,
            listOf("M9 8Q9.9 13.6 15.5 14.5Q9.9 15.4 9 21Q8.1 15.4 2.5 14.5Q8.1 13.6 9 8Z"),
            filled = listOf(
                "M17.5 2.5Q17.95 5.55 21 6Q17.95 6.45 17.5 9.5Q17.05 6.45 14 6Q17.05 5.55 17.5 2.5Z",
                "M19.5 13Q19.75 14.75 21.5 15Q19.75 15.25 19.5 17Q19.25 15.25 17.5 15Q19.25 14.75 19.5 13Z",
            ),
        )
    }

    /** The stroke of Material Symbols weight 500 on a 24 grid (68 of 960), for the icons drawn here. */
    private const val SYMBOL_STROKE = 1.7f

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
