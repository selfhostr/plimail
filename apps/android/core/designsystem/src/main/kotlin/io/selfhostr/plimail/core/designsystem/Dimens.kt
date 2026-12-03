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
}

object FontSize {
    val xs = 11.sp
    val sm = 12.sp
    val md = 13.sp
    val base = 14.sp
    val lg = 15.sp
    val xl = 20.sp
}

object Size {
    val iconButton = 36.dp
    val primaryButton = 40.dp
    val avatar = 28.dp
    val icon = 18.dp

    /** Touch targets on a phone stay at 48 dp (Material), above the web's 36 to 40 px. */
    val touch = 48.dp
}
