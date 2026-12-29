package io.selfhostr.plimail.core.designsystem

import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** Spacing, radii and type sizes of `packages/tokens` (CSS px read as dp and sp). */
object Space {
    val s1 = 2.dp
    val s2 = 4.dp
    val s3 = 6.dp
    val s4 = 8.dp
    val s5 = 10.dp
    val s6 = 12.dp
    val s7 = 14.dp
    val s8 = 16.dp
    val s10 = 20.dp
    val s12 = 24.dp
}

object Radius {
    val chip = 7.dp
    val item = 8.dp
    val control = 9.dp
    val block = 10.dp
    val card = 12.dp

    /** Mobile mockups (the mobile mockups): text fields 12, large buttons 14. */
    val field = 12.dp
    val button = 14.dp
}

object FontSize {
    val xs = 11.sp
    val sm = 12.sp
    val md = 13.sp
    val base = 14.sp
    val lg = 15.sp
    val xl = 20.sp

    /** Mobile mockups: field text 16, screen titles 17, the brand on the sign-in 28. */
    val input = 16.sp
    val navTitle = 17.sp
    val display = 28.sp
}

object Size {
    val iconButton = 36.dp
    val primaryButton = 40.dp
    val avatar = 28.dp
    val icon = 18.dp

    /** Touch targets: 44 at least (the mobile design notes); 48 for list rows and icon buttons. */
    val touch = 48.dp

    /** Mobile mockups: a text field is 50 high, a large button 52. */
    val field = 50.dp
    val button = 52.dp
}

/**
 * The rows of Messagerie (people, channels, voice rooms): one disc in one place and one left edge for the text, with room
 * for the decoration around a photo ([DECORATION_REACH]) between the edge of the screen and the text.
 */
object AvatarRow {
    val start = 20.dp
    val avatar = 36.dp
    val gap = 24.dp

    /** Where the text starts. */
    val text = start + avatar + gap
    val minHeight = 68.dp
}
