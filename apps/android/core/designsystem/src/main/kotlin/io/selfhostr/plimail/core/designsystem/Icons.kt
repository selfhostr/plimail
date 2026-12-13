package io.selfhostr.plimail.core.designsystem

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.dp

/**
 * The icons of the app, drawn in the current content colour via `Icon`: Material Symbols ([Symbols], retour 89),
 * but the logo of the sign-in screen, drawn from the mockup.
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
        icon("TaskCircle", 24f, 1.6f, listOf("M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17Z", "m8.2 12.3 2.6 2.6 5-5.2"))
    }
    val TaskCircleFilled: ImageVector by lazy {
        icon("TaskCircleFilled", 24f, 2.4f, listOf("M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17Z", "m8.2 12.3 2.6 2.6 5-5.2"))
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
